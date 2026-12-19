import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { createAdminSupabase } from '@/lib/supabase-server';
import { resolveItemLoadedPlant, resolveDispatchType, isVehicleInward } from '@/lib/dispatch';
import { releaseDispatchSerials } from '@/lib/dispatch-server';
import { normalizePlant, resolveDestinationPlant, resolveTransferStatus, resolveTransactionPlant } from '@/lib/plants';
import { clearStockCache } from '@/app/api/stock/route';
import { invalidateCache, isMissingSchemaError } from '@/lib/serverCache';

export const dynamic = 'force-dynamic';

/**
 * POST /api/dispatch/[id]/cancel
 * Cancel a confirmed dispatch and reverse deducted stock to the exact plant(s) it was loaded from.
 * Restricted to owner and admin roles.
 */
export async function POST(request, { params }) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin'], fresh: true });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;
    const { id } = params;

    const body = await request.json().catch(() => ({}));
    const reason = (body?.reason || '').trim();

    if (!reason) {
      return NextResponse.json(
        { success: false, error: 'Cancellation reason is required.' },
        { status: 400 }
      );
    }

    let { data: dispatch, error: fetchErr } = await adminDb
      .from('dispatches')
      .select('*, dispatch_items(id, model_id, quantity, loaded_plant)')
      .eq('id', id)
      .single();

    if (fetchErr && (fetchErr.code === 'PGRST204' || fetchErr.code === '42703' || fetchErr.message?.includes('loaded_plant'))) {
      const fbFetch = await adminDb
        .from('dispatches')
        .select('*, dispatch_items(id, model_id, quantity)')
        .eq('id', id)
        .single();
      dispatch = fbFetch.data;
      fetchErr = fbFetch.error;
    }

    if (fetchErr || !dispatch) {
      return NextResponse.json({ success: false, error: 'Dispatch not found.' }, { status: 404 });
    }

    if (isVehicleInward(dispatch)) {
      return NextResponse.json(
        { success: false, error: 'Vehicle Inward entries must be modified via /api/dispatch/inward.' },
        { status: 400 }
      );
    }

    if (dispatch.status !== 'confirmed') {
      return NextResponse.json(
        { success: false, error: `Only confirmed dispatches can be cancelled (current: ${dispatch.status}).` },
        { status: 409 }
      );
    }

    const items = dispatch.dispatch_items || [];
    const fallbackPlant = normalizePlant(dispatch.from_location || 'E41 G2');
    const isLocalTransfer = resolveDispatchType(dispatch) === 'local';
    const transferStatus = resolveTransferStatus(dispatch);
    const destPlant = resolveDestinationPlant(dispatch);

    // Atomically claim confirmed -> cancelled BEFORE inserting stock reversals (prevents double reversal race)
    const nowIso = new Date().toISOString();
    const { data: claimedCancel, error: updateErr } = await adminDb
      .from('dispatches')
      .update({
        status: 'cancelled',
        cancelled_at: nowIso,
        cancelled_by: employee.id,
        cancellation_reason: reason,
        updated_at: nowIso,
      })
      .eq('id', id)
      .eq('status', 'confirmed')
      .select('id')
      .maybeSingle();

    if (updateErr) {
      return NextResponse.json(
        { success: false, error: `Failed to update dispatch status: ${updateErr.message}` },
        { status: 500 }
      );
    }
    if (!claimedCancel) {
      return NextResponse.json(
        { success: false, error: 'Dispatch was already cancelled by another request.' },
        { status: 409 }
      );
    }

    // Restore exact original dispatch stock deductions (falling back to dispatch_items if ledger rows absent)
    let { data: dispatchStockRows, error: dsRowsErr } = await adminDb
      .from('stock_transactions')
      .select('model_id, quantity, plant, notes')
      .eq('reference_id', id)
      .eq('transaction_type', 'dispatch');
    if (dsRowsErr && isMissingSchemaError(dsRowsErr)) {
      const fb = await adminDb
        .from('stock_transactions')
        .select('model_id, quantity, notes')
        .eq('reference_id', id)
        .eq('transaction_type', 'dispatch');
      dispatchStockRows = fb.data;
    }

    let reversalRows = [];
    if (Array.isArray(dispatchStockRows) && dispatchStockRows.length > 0) {
      reversalRows = dispatchStockRows
        .filter((tx) => Number(tx.quantity) < 0)
        .map((tx) => {
          const plant = resolveTransactionPlant(tx) || fallbackPlant;
          return {
            model_id: tx.model_id,
            transaction_type: 'dispatch_reversal',
            quantity: Math.abs(Number(tx.quantity)),
            reference_id: id,
            employee_id: employee.id,
            plant,
            notes: `Dispatch cancelled (${plant}): ${reason}`,
          };
        });
    } else {
      reversalRows = items.map((item) => {
        const plant = item.loaded_plant
          ? normalizePlant(item.loaded_plant)
          : resolveItemLoadedPlant(item, dispatch) || fallbackPlant;

        return {
          model_id: item.model_id,
          transaction_type: 'dispatch_reversal',
          quantity: Math.abs(Number(item.quantity) || 0),
          reference_id: id,
          employee_id: employee.id,
          plant,
          notes: `Dispatch cancelled (${plant}): ${reason}`,
        };
      });
    }

    if (isLocalTransfer && transferStatus === 'received' && destPlant) {
      for (const item of items) {
        reversalRows.push({
          model_id: item.model_id,
          transaction_type: 'dispatch_reversal',
          quantity: -Math.abs(Number(item.quantity) || 0),
          reference_id: id,
          employee_id: employee.id,
          plant: destPlant,
          notes: `Received transfer cancelled — reversed from ${destPlant}: ${reason}`,
        });
      }
    }

    // Also reverse any co-load offloaded transfer_in credits and transfer_out debits tied to this dispatch
    let { data: transferInRows, error: tiRowsErr } = await adminDb
      .from('stock_transactions')
      .select('model_id, quantity, plant, transaction_type, notes')
      .eq('reference_id', id)
      .in('transaction_type', ['transfer_in', 'transfer_out', 'adjustment']);
    if (tiRowsErr && isMissingSchemaError(tiRowsErr)) {
      const fb = await adminDb
        .from('stock_transactions')
        .select('model_id, quantity, transaction_type, notes')
        .eq('reference_id', id)
        .in('transaction_type', ['transfer_in', 'transfer_out', 'adjustment']);
      transferInRows = fb.data;
    }

    if (Array.isArray(transferInRows) && transferInRows.length > 0 && !(isLocalTransfer && transferStatus === 'received')) {
      for (const tRow of transferInRows) {
        const notesStr = String(tRow.notes || '');
        const isTransferCredit =
          tRow.transaction_type === 'transfer_in' ||
          (tRow.transaction_type === 'adjustment' && notesStr.includes('[Transfer-In]'));
        const isTransferDebit =
          tRow.transaction_type === 'transfer_out' ||
          (tRow.transaction_type === 'adjustment' && notesStr.includes('[Transfer-Out]'));
        if (isTransferCredit && Number(tRow.quantity) > 0) {
          reversalRows.push({
            model_id: tRow.model_id,
            transaction_type: 'dispatch_reversal',
            quantity: -Math.abs(Number(tRow.quantity)),
            reference_id: id,
            employee_id: employee.id,
            plant: resolveTransactionPlant(tRow) || fallbackPlant,
            notes: `Co-load offloaded stock reversed on cancellation: ${reason}`,
          });
        } else if (isTransferDebit && Number(tRow.quantity) < 0) {
          reversalRows.push({
            model_id: tRow.model_id,
            transaction_type: 'dispatch_reversal',
            quantity: Math.abs(Number(tRow.quantity)),
            reference_id: id,
            employee_id: employee.id,
            plant: resolveTransactionPlant(tRow) || fallbackPlant,
            notes: `Co-load offload origin debit restored on cancellation: ${reason}`,
          });
        }
      }
    }

    if (reversalRows.length > 0) {
      let { error: stockErr } = await adminDb.from('stock_transactions').insert(reversalRows);
      if (stockErr && (stockErr.message?.includes('plant') || stockErr.code === 'PGRST204')) {
        const fbRows = reversalRows.map(({ plant, ...rest }) => ({
          ...rest,
          notes: `[Plant: ${plant}] ${rest.notes}`,
        }));
        const fbRes = await adminDb.from('stock_transactions').insert(fbRows);
        stockErr = fbRes.error;
      }

      if (stockErr) {
        // Roll back status claim so dispatch remains confirmed
        await adminDb
          .from('dispatches')
          .update({
            status: 'confirmed',
            cancelled_at: null,
            cancelled_by: null,
            cancellation_reason: null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', id)
          .eq('status', 'cancelled');

        return NextResponse.json(
          { success: false, error: `Failed to reverse stock: ${stockErr.message}` },
          { status: 500 }
        );
      }
    }

    await releaseDispatchSerials(adminDb, id);
    clearStockCache();
    invalidateCache('dispatch_', 'planning_');

    return NextResponse.json({
      success: true,
      message: `Dispatch ${dispatch.vehicle_number} cancelled, box serials released, and stock reversed.`,
    });
  } catch (err) {
    console.error('API /dispatch/[id]/cancel POST error:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Internal Server Error' },
      { status: 500 }
    );
  }
}
