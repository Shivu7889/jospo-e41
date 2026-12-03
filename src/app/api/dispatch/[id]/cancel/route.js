import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { createAdminSupabase } from '@/lib/supabase-server';
import { resolveItemLoadedPlant } from '@/lib/dispatch';
import { releaseDispatchSerials } from '@/lib/dispatch-server';
import { normalizePlant } from '@/lib/plants';
import { clearStockCache } from '@/app/api/stock/route';
import { invalidateCache } from '@/lib/serverCache';

export const dynamic = 'force-dynamic';

/**
 * POST /api/dispatch/[id]/cancel
 * Cancel a confirmed dispatch and reverse deducted stock to the exact plant(s) it was loaded from.
 * Restricted to owner and admin roles.
 */
export async function POST(request, { params }) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin'] });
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

    const { data: dispatch, error: fetchErr } = await adminDb
      .from('dispatches')
      .select('*, dispatch_items(id, model_id, quantity, loaded_plant)')
      .eq('id', id)
      .single();

    if (fetchErr || !dispatch) {
      return NextResponse.json({ success: false, error: 'Dispatch not found.' }, { status: 404 });
    }

    if (dispatch.status !== 'confirmed') {
      return NextResponse.json(
        { success: false, error: `Only confirmed dispatches can be cancelled (current: ${dispatch.status}).` },
        { status: 400 }
      );
    }

    const items = dispatch.dispatch_items || [];
    const fallbackPlant = normalizePlant(dispatch.from_location || 'E41 G2');

    // Insert plant-accurate stock reversals
    if (items.length > 0) {
      const reversalRows = items.map((item) => {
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
        return NextResponse.json(
          { success: false, error: `Failed to reverse stock: ${stockErr.message}` },
          { status: 500 }
        );
      }
    }

    const nowIso = new Date().toISOString();
    const { error: updateErr } = await adminDb
      .from('dispatches')
      .update({
        status: 'cancelled',
        cancelled_at: nowIso,
        cancelled_by: employee.id,
        cancellation_reason: reason,
        updated_at: nowIso,
      })
      .eq('id', id);

    if (updateErr) {
      // Rollback inserted reversals if dispatch status update fails
      await adminDb
        .from('stock_transactions')
        .delete()
        .eq('reference_id', id)
        .eq('transaction_type', 'dispatch_reversal');
      return NextResponse.json(
        { success: false, error: `Failed to update dispatch status: ${updateErr.message}` },
        { status: 500 }
      );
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
