import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { createAdminSupabase } from '@/lib/supabase-server';
import { clearStockCache } from '@/app/api/stock/route';
import { resolveDispatchType, cleanDispatchRemarks } from '@/lib/dispatch';
import {
  normalizePlant,
  isOwnerUser,
  resolveDestinationPlant,
  resolveTransferStatus,
  formatPlantRemarks,
  isInboundEnabledForPlant,
} from '@/lib/plants';
import { invalidateCache } from '@/lib/serverCache';

export const dynamic = 'force-dynamic';

/**
 * POST /api/dispatch/[id]/accept-transfer
 * Accepts an inbound inter-plant transfer and automatically increments the destination plant's stock.
 */
export async function POST(request, { params }) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'dispatch'] });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;
    const { id } = params;

    const body = await request.json().catch(() => ({}));
    const { notes = '' } = body;

    // 1. Fetch the dispatch with its line items
    const { data: dispatch, error: fetchErr } = await adminDb
      .from('dispatches')
      .select(`
        *,
        dispatch_items(
          id,
          model_id,
          quantity,
          cooler_models(id, name, code)
        )
      `)
      .eq('id', id)
      .single();

    if (fetchErr || !dispatch) {
      return NextResponse.json({ error: 'Dispatch not found' }, { status: 404 });
    }

    // 2. Validate dispatch is a confirmed local inter-plant transfer
    const destPlant = resolveDestinationPlant(dispatch);
    const dType = resolveDispatchType(dispatch);
    if (dType !== 'local' || !destPlant) {
      return NextResponse.json(
        { error: 'Only inter-plant stock transfers can be accepted into plant stock' },
        { status: 400 }
      );
    }

    if (dispatch.status !== 'confirmed') {
      return NextResponse.json(
        { error: `Cannot accept transfer: dispatch is in "${dispatch.status}" status.` },
        { status: 400 }
      );
    }

    const currentStatus = resolveTransferStatus(dispatch);
    if (currentStatus === 'received') {
      return NextResponse.json(
        { error: 'This shipment has already been received and stock added.' },
        { status: 400 }
      );
    }

    // 3. Determine destination plant and check employee permission
    const resolvedDestPlant = destPlant || normalizePlant(employee.plant);

    if (!isInboundEnabledForPlant(resolvedDestPlant)) {
      return NextResponse.json(
        { error: 'Inter-plant handshake acceptance has been replaced. Please record incoming trucks directly using Vehicle Inward (Scan QR or Manual Entry).' },
        { status: 410 }
      );
    }

    const isOwner = isOwnerUser(employee);

    if (!isOwner) {
      const empPlant = normalizePlant(employee.plant);
      if (empPlant !== resolvedDestPlant) {
        return NextResponse.json(
          {
            error: `Unauthorized: This transfer is destined for ${resolvedDestPlant} Plant. Your assigned plant is ${empPlant} Plant.`,
          },
          { status: 403 }
        );
      }
    }

    const items = dispatch.dispatch_items || [];
    if (items.length === 0) {
      return NextResponse.json(
        { error: 'Dispatch has no cooler line items to receive' },
        { status: 400 }
      );
    }

    const nowIso = new Date().toISOString();
    const originPlant = normalizePlant(dispatch.from_location);

    // 4. Update dispatch transfer status to 'received'
    const existingErpMeta = (dispatch.remarks || '').match(/\[ERP_META:[^\]]+\]/i)?.[0] || '';
    const updatedRemarksBase = formatPlantRemarks(dispatch.remarks, {
      plant: originPlant,
      destinationPlant: resolvedDestPlant,
      transferStatus: 'received',
    });
    const updatedRemarks =
      existingErpMeta && !updatedRemarksBase.includes('[ERP_META:')
        ? `${updatedRemarksBase} ${existingErpMeta}`.trim()
        : updatedRemarksBase;

    let updatePayload = {
      transfer_status: 'received',
      received_at: nowIso,
      received_by: employee.id,
      receipt_notes: notes ? notes.trim() : null,
      remarks: updatedRemarks,
      updated_at: nowIso,
    };

    let claimedTransfer = null;
    if ('transfer_status' in dispatch) {
      const { data: cData, error: cErr } = await adminDb
        .from('dispatches')
        .update(updatePayload)
        .eq('id', id)
        .eq('status', 'confirmed')
        .or('transfer_status.is.null,transfer_status.neq.received')
        .select('id')
        .maybeSingle();

      if (cErr && (cErr.code === 'PGRST204' || cErr.message?.includes('received_at') || cErr.message?.includes('transfer_status'))) {
        const fbRes = await adminDb
          .from('dispatches')
          .update({ remarks: updatedRemarks, updated_at: nowIso })
          .eq('id', id)
          .eq('status', 'confirmed')
          .or('remarks.is.null,remarks.not.ilike.%[TransferStatus: received]%')
          .select('id')
          .maybeSingle();
        if (fbRes.error) throw fbRes.error;
        claimedTransfer = fbRes.data;
      } else if (cErr) {
        throw cErr;
      } else {
        claimedTransfer = cData;
      }
    } else {
      const fbRes = await adminDb
        .from('dispatches')
        .update({ remarks: updatedRemarks, updated_at: nowIso })
        .eq('id', id)
        .eq('status', 'confirmed')
        .or('remarks.is.null,remarks.not.ilike.%[TransferStatus: received]%')
        .select('id')
        .maybeSingle();
      if (fbRes.error) throw fbRes.error;
      claimedTransfer = fbRes.data;
    }

    if (!claimedTransfer) {
      return NextResponse.json(
        { error: 'This shipment has already been received by another request.' },
        { status: 409 }
      );
    }

    // 5. Insert stock transactions for the destination plant (+quantity) with rollback on failure
    const stockEntries = items.map((item) => ({
      model_id: item.model_id,
      quantity: Math.abs(Number(item.quantity) || 0),
      reference_id: dispatch.id,
      employee_id: employee.id,
      plant: resolvedDestPlant,
      transaction_type: 'transfer_in',
      notes: `[Transfer-In] Received at ${resolvedDestPlant} from ${originPlant} (Vehicle: ${dispatch.vehicle_number})${
        notes ? ` - ${notes.trim()}` : ''
      }`,
    }));

    let { error: stockErr } = await adminDb.from('stock_transactions').insert(stockEntries);

    if (stockErr) {
      console.warn('Insert with transfer_in / plant column failed, retrying with fallback:', stockErr.message);
      // Fallback: Use 'adjustment' type and include plant tag in notes if constraint or column not present yet
      const fallbackEntries = items.map((item) => ({
        model_id: item.model_id,
        quantity: Math.abs(Number(item.quantity) || 0),
        reference_id: dispatch.id,
        employee_id: employee.id,
        transaction_type: 'adjustment',
        notes: `[Transfer-In] [Plant: ${resolvedDestPlant}] Received from ${originPlant} (Vehicle: ${dispatch.vehicle_number})${
          notes ? ` - ${notes.trim()}` : ''
        }`,
      }));

      const { error: fbStockErr } = await adminDb.from('stock_transactions').insert(fallbackEntries);
      if (fbStockErr) {
        // Roll back transfer claim so operator can retry safely
        await adminDb
          .from('dispatches')
          .update({
            ...('transfer_status' in dispatch
              ? { transfer_status: 'in_transit', received_at: null, received_by: null, receipt_notes: null }
              : {}),
            remarks: dispatch.remarks,
            updated_at: new Date().toISOString(),
          })
          .eq('id', id);
        throw fbStockErr;
      }
    }

    const totalQty = items.reduce((acc, it) => acc + (Number(it.quantity) || 0), 0);

    clearStockCache();
    invalidateCache('dispatch_', 'planning_');

    return NextResponse.json(
      {
        success: true,
        message: `Transfer verified! Successfully received ${totalQty} coolers into ${resolvedDestPlant} Plant stock.`,
        destination_plant: resolvedDestPlant,
        total_quantity: totalQty,
        received_at: nowIso,
      },
      { status: 200 }
    );
  } catch (err) {
    console.error('API /dispatch/[id]/accept-transfer error:', err);
    return NextResponse.json(
      { error: err.message || 'Internal Server Error accepting transfer' },
      { status: 500 }
    );
  }
}
