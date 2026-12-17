import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { createAdminSupabase } from '@/lib/supabase-server';
import {
  cleanDispatchRemarks,
  resolveInwardPlant,
  resolveInwardSource,
  resolveInwardSerialsList,
  resolveDispatchLogistics,
  isVehicleInward,
} from '@/lib/dispatch';
import {
  validateAndPrepareInwardPayload,
  releaseIncomingDispatchSerials,
  insertInwardStockTransactions,
} from '@/lib/inward-server';
import { sanitizePostgrestSearch } from '@/lib/dispatch-server';
import { ALL_PLANTS_ID, normalizePlant, isOwnerUser } from '@/lib/plants';
import { getCached, setCached, invalidateCache } from '@/lib/serverCache';
import { clearStockCache } from '@/app/api/stock/route';

export const dynamic = 'force-dynamic';
const INWARD_CACHE_TTL = 10 * 1000;

export async function GET(request) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'dispatch'] });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;

    const { searchParams } = new URL(request.url);
    const plantParam = searchParams.get('plant');
    const dateFrom = searchParams.get('date_from');
    const dateTo = searchParams.get('date_to');
    const search = (searchParams.get('search') || '').trim();
    const forceRefresh = searchParams.get('refresh') === 'true';

    const isOwner = isOwnerUser(employee);
    const empPlant = employee?.plant ? normalizePlant(employee.plant) : ALL_PLANTS_ID;
    const isPlantScoped = !isOwner && empPlant && empPlant !== ALL_PLANTS_ID;
    const targetPlant = isPlantScoped
      ? empPlant
      : plantParam && plantParam !== ALL_PLANTS_ID
      ? normalizePlant(plantParam)
      : ALL_PLANTS_ID;

    const cacheKey = `inward_${targetPlant}_${dateFrom || ''}_${dateTo || ''}_${search}`;
    if (!forceRefresh) {
      const cached = getCached(cacheKey);
      if (cached) {
        return NextResponse.json(cached, { headers: { 'X-Cache': 'HIT' } });
      }
    }

    const buildQuery = (withExtended = true) => {
      const selectStr = withExtended
        ? `
        *,
        dispatch_items(
          id,
          quantity,
          model_id,
          loaded_plant,
          cooler_models(id, name, code, qr_data)
        ),
        employees!dispatches_employee_id_fkey(id, name, email, role)
      `
        : `
        *,
        dispatch_items(
          id,
          quantity,
          model_id,
          cooler_models(id, name, code, qr_data)
        ),
        employees!dispatches_employee_id_fkey(id, name, email, role)
      `;

      let q = adminDb
        .from('dispatches')
        .select(selectStr)
        .ilike('remarks', '%[Inward: true]%')
        .neq('status', 'cancelled')
        .order('dispatch_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(200);

      if (dateFrom) q = q.gte('dispatch_date', dateFrom);
      if (dateTo) q = q.lte('dispatch_date', dateTo);
      if (search) {
        const cleanSearch = sanitizePostgrestSearch(search);
        if (cleanSearch) {
          q = q.or(`vehicle_number.ilike.%${cleanSearch}%,from_location.ilike.%${cleanSearch}%,destination.ilike.%${cleanSearch}%,remarks.ilike.%${cleanSearch}%`);
        }
      }
      return q;
    };

    let { data, error } = await buildQuery(true);
    if (error && (error.code === 'PGRST204' || error.code === '42703' || error.message?.includes('loaded_plant'))) {
      const fb = await buildQuery(false);
      data = fb.data;
      error = fb.error;
    }

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    const list = (data || [])
      .filter((d) => {
        if (!isVehicleInward(d)) return false;
        const recvPlant = resolveInwardPlant(d);
        if (targetPlant !== ALL_PLANTS_ID) {
          return recvPlant === targetPlant;
        }
        return recvPlant !== 'F37';
      })
      .map((d) => {
        const src = resolveInwardSource(d);
        const log = resolveDispatchLogistics(d);
        const serials = resolveInwardSerialsList(d);
        return {
          ...d,
          receiving_plant: resolveInwardPlant(d),
          source_type: src.sourceType,
          source_name: src.sourceName,
          source_plant: src.sourcePlant,
          clean_notes: cleanDispatchRemarks(d.remarks || ''),
          inward_serials: serials,
          logistics: log,
          total_quantity: (d.dispatch_items || []).reduce((sum, it) => sum + (Number(it.quantity) || 0), 0),
        };
      });

    const payload = { success: true, data: list };
    setCached(cacheKey, payload, INWARD_CACHE_TTL);
    return NextResponse.json(payload, { status: 200 });
  } catch (err) {
    console.error('API /dispatch/inward GET error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'dispatch'] });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;

    const body = await request.json().catch(() => ({}));
    const prep = await validateAndPrepareInwardPayload(adminDb, employee, body, null);
    if (prep.error) {
      return NextResponse.json({ error: prep.error }, { status: prep.status || 400 });
    }

    const nowIso = new Date().toISOString();
    const insertPayload = {
      vehicle_number: prep.vehicleNumber,
      from_location: prep.sourceLabel,
      destination: prep.receivingPlant,
      destination_plant: prep.receivingPlant,
      dispatch_date: prep.dispatchDate,
      remarks: prep.compiledRemarks,
      status: 'confirmed',
      confirmed_at: nowIso,
      received_at: nowIso,
      received_by: employee.id,
      transfer_status: 'received',
      dispatch_type: prep.sourceType === 'plant' ? 'local' : 'party',
      employee_id: employee.id,
      driver_name: prep.driver_name,
      driver_phone: prep.driver_phone,
      transporter_name: prep.transporter_name,
      lr_number: prep.lr_number,
      invoice_number: prep.invoice_number,
      seal_number: prep.seal_number,
    };

    let { data: inwardRecord, error: insertErr } = await adminDb
      .from('dispatches')
      .insert(insertPayload)
      .select()
      .single();

    if (
      insertErr &&
      (insertErr.code === 'PGRST204' ||
        insertErr.code === '42703' ||
        insertErr.message?.includes('destination_plant') ||
        insertErr.message?.includes('dispatch_type') ||
        insertErr.message?.includes('received_at') ||
        insertErr.message?.includes('transfer_status') ||
        insertErr.message?.includes('driver_name'))
    ) {
      const {
        destination_plant,
        received_at,
        received_by,
        transfer_status,
        dispatch_type,
        driver_name,
        driver_phone,
        transporter_name,
        lr_number,
        invoice_number,
        seal_number,
        ...basePayload
      } = insertPayload;
      const fbRes = await adminDb.from('dispatches').insert(basePayload).select().single();
      inwardRecord = fbRes.data;
      insertErr = fbRes.error;
    }

    if (insertErr || !inwardRecord) {
      return NextResponse.json(
        { error: insertErr?.message || 'Failed to create Vehicle Inward record.' },
        { status: 400 }
      );
    }

    const lineItems = prep.normalizedItems.map((it) => ({
      dispatch_id: inwardRecord.id,
      model_id: it.model_id,
      quantity: Math.abs(Number(it.quantity)),
      loaded_plant: prep.receivingPlant,
      loaded_by: employee.id,
    }));

    let { error: itemsErr } = await adminDb.from('dispatch_items').insert(lineItems);
    if (itemsErr && (itemsErr.code === 'PGRST204' || itemsErr.code === '42703' || itemsErr.message?.includes('loaded_plant'))) {
      const fbItems = lineItems.map(({ loaded_plant, loaded_by, ...rest }) => rest);
      const fbItemRes = await adminDb.from('dispatch_items').insert(fbItems);
      itemsErr = fbItemRes.error;
    }

    if (itemsErr) {
      await adminDb.from('dispatches').delete().eq('id', inwardRecord.id);
      return NextResponse.json({ error: `Failed to save inward items: ${itemsErr.message}` }, { status: 400 });
    }

    const { error: stockErr } = await insertInwardStockTransactions(adminDb, {
      inwardId: inwardRecord.id,
      receivingPlant: prep.receivingPlant,
      vehicleNumber: prep.vehicleNumber,
      sourceLabel: prep.sourceLabel,
      sourceType: prep.sourceType,
      returnCondition: prep.returnCondition,
      items: lineItems,
      employeeId: employee.id,
    });

    if (stockErr) {
      await adminDb.from('dispatch_items').delete().eq('dispatch_id', inwardRecord.id);
      await adminDb.from('dispatches').delete().eq('id', inwardRecord.id);
      return NextResponse.json(
        { error: `Failed to add inward stock to ${prep.receivingPlant}: ${stockErr.message}` },
        { status: 500 }
      );
    }

    // Release active dispatch_serials lock ONLY when returned coolers are resellable or internal transfers
    if (prep.returnCondition === 'resellable' || prep.sourceType !== 'party_return') {
      await releaseIncomingDispatchSerials(adminDb, prep.inwardSerials);
    }

    await releaseIncomingDispatchSerials(adminDb, prep.inwardSerials);

    const totalQty = lineItems.reduce((sum, it) => sum + it.quantity, 0);
    clearStockCache();
    invalidateCache('inward_', 'dispatch_', 'dashboard_', 'planning_');

    return NextResponse.json(
      {
        success: true,
        message: `Vehicle ${prep.vehicleNumber} inward saved! Added ${totalQty} cooler(s) to ${prep.receivingPlant} warehouse stock.`,
        data: {
          ...inwardRecord,
          receiving_plant: prep.receivingPlant,
          items: lineItems,
          total_quantity: totalQty,
        },
      },
      { status: 201 }
    );
  } catch (err) {
    console.error('API /dispatch/inward POST error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}
