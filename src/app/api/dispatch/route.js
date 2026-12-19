import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { getTodayIST } from '@/lib/date';
import {
  formatDispatchRemarks,
  formatDispatchErpMeta,
  cleanDispatchRemarks,
  isDispatchRelevantToPlant,
  isVehicleInward,
} from '@/lib/dispatch';
import {
  generateNextChallanNumber,
  resolveOrUpsertParty,
  buildSerialEntriesFromItems,
  checkCrossTruckSerialConflicts,
  syncDispatchSerials,
  sanitizePostgrestSearch,
} from '@/lib/dispatch-server';
import {
  ALL_PLANTS_ID,
  normalizePlant,
  matchExplicitPlant,
  isOwnerUser,
  isRawMaterialModel,
  resolveModelManufacturingPlant,
} from '@/lib/plants';
import { createAdminSupabase } from '@/lib/supabase-server';
import { clearStockCache } from '@/app/api/stock/route';
import { getCached, setCached, invalidateCache, isFeatureDisabled, markFeatureDisabled, isMissingSchemaError } from '@/lib/serverCache';

export const dynamic = 'force-dynamic';
const DISPATCH_CACHE_TTL = 10 * 1000;

// GET: List dispatches with items, models, parties, serials, and employee info
export async function GET(request) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'dispatch'] });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;
    const { searchParams } = new URL(request.url);

    const status = searchParams.get('status');
    const dispatchTypeParam = searchParams.get('type');
    const plantParam = searchParams.get('plant');
    const dateFrom = searchParams.get('date_from');
    const dateTo = searchParams.get('date_to');
    const search = (searchParams.get('search') || '').trim();
    const offsetParam = Math.max(parseInt(searchParams.get('offset') || '0', 10) || 0, 0);
    const limitParam = Math.min(parseInt(searchParams.get('limit') || '80', 10) || 80, 300);
    const forceRefresh = searchParams.get('refresh') === 'true';

    const isOwner = isOwnerUser(employee);
    const empPlant = employee?.plant ? normalizePlant(employee.plant) : ALL_PLANTS_ID;
    const isPlantScoped = !isOwner && empPlant && empPlant !== ALL_PLANTS_ID;
    const targetPlant = isPlantScoped
      ? empPlant
      : plantParam && plantParam !== ALL_PLANTS_ID && plantParam !== 'ALL'
      ? normalizePlant(plantParam)
      : ALL_PLANTS_ID;
    const scopeKey = targetPlant || ALL_PLANTS_ID;
    // Scan a larger window when scoped to a plant so secondary plants (D4, C116) aren't starved by E41 volume
    const dbScanLimit = scopeKey !== ALL_PLANTS_ID ? Math.min(Math.max(limitParam * 4, 200), 400) : limitParam;

    const cacheKey = `dispatch_${scopeKey}_${status || 'all'}_${dispatchTypeParam || 'all'}_${dateFrom || ''}_${dateTo || ''}_${search}_${offsetParam}_${limitParam}`;
    if (!forceRefresh) {
      const cached = getCached(cacheKey);
      if (cached) {
        return NextResponse.json(cached, { headers: { 'X-Cache': 'HIT' } });
      }
    }

    const buildDispatchQuery = (relationTier = 'full') => {
      const hasExt = relationTier !== 'basic';
      const serialSelect =
        relationTier === 'full'
          ? `dispatch_serials(
          id,
          model_id,
          model_code,
          qr_data,
          raw_qr,
          serial_number,
          unique_key,
          loaded_plant,
          is_active
        ),`
          : relationTier === 'base_serials'
            ? `dispatch_serials(
          id,
          model_id,
          model_code,
          serial_number,
          unique_key,
          loaded_plant,
          is_active
        ),`
            : '';

      const selectClause = hasExt
        ? `
        *,
        parties(
          id,
          name,
          gstin,
          phone,
          city,
          state,
          address
        ),
        ${serialSelect}
        dispatch_items(
          id,
          quantity,
          model_id,
          loaded_plant,
          loaded_by,
          cooler_models(
            id,
            name,
            code,
            qr_data
          )
        ),
        employees!dispatches_employee_id_fkey(
          id,
          name,
          email,
          role
        ),
        cancelled_by_employee:employees!dispatches_cancelled_by_fkey(
          id,
          name
        )
      `
        : `
          *,
          dispatch_items(
            id,
            quantity,
            model_id,
            cooler_models(
              id,
              name,
              code,
              qr_data
            )
          ),
          employees!dispatches_employee_id_fkey(
            id,
            name,
            email,
            role
          ),
          cancelled_by_employee:employees!dispatches_cancelled_by_fkey(
            id,
            name
          )
        `;

      let q = adminDb
        .from('dispatches')
        .select(selectClause)
        .or('remarks.is.null,remarks.not.ilike.%[Inward: true]%')
        .order('created_at', { ascending: false })
        .range(offsetParam, offsetParam + dbScanLimit - 1);

      if (status && status !== 'all') q = q.eq('status', status);
      if (hasExt && dispatchTypeParam && (dispatchTypeParam === 'local' || dispatchTypeParam === 'party')) {
        q = q.eq('dispatch_type', dispatchTypeParam);
      }
      if (dateFrom) q = q.gte('dispatch_date', dateFrom);
      if (dateTo) q = q.lte('dispatch_date', dateTo);
      if (search) {
        const cleanSearch = sanitizePostgrestSearch(search);
        if (cleanSearch) {
          q = hasExt
            ? q.or(
                `vehicle_number.ilike.%${cleanSearch}%,destination.ilike.%${cleanSearch}%,challan_number.ilike.%${cleanSearch}%,lr_number.ilike.%${cleanSearch}%,driver_name.ilike.%${cleanSearch}%,remarks.ilike.%${cleanSearch}%`
              )
            : q.or(`vehicle_number.ilike.%${cleanSearch}%,destination.ilike.%${cleanSearch}%`);
        }
      }
      return q;
    };

    const initialTier = isFeatureDisabled('dispatch_ext')
      ? 'basic'
      : isFeatureDisabled('dispatch_ext_qr')
        ? 'base_serials'
        : 'full';

    let { data, error } = await buildDispatchQuery(initialTier);

    if (initialTier === 'full' && error && isMissingSchemaError(error)) {
      markFeatureDisabled('dispatch_ext_qr', 30 * 1000);
      const midRes = await buildDispatchQuery('base_serials');
      data = midRes.data;
      error = midRes.error;
    }

    if (initialTier !== 'basic' && error && isMissingSchemaError(error)) {
      markFeatureDisabled('dispatch_ext', 30 * 1000);
      const fbRes = await buildDispatchQuery('basic');
      data = fbRes.data;
      error = fbRes.error;
    }

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    const fetchedCount = (data || []).length;
    const rawList = (data || []).filter((d) => !isVehicleInward(d));
    const list = scopeKey !== ALL_PLANTS_ID
      ? rawList.filter((d) => isDispatchRelevantToPlant(d, scopeKey))
      : rawList;
    const payload = {
      data: list,
      nextOffset: offsetParam + fetchedCount,
      hasMore: fetchedCount === dbScanLimit,
    };
    setCached(cacheKey, payload, DISPATCH_CACHE_TTL);

    return NextResponse.json(payload, { status: 200 });
  } catch (err) {
    console.error('API /dispatch GET error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}

// POST: Create a new dispatch (draft or auto-confirmed)
export async function POST(request) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'dispatch'] });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;

    const body = await request.json();
    const {
      vehicle_number,
      from_location = 'E41 G2',
      destination,
      destination_plant,
      dispatch_date = getTodayIST(),
      remarks,
      dispatch_type = 'party',
      is_coloading = false,
      next_loading_plant = null,
      items = [],
      auto_confirm = false,
      plan_id = null,
      // Batch 1 & 2 ERP Compliance + Party + Logistics fields
      party_id = null,
      party_gstin = '',
      party_phone = '',
      party_city = '',
      party_address = '',
      driver_name = '',
      driver_phone = '',
      transporter_name = '',
      lr_number = '',
      eway_bill_no = '',
      invoice_number = '',
      seal_number = '',
    } = body;

    const normalizedDispatchDate = (dispatch_date && String(dispatch_date).trim()) || getTodayIST();
    const normalizedType = dispatch_type === 'local' ? 'local' : 'party';
    const normalizedFromPlant = normalizePlant(from_location || 'E41 G2');
    const isOwner = isOwnerUser(employee);
    const isOwnerOrAdmin = isOwner || employee.role === 'admin';
    const userPlant = employee.plant && employee.plant !== 'ALL' ? normalizePlant(employee.plant) : '';
    if (!isOwnerOrAdmin && userPlant && userPlant !== normalizedFromPlant) {
      return NextResponse.json(
        { error: `Unauthorized: You can only create dispatches from your assigned plant (${userPlant}).` },
        { status: 403 }
      );
    }
    const destPlant = normalizedType === 'local'
      ? (destination_plant ? normalizePlant(destination_plant) : normalizePlant(destination))
      : null;

    if (normalizedType === 'local' && normalizedFromPlant === destPlant) {
      return NextResponse.json(
        { error: `Invalid dispatch: Origin plant (${normalizedFromPlant}) and destination plant (${destPlant}) cannot be the same.` },
        { status: 400 }
      );
    }

    const isCoLoad = normalizedType === 'party' && Boolean(is_coloading) && normalizedFromPlant !== 'F37';
    const nextPlantRaw = isCoLoad && next_loading_plant ? matchExplicitPlant(next_loading_plant) : null;
    const nextPlant = nextPlantRaw && nextPlantRaw !== 'F37' && nextPlantRaw !== 'ALL' && nextPlantRaw !== normalizedFromPlant
      ? nextPlantRaw
      : null;

    if (isCoLoad && !nextPlant) {
      return NextResponse.json(
        { error: 'Please select a valid secondary loading plant (different from origin and not F37).' },
        { status: 400 }
      );
    }

    // 1. Validation
    if (!vehicle_number || !vehicle_number.trim()) {
      return NextResponse.json({ error: 'Vehicle number is required' }, { status: 400 });
    }
    if (!destination || !destination.trim()) {
      return NextResponse.json({ error: 'Destination is required' }, { status: 400 });
    }
    if (!Array.isArray(items) || items.length === 0) {
      return NextResponse.json({ error: 'At least one item must be added to dispatch' }, { status: 400 });
    }

    const employeeId = employee.id;

    // Validate item quantities & merge any duplicate model_id entries
    const mergedByModel = new Map();
    for (const item of items) {
      const qty = Number(item.quantity);
      if (!item.model_id || !Number.isInteger(qty) || qty <= 0) {
        return NextResponse.json(
          { error: 'All items must have a valid model_id and positive integer quantity' },
          { status: 400 }
        );
      }
      if (mergedByModel.has(item.model_id)) {
        const prev = mergedByModel.get(item.model_id);
        prev.quantity += qty;
        if (Array.isArray(item.scanned_serials)) {
          prev.scanned_serials = [...(prev.scanned_serials || []), ...item.scanned_serials];
        }
        if (Array.isArray(item.scanned_qrs)) {
          prev.scanned_qrs = [...(prev.scanned_qrs || []), ...item.scanned_qrs];
        }
      } else {
        mergedByModel.set(item.model_id, { ...item, quantity: qty });
      }
    }
    const normalizedItems = Array.from(mergedByModel.values());

    // 2. Verify model existence, active flag & F37 isolation in ONE batch query
    const uniqueModelIds = Array.from(new Set(normalizedItems.map((it) => it.model_id)));
    let { data: validModels, error: modelsErr } = await adminDb
      .from('cooler_models')
      .select('id, code, qr_data, manufacturing_plant, description, is_active')
      .in('id', uniqueModelIds);

    if (modelsErr && isMissingSchemaError(modelsErr)) {
      const fbModels = await adminDb
        .from('cooler_models')
        .select('id, code, qr_data, description, is_active')
        .in('id', uniqueModelIds);
      validModels = fbModels.data;
      modelsErr = fbModels.error;
    }

    if (modelsErr) {
      return NextResponse.json({ error: modelsErr.message }, { status: 400 });
    }

    const modelById = new Map((validModels || []).map((m) => [m.id, m]));
    const missingId = uniqueModelIds.find((id) => !modelById.has(id));
    if (missingId) {
      return NextResponse.json(
        { error: `Could not verify model ID: ${missingId}` },
        { status: 400 }
      );
    }

    for (const m of validModels || []) {
      if (m.is_active === false) {
        return NextResponse.json({ error: `Model ${m.code} is inactive and cannot be dispatched.` }, { status: 400 });
      }
      if (isRawMaterialModel(m)) {
        return NextResponse.json({ error: `Raw material ${m.code} cannot be dispatched as a cooler.` }, { status: 400 });
      }
      const mPlant = resolveModelManufacturingPlant(m);
      if (normalizedFromPlant === 'F37' && mPlant !== 'F37') {
        return NextResponse.json({ error: `Non-F37 model ${m.code} cannot be dispatched from F37.` }, { status: 400 });
      }
      if (normalizedFromPlant !== 'F37' && mPlant === 'F37') {
        return NextResponse.json({ error: `F37 honeycomb model ${m.code} cannot be dispatched from ${normalizedFromPlant}.` }, { status: 400 });
      }
    }

    const modelCodeById = new Map((validModels || []).map((m) => [m.id, { code: m.code, qr_data: m.qr_data }]));

    // 2.5 Build & verify cross-truck unique serial boxes BEFORE inserting
    const serialEntries = buildSerialEntriesFromItems(normalizedItems, modelCodeById, normalizedFromPlant);
    if (serialEntries.length > 0) {
      const conflict = await checkCrossTruckSerialConflicts(adminDb, serialEntries, null);
      if (conflict) {
        return NextResponse.json(
          {
            error: `Duplicate Box Serial #${conflict.serial_number}: Already loaded in ${conflict.vehicle_number} (${conflict.challan_number} · ${conflict.dispatch_date}). Cancel that dispatch or remove the box first.`,
            conflict,
          },
          { status: 409 }
        );
      }
    }

    // 2.8 Only reserve an official sequential FY Challan No when confirming; always resolve Party Master
    const [challanNumber, resolvedPartyId] = await Promise.all([
      auto_confirm ? generateNextChallanNumber(adminDb) : Promise.resolve(null),
      resolveOrUpsertParty(adminDb, {
        party_id,
        destination: destination.trim(),
        dispatch_type: normalizedType,
        employeeId,
        party_gstin,
        party_phone,
        party_city,
        party_address,
      }),
    ]);

    // 3. Insert dispatch record with dispatch_type, destination_plant, co-loading, logistics & sanitized remarks
    const initialTransferStatus = 'completed';
    const sanitizedUserRemarks = cleanDispatchRemarks(remarks);
    let compiledRemarks = formatDispatchRemarks(sanitizedUserRemarks, normalizedType, {
      isCoLoading: isCoLoad,
      nextLoadingPlant: nextPlant,
      status: isCoLoad ? 'part_loaded' : null,
    });
    if (normalizedFromPlant) {
      compiledRemarks = `[Plant: ${normalizedFromPlant}] ${compiledRemarks}`.trim();
    }
    if (destPlant) {
      compiledRemarks = `[DestPlant: ${destPlant}] [TransferStatus: ${initialTransferStatus}] ${compiledRemarks}`.trim();
    }

    const erpMetaTag = formatDispatchErpMeta({
      challan_number: challanNumber,
      driver_name,
      driver_phone,
      transporter_name,
      lr_number,
      eway_bill_no,
      invoice_number,
      seal_number,
      party_id: resolvedPartyId,
      party_gstin,
      party_phone,
      party_city,
      party_address,
    });
    if (erpMetaTag) {
      compiledRemarks = `${compiledRemarks} ${erpMetaTag}`.trim();
    }

    const insertPayload = {
      vehicle_number: vehicle_number.trim().toUpperCase(),
      from_location: normalizedFromPlant,
      destination: destination.trim(),
      dispatch_date: normalizedDispatchDate,
      remarks: compiledRemarks,
      status: 'draft',
      employee_id: employeeId,
      dispatch_type: normalizedType,
      destination_plant: destPlant,
      transfer_status: initialTransferStatus,
      is_coloading: isCoLoad,
      next_loading_plant: nextPlant,
      coloading_status: isCoLoad ? 'part_loaded' : 'not_applicable',
      challan_number: challanNumber,
      party_id: resolvedPartyId,
      driver_name: driver_name ? driver_name.trim() : null,
      driver_phone: driver_phone ? driver_phone.trim() : null,
      transporter_name: transporter_name ? transporter_name.trim() : null,
      lr_number: lr_number ? lr_number.trim().toUpperCase() : null,
      eway_bill_no: eway_bill_no ? eway_bill_no.trim() : null,
      invoice_number: invoice_number ? invoice_number.trim() : null,
      seal_number: seal_number ? seal_number.trim() : null,
      ...(plan_id ? { plan_id } : {}),
    };

    let { data: dispatchRecord, error: dispatchError } = await adminDb
      .from('dispatches')
      .insert(insertPayload)
      .select()
      .single();

    // Fallback if new ERP/multi-plant columns do not exist yet in Supabase schema cache
    if (
      dispatchError &&
      (dispatchError.message?.includes('destination_plant') ||
        dispatchError.message?.includes('plan_id') ||
        dispatchError.message?.includes('transfer_status') ||
        dispatchError.message?.includes('is_coloading') ||
        dispatchError.message?.includes('next_loading_plant') ||
        dispatchError.message?.includes('coloading_status') ||
        dispatchError.message?.includes('challan_number') ||
        dispatchError.message?.includes('party_id') ||
        dispatchError.message?.includes('driver_name') ||
        dispatchError.message?.includes('lr_number') ||
        dispatchError.code === 'PGRST204' ||
        dispatchError.code === '42703')
    ) {
      delete insertPayload.plan_id;
      delete insertPayload.destination_plant;
      delete insertPayload.transfer_status;
      delete insertPayload.is_coloading;
      delete insertPayload.next_loading_plant;
      delete insertPayload.coloading_status;
      delete insertPayload.dispatch_type;
      delete insertPayload.challan_number;
      delete insertPayload.party_id;
      delete insertPayload.driver_name;
      delete insertPayload.driver_phone;
      delete insertPayload.transporter_name;
      delete insertPayload.lr_number;
      delete insertPayload.eway_bill_no;
      delete insertPayload.invoice_number;
      delete insertPayload.seal_number;
      const retryResult = await adminDb
        .from('dispatches')
        .insert(insertPayload)
        .select()
        .single();
      dispatchRecord = retryResult.data;
      dispatchError = retryResult.error;
    }

    if (dispatchError) {
      return NextResponse.json({ error: dispatchError.message }, { status: 400 });
    }

    // 4. Insert dispatch_items
    const lineItems = normalizedItems.map((it) => ({
      dispatch_id: dispatchRecord.id,
      model_id: it.model_id,
      quantity: Number(it.quantity),
      loaded_plant: normalizedFromPlant,
      loaded_by: employeeId,
    }));

    let { error: itemsError } = await adminDb
      .from('dispatch_items')
      .insert(lineItems);

    if (itemsError && (itemsError.message?.includes('loaded_plant') || itemsError.code === 'PGRST204')) {
      // Fallback if loaded_plant column not added yet
      const fallbackItems = normalizedItems.map((it) => ({
        dispatch_id: dispatchRecord.id,
        model_id: it.model_id,
        quantity: Number(it.quantity),
      }));
      const fbResult = await adminDb.from('dispatch_items').insert(fallbackItems);
      itemsError = fbResult.error;
    }

    if (itemsError) {
      // Rollback dispatch header
      await adminDb.from('dispatches').delete().eq('id', dispatchRecord.id);
      return NextResponse.json({ error: itemsError.message }, { status: 400 });
    }

    // 4.5 Persist unique box serials (if table exists)
    if (serialEntries.length > 0) {
      const serialSync = await syncDispatchSerials(adminDb, dispatchRecord.id, serialEntries);
      if (serialSync?.error) {
        // Unique constraint race condition safety: rollback
        await adminDb.from('dispatch_items').delete().eq('dispatch_id', dispatchRecord.id);
        await adminDb.from('dispatches').delete().eq('id', dispatchRecord.id);
        return NextResponse.json(
          { error: `Box serial already assigned to another dispatch (${serialSync.error})` },
          { status: 409 }
        );
      }
    }

    // 5. If auto_confirm, atomically claim draft -> confirmed & deduct plant-accurate stock
    if (auto_confirm) {
      const originPlant = normalizePlant(dispatchRecord.from_location || 'E41 G2');
      const nowIso = new Date().toISOString();
      const { data: claimed, error: claimErr } = await adminDb
        .from('dispatches')
        .update({
          status: 'confirmed',
          confirmed_at: nowIso,
          updated_at: nowIso,
        })
        .eq('id', dispatchRecord.id)
        .eq('status', 'draft')
        .select('id')
        .maybeSingle();

      if (claimErr || !claimed) {
        await syncDispatchSerials(adminDb, dispatchRecord.id, []);
        await adminDb.from('dispatch_items').delete().eq('dispatch_id', dispatchRecord.id);
        await adminDb.from('dispatches').delete().eq('id', dispatchRecord.id);
        return NextResponse.json(
          { error: claimErr?.message || 'Could not confirm dispatch atomically.' },
          { status: 409 }
        );
      }

      const stockEntries = lineItems.map((it) => ({
        model_id: it.model_id,
        transaction_type: 'dispatch',
        quantity: -Math.abs(Number(it.quantity)),
        reference_id: dispatchRecord.id,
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
        await syncDispatchSerials(adminDb, dispatchRecord.id, []);
        await adminDb.from('dispatch_items').delete().eq('dispatch_id', dispatchRecord.id);
        await adminDb.from('dispatches').delete().eq('id', dispatchRecord.id);
        return NextResponse.json(
          { error: `Stock deduction error: ${stockErr.message}` },
          { status: 500 }
        );
      }

      dispatchRecord.status = 'confirmed';
      clearStockCache();
    }

    // 5.5 Update linked dispatch plan status (mark 'loading' if multi-plant/co-load stops remain, else 'completed')
    if (plan_id && dispatchRecord.status === 'confirmed') {
      try {
        let nextPlanStatus = isCoLoad ? 'loading' : 'completed';
        if (!isCoLoad) {
          const { data: planMeta } = await adminDb
            .from('dispatch_plans')
            .select('plant, dispatch_mode, dispatch_plan_items(model_id, plant)')
            .eq('id', plan_id)
            .maybeSingle();
          if (planMeta && (planMeta.plant === 'MULTI' || planMeta.dispatch_mode === 'split')) {
            const dispatchedIds = new Set(lineItems.map((it) => it.model_id));
            const hasRemainingPlantItems = (planMeta.dispatch_plan_items || []).some(
              (pi) => pi.plant && normalizePlant(pi.plant) !== normalizedFromPlant && !dispatchedIds.has(pi.model_id)
            );
            if (hasRemainingPlantItems) nextPlanStatus = 'loading';
          }
        }
        await adminDb
          .from('dispatch_plans')
          .update({
            status: nextPlanStatus,
            linked_dispatch_id: dispatchRecord.id,
            updated_at: new Date().toISOString(),
          })
          .eq('id', plan_id);
      } catch (planErr) {
        console.warn('Could not update dispatch_plans for plan_id:', plan_id, planErr);
      }
    }

    invalidateCache('dispatch_', 'planning_', 'parties_');

    // 6. Return response
    return NextResponse.json(
      {
        success: true,
        data: {
          ...dispatchRecord,
          challan_number: dispatchRecord.challan_number || challanNumber,
          items: lineItems,
        },
      },
      { status: 201 }
    );
  } catch (err) {
    console.error('API /dispatch POST error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}
