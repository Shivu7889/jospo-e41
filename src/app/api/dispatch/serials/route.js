import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { createAdminSupabase } from '@/lib/supabase-server';
import { resolveDispatchChallanNumber, resolveDispatchSerialsList, buildUnitUniquenessKeys, isVehicleInward } from '@/lib/dispatch';
import { sanitizePostgrestSearch } from '@/lib/dispatch-server';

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
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'dispatch'] });
    if (auth.error) return auth.error;
    const { supabase } = auth;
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

    // Serial Lookup / Warranty Search
    if (!qRaw) {
      return NextResponse.json({ success: true, results: [] }, { status: 200 });
    }

    // Support pasting full QR like "JSP|ICECOOL-55-CG-WG|000042" or "-JSP|...|000042" or "#000042"
    let cleanQ = qRaw.replace(/^[-+]/, '').trim();
    if (cleanQ.includes('|')) {
      const parts = cleanQ.split('|').map((s) => s.trim()).filter(Boolean);
      cleanQ = parts[parts.length - 1] || cleanQ;
    } else if (cleanQ.includes('#')) {
      const parts = cleanQ.split('#');
      cleanQ = (parts[parts.length - 1] || cleanQ).trim();
    }
    cleanQ = cleanQ.replace(/^[#\-_\s]+/, '').toUpperCase();

    const safeQuery = sanitizePostgrestSearch(cleanQ);
    const results = [];
    const seenResultKeys = new Set();

    // 1. Search dispatch_serials table
    let { data: dbSerials, error: serialErr } = safeQuery
      ? await adminDb
          .from('dispatch_serials')
          .select(`
            id,
            dispatch_id,
            model_id,
            model_code,
            qr_data,
            raw_qr,
            serial_number,
            unique_key,
            loaded_plant,
            is_active,
            created_at,
            cooler_models(id, name, code, qr_data),
            dispatches(id, vehicle_number, destination, from_location, dispatch_date, status, challan_number, driver_name, lr_number, remarks)
          `)
          .or(`serial_number.ilike.%${safeQuery}%,unique_key.ilike.%${safeQuery}%,model_code.ilike.%${safeQuery}%,qr_data.ilike.%${safeQuery}%,raw_qr.ilike.%${safeQuery}%`)
          .order('created_at', { ascending: false })
          .limit(50)
      : { data: [], error: null };

    if (
      serialErr &&
      safeQuery &&
      (serialErr.code === 'PGRST204' || serialErr.code === '42703' || serialErr.message?.includes('qr_data') || serialErr.message?.includes('raw_qr'))
    ) {
      const fbSerials = await adminDb
        .from('dispatch_serials')
        .select(`
          id,
          dispatch_id,
          model_id,
          model_code,
          serial_number,
          unique_key,
          loaded_plant,
          is_active,
          created_at,
          cooler_models(id, name, code, qr_data),
          dispatches(id, vehicle_number, destination, from_location, dispatch_date, status, challan_number, driver_name, lr_number, remarks)
        `)
        .or(`serial_number.ilike.%${safeQuery}%,unique_key.ilike.%${safeQuery}%,model_code.ilike.%${safeQuery}%`)
        .order('created_at', { ascending: false })
        .limit(50);
      dbSerials = fbSerials.data;
      serialErr = fbSerials.error;
    }

    if (!serialErr && Array.isArray(dbSerials)) {
      for (const row of dbSerials) {
        const d = row.dispatches || {};
        const key = `${row.dispatch_id}::${row.unique_key}`;
        if (seenResultKeys.has(key)) continue;
        seenResultKeys.add(key);
        results.push({
          id: row.id,
          dispatch_id: row.dispatch_id,
          serial_number: row.serial_number,
          model_code: row.model_code || row.cooler_models?.code || '',
          qr_data: row.qr_data || row.cooler_models?.qr_data || '',
          raw_qr: row.raw_qr || '',
          model_name: row.cooler_models?.name || row.model_code || 'Cooler',
          loaded_plant: row.loaded_plant || d.from_location || '',
          is_active: row.is_active !== false && d.status !== 'cancelled',
          vehicle_number: d.vehicle_number || '',
          destination: d.destination || '',
          dispatch_date: d.dispatch_date || '',
          status: d.status || '',
          challan_number: resolveDispatchChallanNumber(d),
          driver_name: d.driver_name || '',
          lr_number: d.lr_number || '',
        });
      }
    }

    // 2. Fallback / Historical lookup in dispatches.remarks ("Verified Box Serials")
    const { data: remarkDispatches } = await adminDb
      .from('dispatches')
      .select('id, vehicle_number, destination, from_location, dispatch_date, status, remarks')
      .ilike('remarks', `%${cleanQ}%`)
      .order('created_at', { ascending: false })
      .limit(50);

    for (const d of remarkDispatches || []) {
      if (isVehicleInward(d)) continue;
      const list = resolveDispatchSerialsList(d);
      for (const item of list) {
        if (
          item.serial_number?.toUpperCase().includes(cleanQ) ||
          item.unique_key?.toUpperCase().includes(cleanQ) ||
          item.model_code?.toUpperCase().includes(cleanQ) ||
          item.qr_data?.toUpperCase().includes(cleanQ) ||
          item.raw_qr?.toUpperCase().includes(cleanQ)
        ) {
          const key = `${d.id}::${item.unique_key}`;
          if (seenResultKeys.has(key)) continue;
          seenResultKeys.add(key);
          results.push({
            id: key,
            dispatch_id: d.id,
            serial_number: item.serial_number,
            model_code: item.model_code,
            qr_data: item.qr_data || '',
            raw_qr: item.raw_qr || '',
            model_name: item.model_code,
            loaded_plant: item.loaded_plant || d.from_location || '',
            is_active: d.status !== 'cancelled',
            vehicle_number: d.vehicle_number || '',
            destination: d.destination || '',
            dispatch_date: d.dispatch_date || '',
            status: d.status || '',
            challan_number: resolveDispatchChallanNumber(d),
            driver_name: '',
            lr_number: '',
          });
        }
      }
    }

    return NextResponse.json({ success: true, query: cleanQ, results }, { status: 200 });
  } catch (err) {
    console.error('API /dispatch/serials GET error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}
