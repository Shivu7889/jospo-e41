import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { createAdminSupabase } from '@/lib/supabase-server';
import { normalizePlant, isOwnerUser } from '@/lib/plants';
import { clearStockCache } from '@/app/api/stock/route';
import { invalidateCache } from '@/lib/serverCache';
import { generateNextChallanNumber } from '@/lib/dispatch-server';
import { formatDispatchErpMeta, parseDispatchErpMeta, resolveDispatchChallanNumber, isCoLoadingDispatch, resolveCoLoadingStatus } from '@/lib/dispatch';
import { syncDispatchSerialLifecycle } from '@/lib/serial-lifecycle';

export const dynamic = 'force-dynamic';

// POST: Atomically confirm a draft dispatch and deduct plant-accurate stock (supports negative stock & F37)
export async function POST(request, { params }) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'dispatch'] });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const { id } = params;

    const employeeId = employee.id;
    const adminDb = createAdminSupabase() || supabase;

    // 1. Fetch dispatch details
    const { data: dispatch, error: dErr } = await adminDb
      .from('dispatches')
      .select('*, dispatch_items(*)')
      .eq('id', id)
      .single();

    if (dErr || !dispatch) {
      return NextResponse.json({ error: 'Dispatch not found' }, { status: 404 });
    }

    const isOwner = isOwnerUser(employee);
    const isOwnerOrAdmin = isOwner || employee.role === 'admin';
    const originPlant = normalizePlant(dispatch.from_location || 'E41 G2');
    if (!isOwnerOrAdmin && employee.plant && normalizePlant(employee.plant) !== originPlant) {
      return NextResponse.json(
        { error: `Unauthorized: You can only confirm dispatches for ${normalizePlant(employee.plant)} plant.` },
        { status: 403 }
      );
    }

    if (dispatch.status !== 'draft') {
      return NextResponse.json(
        { error: `Dispatch is not in draft status (current: ${dispatch.status})` },
        { status: 409 }
      );
    }

    const items = dispatch.dispatch_items || [];
    if (items.length === 0) {
      return NextResponse.json({ error: 'No items in dispatch to confirm' }, { status: 400 });
    }
    for (const it of items) {
      const q = Number(it.quantity);
      if (!Number.isInteger(q) || q <= 0) {
        return NextResponse.json({ error: 'Dispatch contains invalid item quantity.' }, { status: 400 });
      }
      if (!isOwnerOrAdmin && employee.plant && it.loaded_plant && normalizePlant(it.loaded_plant) !== normalizePlant(employee.plant)) {
        return NextResponse.json(
          { error: `Unauthorized: Item plant (${normalizePlant(it.loaded_plant)}) does not match your plant (${normalizePlant(employee.plant)}).` },
          { status: 403 }
        );
      }
    }

    // 2. Atomically claim draft -> confirmed BEFORE inserting stock transactions (prevents double deduction race)
    const nowIso = new Date().toISOString();
    const transferStatus = dispatch.transfer_status || 'completed';

    const existingChallan = dispatch.challan_number || parseDispatchErpMeta(dispatch.remarks).challan_number || '';
    const challanNumber = existingChallan || (await generateNextChallanNumber(adminDb));
    let confirmedRemarks = dispatch.remarks || '';
    if (!existingChallan) {
      const prevMeta = parseDispatchErpMeta(dispatch.remarks);
      const nextMetaTag = formatDispatchErpMeta({
        ...prevMeta,
        challan_number: challanNumber,
      });
      if (nextMetaTag) {
        confirmedRemarks = `${confirmedRemarks.replace(/\[ERP_META:[^\]]+\]/gi, '').trim()} ${nextMetaTag}`.trim();
      }
    }

    let { data: claimed, error: claimErr } = await adminDb
      .from('dispatches')
      .update({
        status: 'confirmed',
        confirmed_at: nowIso,
        updated_at: nowIso,
        transfer_status: transferStatus,
        ...(!existingChallan ? { challan_number: challanNumber, remarks: confirmedRemarks } : {}),
      })
      .eq('id', id)
      .eq('status', 'draft')
      .select('id')
      .maybeSingle();

    if (claimErr && (claimErr.message?.includes('transfer_status') || claimErr.message?.includes('challan_number') || claimErr.code === 'PGRST204')) {
      const fbClaim = await adminDb
        .from('dispatches')
        .update({
          status: 'confirmed',
          confirmed_at: nowIso,
          updated_at: nowIso,
          ...(!existingChallan ? { remarks: confirmedRemarks } : {}),
        })
        .eq('id', id)
        .eq('status', 'draft')
        .select('id')
        .maybeSingle();
      claimed = fbClaim.data;
      claimErr = fbClaim.error;
    }

    if (claimErr) {
      return NextResponse.json({ error: `Failed to confirm dispatch record: ${claimErr.message}` }, { status: 500 });
    }
    if (!claimed) {
      return NextResponse.json(
        { error: 'Dispatch has already been confirmed or modified by another request.' },
        { status: 409 }
      );
    }

    // 3. Insert plant-accurate stock deduction transactions (allowing negative balance)
    const stockEntries = items.map((it) => ({
      model_id: it.model_id,
      transaction_type: 'dispatch',
      quantity: -Math.abs(Number(it.quantity)),
      reference_id: id,
      employee_id: employeeId,
      plant: it.loaded_plant ? normalizePlant(it.loaded_plant) : originPlant,
      notes: `Dispatch confirmed from plant ${it.loaded_plant || originPlant}`,
    }));

    let { error: stockErr } = await adminDb.from('stock_transactions').insert(stockEntries);
    if (stockErr && (stockErr.message?.includes('plant') || stockErr.code === 'PGRST204')) {
      const fbEntries = stockEntries.map(({ plant, ...rest }) => ({
        ...rest,
        notes: `[Plant: ${plant}] ${rest.notes}`,
      }));
      const fbRes = await adminDb.from('stock_transactions').insert(fbEntries);
      stockErr = fbRes.error;
    }

    if (stockErr) {
      // Roll back status claim if stock insertion failed
      await adminDb
        .from('dispatches')
        .update({
          status: 'draft',
          confirmed_at: null,
          ...('transfer_status' in dispatch ? { transfer_status: dispatch.transfer_status || null } : {}),
          updated_at: new Date().toISOString(),
        })
        .eq('id', id)
        .eq('status', 'confirmed');
      console.error('Failed to record dispatch stock transactions:', stockErr);
      return NextResponse.json(
        { error: `Stock deduction error: ${stockErr.message}` },
        { status: 500 }
      );
    }

    // Update linked dispatch plan status if this draft was tied to a dispatch plan
    if (dispatch.plan_id) {
      try {
        const isPendingCoLoad = isCoLoadingDispatch(dispatch) && resolveCoLoadingStatus(dispatch) === 'part_loaded';
        await adminDb
          .from('dispatch_plans')
          .update({
            status: isPendingCoLoad ? 'loading' : 'completed',
            linked_dispatch_id: id,
            updated_at: new Date().toISOString(),
          })
          .eq('id', dispatch.plan_id);
      } catch (planErr) {
        console.warn('Could not sync dispatch_plans on confirm:', planErr);
      }
    }

    clearStockCache();
    invalidateCache('dispatch_', 'planning_');

    try {
      const { data: confirmedSerialRows } = await adminDb
        .from('dispatch_serials')
        .select('model_id, model_code, qr_data, raw_qr, serial_number, unique_key, loaded_plant')
        .eq('dispatch_id', id);
      if (Array.isArray(confirmedSerialRows) && confirmedSerialRows.length > 0) {
        await syncDispatchSerialLifecycle(adminDb, {
          dispatch: { ...dispatch, status: 'confirmed', confirmed_at: nowIso },
          serialEntries: confirmedSerialRows,
          action: 'dispatch',
        });
      }
    } catch {}

    return NextResponse.json(
      {
        success: true,
        challan_number: challanNumber,
        message: 'Dispatch confirmed successfully and stock deducted.',
      },
      { status: 200 }
    );
  } catch (err) {
    console.error('API /dispatch/[id]/confirm POST error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}
