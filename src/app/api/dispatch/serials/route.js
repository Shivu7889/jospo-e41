import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { createAdminSupabase } from '@/lib/supabase-server';
import { resolveDispatchChallanNumber, resolveDispatchSerialsList, buildUnitUniquenessKeys } from '@/lib/dispatch';
import { ALL_PLANTS_ID, isOwnerUser, normalizePlant } from '@/lib/plants';
import { lookupSerialFullLifecycle } from '@/lib/serial-lifecycle';

export const dynamic = 'force-dynamic';

/**
 * GET /api/dispatch/serials
 * 1) ?active_keys_only=true&exclude_dispatch_id=<uuid>
 *    Returns an in-memory map of all currently active (draft/confirmed) loaded box unique_keys across trucks
 *    for instant 0ms cross-truck duplicate detection in Step 2 scanner.
 * 2) ?q=<serial_or_model_or_qr>
 *    Searches dispatch_serials (plus historical remarks fallback) for Warranty / Serial traceability.
 */
export async function GET(request) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'dispatch', 'production'] });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;

    const { searchParams } = new URL(request.url);
    const activeKeysOnly = searchParams.get('active_keys_only') === 'true';
    const excludeDispatchId = searchParams.get('exclude_dispatch_id') || null;
    const qRaw = (searchParams.get('q') || '').trim();

    if (activeKeysOnly) {
      const activeKeys = {};

      // Paginate in 1000-row chunks (with extended qr_data/raw_qr columns and graceful fallback)
      let useBaseCols = false;
      let rows = [];
      let fetchFailed = false;
      for (let page = 0; page < 20; page++) {
        const from = page * 1000;
        const to = from + 999;
        const selectStr = useBaseCols
          ? 'unique_key, serial_number, model_code, dispatch_id, dispatches!inner(id, vehicle_number, destination, dispatch_date, status, remarks)'
          : 'unique_key, serial_number, model_code, qr_data, raw_qr, dispatch_id, dispatches!inner(id, vehicle_number, destination, dispatch_date, status, remarks)';

        let { data: chunk, error } = await adminDb
          .from('dispatch_serials')
          .select(selectStr)
          .eq('is_active', true)
          .neq('dispatches.status', 'cancelled')
          .order('created_at', { ascending: false })
          .range(from, to);

        if (
          error &&
          !useBaseCols &&
          (error.code === 'PGRST204' || error.code === '42703' || error.message?.includes('qr_data') || error.message?.includes('raw_qr'))
        ) {
          useBaseCols = true;
          const fbRes = await adminDb
            .from('dispatch_serials')
            .select('unique_key, serial_number, model_code, dispatch_id, dispatches!inner(id, vehicle_number, destination, dispatch_date, status, remarks)')
            .eq('is_active', true)
            .neq('dispatches.status', 'cancelled')
            .order('created_at', { ascending: false })
            .range(from, to);
          chunk = fbRes.data;
          error = fbRes.error;
        }

        if (error) {
          fetchFailed = true;
          break;
        }
        if (Array.isArray(chunk) && chunk.length > 0) {
          rows = rows.concat(chunk);
        }
        if (!chunk || chunk.length < 1000) break;
      }

      if (!fetchFailed && rows.length > 0) {
        for (const r of rows) {
          if (excludeDispatchId && r.dispatch_id === excludeDispatchId) continue;
          const d = r.dispatches || {};
          const meta = {
            dispatch_id: r.dispatch_id,
            vehicle_number: d.vehicle_number || '',
            destination: d.destination || '',
            dispatch_date: d.dispatch_date || '',
            status: d.status || '',
            challan_number: resolveDispatchChallanNumber(d),
          };
          if (r.unique_key) activeKeys[r.unique_key] = meta;
          for (const k of buildUnitUniquenessKeys({
            modelCode: r.model_code || '',
            qrData: r.qr_data || '',
            serialNumber: r.serial_number,
            rawQr: r.raw_qr || '',
          })) {
            if (!activeKeys[k]) activeKeys[k] = meta;
          }
        }
      } else {
        // Fallback: Parse recent non-cancelled dispatches that contain Verified Box Serials
        const { data: recentDispatches } = await adminDb
          .from('dispatches')
          .select('id, vehicle_number, destination, dispatch_date, status, from_location, remarks')
          .neq('status', 'cancelled')
          .ilike('remarks', '%Verified Box Serials:%')
          .order('created_at', { ascending: false })
          .limit(1000);

        for (const d of recentDispatches || []) {
          if (excludeDispatchId && d.id === excludeDispatchId) continue;
          const parsedList = resolveDispatchSerialsList(d);
          const meta = {
            dispatch_id: d.id,
            vehicle_number: d.vehicle_number || '',
            destination: d.destination || '',
            dispatch_date: d.dispatch_date || '',
            status: d.status || '',
            challan_number: resolveDispatchChallanNumber(d),
          };
          for (const item of parsedList) {
            if (item.unique_key && !activeKeys[item.unique_key]) {
              activeKeys[item.unique_key] = meta;
            }
            for (const k of buildUnitUniquenessKeys({
              modelCode: item.model_code,
              qrData: item.qr_data,
              serialNumber: item.serial_number,
              rawQr: item.raw_qr,
            })) {
              if (!activeKeys[k]) activeKeys[k] = meta;
            }
          }
        }
      }

      return NextResponse.json({ success: true, keys: activeKeys }, { status: 200 });
    }

    // Serial Lookup / Warranty Lifecycle Search
    if (!qRaw) {
      return NextResponse.json({ success: true, results: [] }, { status: 200 });
    }

    const isOwner = isOwnerUser(employee);
    const empPlant =
      employee?.plant && employee.plant !== ALL_PLANTS_ID ? normalizePlant(employee.plant) : null;

    const results = await lookupSerialFullLifecycle(adminDb, qRaw, {
      plantScope: !isOwner && empPlant ? empPlant : ALL_PLANTS_ID,
    });

    return NextResponse.json({ success: true, query: qRaw, results }, { status: 200 });
  } catch (err) {
    console.error('API /dispatch/serials GET error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}
