import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import {
  formatDispatchRemarks,
  formatDispatchErpMeta,
  parseDispatchErpMeta,
  resolveDispatchChallanNumber,
  resolveDispatchType,
  isCoLoadingDispatch,
  resolveCoLoadingStatus,
  resolveNextLoadingPlant,
  resolveSecondPlant,
  resolveItemLoadedPlant,
  isDispatchRelevantToPlant,
  isVehicleInward,
} from '@/lib/dispatch';
import {
  resolveOrUpsertParty,
  buildSerialEntriesFromItems,
  checkCrossTruckSerialConflicts,
  syncDispatchSerials,
} from '@/lib/dispatch-server';
import {
  normalizePlant,
  isOwnerUser,
  resolveTransferStatus,
  isRawMaterialModel,
  resolveModelManufacturingPlant,
  resolveTransactionPlant,
} from '@/lib/plants';
import { createAdminSupabase } from '@/lib/supabase-server';
import { clearStockCache } from '@/app/api/stock/route';
import { invalidateCache, isMissingSchemaError } from '@/lib/serverCache';

/**
 * Helper to restore deleted/replaced dispatch_items rows while tolerating schemas
 * without extended loaded_plant / loaded_by columns.
 */
async function restoreDispatchItemsSnapshot(adminDb, previousItems) {
  if (!Array.isArray(previousItems) || previousItems.length === 0) return;
  const { error } = await adminDb.from('dispatch_items').insert(previousItems);
  if (error && isMissingSchemaError(error)) {
    const bare = previousItems.map(({ loaded_plant, loaded_by, ...rest }) => rest);
    await adminDb.from('dispatch_items').insert(bare);
  }
}

export const dynamic = 'force-dynamic';

// GET: Get single dispatch by id with line items, party, serials, and employee info
export async function GET(request, { params }) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'dispatch'] });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;
    const { id } = params;

    const buildSingleSelect = (tier = 'full') => {
      if (tier === 'basic') {
        return `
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
      }
      const serialSelect =
        tier === 'full'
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
          : `dispatch_serials(
          id,
          model_id,
          model_code,
          serial_number,
          unique_key,
          loaded_plant,
          is_active
        ),`;
      return `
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
      `;
    };

    let { data, error } = await adminDb
      .from('dispatches')
      .select(buildSingleSelect('full'))
      .eq('id', id)
      .single();

    if (error && isMissingSchemaError(error)) {
      const midQuery = await (adminDb || supabase)
        .from('dispatches')
        .select(buildSingleSelect('base_serials'))
        .eq('id', id)
        .single();
      data = midQuery.data;
      error = midQuery.error;
    }

    if (error && isMissingSchemaError(error)) {
      const fallbackQuery = await (adminDb || supabase)
        .from('dispatches')
        .select(buildSingleSelect('basic'))
        .eq('id', id)
        .single();
      data = fallbackQuery.data;
      error = fallbackQuery.error;
    }

    if (error && adminDb) {
      const adminFallback = await adminDb
        .from('dispatches')
        .select(`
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
          )
        `)
        .eq('id', id)
        .single();
      if (adminFallback.data) {
        data = adminFallback.data;
        error = null;
      }
    }

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }

    const isOwnerOrAdmin = isOwnerUser(employee) || employee?.role === 'admin';
    if (!isOwnerOrAdmin && employee?.plant && employee.plant !== 'ALL') {
      if (!isDispatchRelevantToPlant(data, employee.plant)) {
        return NextResponse.json(
          { error: `Unauthorized: You can only view dispatches linked to ${normalizePlant(employee.plant)} plant.` },
          { status: 403 }
        );
      }
    }

    return NextResponse.json({ data }, { status: 200 });
  } catch (err) {
    console.error('API /dispatch/[id] GET error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}

// PUT: Update dispatch (header info, co-loading route, or line items with stock sync)
export async function PUT(request, { params }) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['admin', 'dispatch', 'owner'] });
    if (auth.error) return auth.error;
    const { supabase } = auth;
    const adminDb = createAdminSupabase() || supabase;
    const { id } = params;
    const body = await request.json();

    // Verify existing dispatch status and metadata using adminDb to avoid RLS / column issues
    let { data: existing, error: checkError } = await adminDb
      .from('dispatches')
      .select('*')
      .eq('id', id)
      .single();

    if (checkError || !existing) {
      const userCheck = await supabase
        .from('dispatches')
        .select('*')
        .eq('id', id)
        .single();
      existing = userCheck.data;
      checkError = userCheck.error;
    }

    if (checkError || !existing) {
      console.error(`Dispatch ${id} lookup failed:`, checkError);
      return NextResponse.json({ error: 'Dispatch record not found' }, { status: 404 });
    }

    const isOwnerOrAdmin = isOwnerUser(auth.employee) || auth.employee.role === 'admin';
    const isDispatchStaff = auth.employee.role === 'dispatch';

    if (!isOwnerOrAdmin && !isDispatchStaff) {
      return NextResponse.json(
        { error: 'You do not have permission to modify dispatches.' },
        { status: 403 }
      );
    }

    if (isVehicleInward(existing)) {
      return NextResponse.json(
        { error: 'Vehicle Inward entries must be modified via /api/dispatch/inward.' },
        { status: 400 }
      );
    }

    if (existing.status === 'cancelled') {
      return NextResponse.json(
        { error: 'Cancelled dispatches cannot be modified.' },
        { status: 400 }
      );
    }

    const {
      vehicle_number,
      from_location,
      destination,
      destination_plant,
      dispatch_date,
      remarks,
      dispatch_type,
      transfer_status,
      is_coloading,
      coloading_status,
      next_loading_plant,
      second_plant,
      third_plant,
      items,
      party_id,
      party_gstin,
      party_phone,
      party_city,
      party_address,
      driver_name,
      driver_phone,
      transporter_name,
      lr_number,
      eway_bill_no,
      invoice_number,
      seal_number,
    } = body;

    const ROUTING_ONLY_KEYS = new Set([
      'is_coloading',
      'coloading_status',
      'next_loading_plant',
      'second_plant',
      'third_plant',
    ]);
    const bodyKeys = Object.keys(body || {}).filter((k) => body[k] !== undefined);
    const isRoutingUpdateOnly =
      items === undefined &&
      bodyKeys.length > 0 &&
      bodyKeys.every((k) => ROUTING_ONLY_KEYS.has(k));

    if (!isOwnerOrAdmin && existing.status !== 'draft' && !isRoutingUpdateOnly) {
      return NextResponse.json(
        { error: 'Only Admins or Owners can edit confirmed dispatches.' },
        { status: 403 }
      );
    }

    const userPlant = auth.employee.plant && auth.employee.plant !== 'ALL' ? normalizePlant(auth.employee.plant) : '';
    const existingOriginPlant = normalizePlant(existing.from_location || 'E41 G2');
    const nextStopPlant = resolveNextLoadingPlant(existing);
    const canModifyDispatch =
      !userPlant ||
      userPlant === existingOriginPlant ||
      (isRoutingUpdateOnly && nextStopPlant && userPlant === nextStopPlant);

    if (!isOwnerOrAdmin && !canModifyDispatch) {
      return NextResponse.json(
        { error: `Unauthorized: You can only modify dispatches from your assigned plant (${userPlant}).` },
        { status: 403 }
      );
    }

    if (
      !isOwnerOrAdmin &&
      from_location !== undefined &&
      userPlant &&
      normalizePlant(from_location) !== userPlant
    ) {
      return NextResponse.json(
        { error: `Unauthorized: Cannot reassign dispatch origin plant to ${normalizePlant(from_location)}.` },
        { status: 403 }
      );
    }

    const updateFields = {};
    if (vehicle_number !== undefined) {
      const vTrim = String(vehicle_number || '').trim().toUpperCase();
      if (!vTrim) return NextResponse.json({ error: 'Vehicle number cannot be empty.' }, { status: 400 });
      updateFields.vehicle_number = vTrim;
    }
    if (from_location !== undefined) updateFields.from_location = normalizePlant(from_location);
    if (destination !== undefined) {
      const dTrim = String(destination || '').trim();
      if (!dTrim) return NextResponse.json({ error: 'Destination cannot be empty.' }, { status: 400 });
      updateFields.destination = dTrim;
    }
    if (dispatch_date !== undefined) updateFields.dispatch_date = dispatch_date;

    // Only assign columns if they exist in schema
    if (destination_plant !== undefined && 'destination_plant' in existing) {
      updateFields.destination_plant = destination_plant ? destination_plant.trim() : null;
    }
    if (transfer_status !== undefined && 'transfer_status' in existing) {
      updateFields.transfer_status = transfer_status;
    }
    if (dispatch_type !== undefined && 'dispatch_type' in existing) {
      updateFields.dispatch_type = dispatch_type === 'local' ? 'local' : 'party';
    }
    if (driver_name !== undefined && 'driver_name' in existing) {
      updateFields.driver_name = driver_name ? driver_name.trim() : null;
    }
    if (driver_phone !== undefined && 'driver_phone' in existing) {
      updateFields.driver_phone = driver_phone ? driver_phone.trim() : null;
    }
    if (transporter_name !== undefined && 'transporter_name' in existing) {
      updateFields.transporter_name = transporter_name ? transporter_name.trim() : null;
    }
    if (lr_number !== undefined && 'lr_number' in existing) {
      updateFields.lr_number = lr_number ? lr_number.trim().toUpperCase() : null;
    }
    if (eway_bill_no !== undefined && 'eway_bill_no' in existing) {
      updateFields.eway_bill_no = eway_bill_no ? eway_bill_no.trim() : null;
    }
    if (invoice_number !== undefined && 'invoice_number' in existing) {
      updateFields.invoice_number = invoice_number ? invoice_number.trim() : null;
    }
    if (seal_number !== undefined && 'seal_number' in existing) {
      updateFields.seal_number = seal_number ? seal_number.trim() : null;
    }

    // Co-loading fields
    const effectiveIsCoLoading = is_coloading !== undefined ? Boolean(is_coloading) : isCoLoadingDispatch(existing);
    const effectiveCoLoadingStatus = !effectiveIsCoLoading
      ? 'not_applicable'
      : coloading_status !== undefined
      ? (coloading_status || 'part_loaded')
      : (resolveCoLoadingStatus(existing) || 'part_loaded');

    let effectiveNextLoadingPlant = null;
    if (effectiveIsCoLoading && effectiveCoLoadingStatus === 'part_loaded') {
      effectiveNextLoadingPlant = next_loading_plant !== undefined
        ? (next_loading_plant ? normalizePlant(next_loading_plant) : null)
        : resolveNextLoadingPlant(existing);
    }

    if (is_coloading !== undefined || coloading_status !== undefined || next_loading_plant !== undefined) {
      if ('is_coloading' in existing) updateFields.is_coloading = effectiveIsCoLoading;
      if ('coloading_status' in existing) updateFields.coloading_status = effectiveCoLoadingStatus;
      if ('next_loading_plant' in existing) updateFields.next_loading_plant = effectiveNextLoadingPlant;
    }
    if (second_plant !== undefined && 'second_plant' in existing) {
      updateFields.second_plant = second_plant ? normalizePlant(second_plant) : null;
    }
    if (third_plant !== undefined && 'third_plant' in existing) {
      updateFields.third_plant = third_plant ? normalizePlant(third_plant) : null;
    }

    const effectiveType = dispatch_type || existing.dispatch_type || resolveDispatchType(existing);
    const effectiveFromPlant = normalizePlant(updateFields.from_location || existing.from_location || 'E41 G2');
    const effectiveDest = updateFields.destination || existing.destination || '';
    const effectiveDestPlant = updateFields.destination_plant !== undefined
      ? (updateFields.destination_plant ? normalizePlant(updateFields.destination_plant) : null)
      : (existing.destination_plant ? normalizePlant(existing.destination_plant) : null);

    if (effectiveType === 'local') {
      const targetPlant = effectiveDestPlant || normalizePlant(effectiveDest);
      if (effectiveFromPlant === targetPlant) {
        return NextResponse.json(
          { error: `Invalid dispatch: Origin plant (${effectiveFromPlant}) and destination plant (${targetPlant}) cannot be the same.` },
          { status: 400 }
        );
      }
    }

    // Resolve/upsert party if destination changed or party details provided
    if (
      effectiveType === 'party' &&
      (party_id !== undefined || destination !== undefined || party_gstin !== undefined || party_phone !== undefined)
    ) {
      const resolvedPartyId = await resolveOrUpsertParty(adminDb, {
        party_id,
        destination: effectiveDest,
        dispatch_type: effectiveType,
        employeeId: auth.employee.id,
        party_gstin: party_gstin || '',
        party_phone: party_phone || '',
        party_city: party_city || '',
        party_address: party_address || '',
      });
      if (resolvedPartyId && 'party_id' in existing) {
        updateFields.party_id = resolvedPartyId;
      }
    }

    // Pre-validate items, models, and cross-truck serial conflicts BEFORE mutating dispatch header
    const originPlant = normalizePlant(updateFields.from_location || existing.from_location || 'E41 G2');
    let normalizedItems = null;
    let hasSerialPayload = false;
    let serialEntries = [];

    if (items !== undefined) {
      if (!Array.isArray(items) || items.length === 0) {
        return NextResponse.json({ error: 'Dispatch must contain at least one item.' }, { status: 400 });
      }
      if (
        existing.status === 'confirmed' &&
        resolveDispatchType(existing) === 'local' &&
        resolveTransferStatus(existing) === 'received'
      ) {
        return NextResponse.json(
          { error: 'Cannot edit quantities on an inter-plant transfer that has already been received.' },
          { status: 400 }
        );
      }

      // Validate and merge duplicate (model_id, loaded_plant) rows cleanly
      const mergedMap = new Map();
      for (const it of items) {
        const qty = Number(it.quantity);
        if (!it.model_id) {
          return NextResponse.json({ error: 'Each item must have a valid model_id' }, { status: 400 });
        }
        if (!Number.isInteger(qty) || qty <= 0) {
          return NextResponse.json({ error: 'Item quantity must be a positive integer' }, { status: 400 });
        }
        const itemPlant = normalizePlant(it.loaded_plant || originPlant);
        const mergeKey = `${it.model_id}::${itemPlant}`;
        if (mergedMap.has(mergeKey)) {
          const prev = mergedMap.get(mergeKey);
          prev.quantity += qty;
          if (Array.isArray(it.scanned_serials)) {
            prev.scanned_serials = [...(prev.scanned_serials || []), ...it.scanned_serials];
          }
          if (Array.isArray(it.scanned_qrs)) {
            prev.scanned_qrs = [...(prev.scanned_qrs || []), ...it.scanned_qrs];
          }
        } else {
          mergedMap.set(mergeKey, {
            ...it,
            quantity: qty,
            loaded_plant: itemPlant,
          });
        }
      }
      normalizedItems = Array.from(mergedMap.values());

      const uniqueModelIds = Array.from(new Set(normalizedItems.map((it) => it.model_id)));
      let { data: modelRows, error: modelCheckErr } = await adminDb
        .from('cooler_models')
        .select('id, code, qr_data, manufacturing_plant, description, is_active')
        .in('id', uniqueModelIds);

      if (modelCheckErr && isMissingSchemaError(modelCheckErr)) {
        const fbModelRows = await adminDb
          .from('cooler_models')
          .select('id, code, qr_data, description, is_active')
          .in('id', uniqueModelIds);
        modelRows = fbModelRows.data;
        modelCheckErr = fbModelRows.error;
      }

      if (modelCheckErr) {
        return NextResponse.json({ error: `Failed to verify cooler models: ${modelCheckErr.message}` }, { status: 400 });
      }
      const modelById = new Map((modelRows || []).map((m) => [m.id, m]));
      const modelCodeById = new Map((modelRows || []).map((m) => [m.id, { code: m.code, qr_data: m.qr_data }]));
      const missingModelId = uniqueModelIds.find((mid) => !modelCodeById.has(mid));
      if (missingModelId) {
        return NextResponse.json({ error: `Invalid cooler model ID: ${missingModelId}` }, { status: 400 });
      }

      for (const it of normalizedItems) {
        const m = modelById.get(it.model_id);
        if (m.is_active === false) {
          return NextResponse.json({ error: `Model ${m.code} is inactive and cannot be dispatched.` }, { status: 400 });
        }
        if (isRawMaterialModel(m)) {
          return NextResponse.json({ error: `Raw material ${m.code} cannot be dispatched as a cooler.` }, { status: 400 });
        }
        const mPlant = resolveModelManufacturingPlant(m);
        const targetItemPlant = normalizePlant(it.loaded_plant || effectiveFromPlant);
        if (targetItemPlant === 'F37' && mPlant !== 'F37') {
          return NextResponse.json({ error: `Non-F37 model ${m.code} cannot be loaded at F37.` }, { status: 400 });
        }
        if (targetItemPlant !== 'F37' && mPlant === 'F37') {
          return NextResponse.json({ error: `F37 honeycomb model ${m.code} cannot be loaded at ${targetItemPlant}.` }, { status: 400 });
        }
      }

      hasSerialPayload = normalizedItems.some(
        (it) => Array.isArray(it.scanned_serials) || Array.isArray(it.scanned_qrs)
      );
      if (hasSerialPayload) {
        serialEntries = buildSerialEntriesFromItems(normalizedItems, modelCodeById, effectiveFromPlant);
        if (serialEntries.length > 0) {
          const conflict = await checkCrossTruckSerialConflicts(adminDb, serialEntries, id);
          if (conflict) {
            return NextResponse.json(
              {
                error: `Duplicate Box Serial #${conflict.serial_number}: Already loaded in ${conflict.vehicle_number} (${conflict.challan_number}).`,
                conflict,
              },
              { status: 409 }
            );
          }
        }
      }
    }

    const hasLogisticsUpdate =
      driver_name !== undefined ||
      driver_phone !== undefined ||
      transporter_name !== undefined ||
      lr_number !== undefined ||
      eway_bill_no !== undefined ||
      invoice_number !== undefined ||
      seal_number !== undefined ||
      party_gstin !== undefined ||
      party_phone !== undefined ||
      party_city !== undefined ||
      party_address !== undefined;

    if (
      remarks !== undefined ||
      dispatch_type !== undefined ||
      destination_plant !== undefined ||
      is_coloading !== undefined ||
      coloading_status !== undefined ||
      next_loading_plant !== undefined ||
      hasLogisticsUpdate
    ) {
      let compRemarks = formatDispatchRemarks(
        remarks !== undefined ? remarks : existing.remarks,
        effectiveType,
        {
          isCoLoading: effectiveIsCoLoading,
          status: effectiveCoLoadingStatus,
          nextLoadingPlant: effectiveNextLoadingPlant,
          secondPlant: updateFields.second_plant !== undefined ? updateFields.second_plant : existing.second_plant,
          thirdPlant: updateFields.third_plant !== undefined ? updateFields.third_plant : existing.third_plant,
        }
      );
      if (effectiveFromPlant) {
        compRemarks = `[Plant: ${effectiveFromPlant}] ${compRemarks}`.trim();
      }
      const destPlant = destination_plant !== undefined ? destination_plant : (existing.destination_plant || null);
      const effectiveTransferStatus =
        updateFields.transfer_status !== undefined
          ? updateFields.transfer_status
          : resolveTransferStatus(existing);
      if (destPlant && effectiveType === 'local') {
        const statusTag = effectiveTransferStatus ? `[TransferStatus: ${effectiveTransferStatus}] ` : '';
        compRemarks = `[DestPlant: ${destPlant}] ${statusTag}${compRemarks}`.trim();
      }
      const prevMeta = parseDispatchErpMeta(existing.remarks);
      const erpMetaTag = formatDispatchErpMeta({
        challan_number:
      existing.status === 'draft'
        ? existing.challan_number || prevMeta.challan_number || ''
        : existing.challan_number || prevMeta.challan_number || resolveDispatchChallanNumber(existing),
        driver_name: driver_name !== undefined ? driver_name : (existing.driver_name ?? prevMeta.driver_name),
        driver_phone: driver_phone !== undefined ? driver_phone : (existing.driver_phone ?? prevMeta.driver_phone),
        transporter_name: transporter_name !== undefined ? transporter_name : (existing.transporter_name ?? prevMeta.transporter_name),
        lr_number: lr_number !== undefined ? lr_number : (existing.lr_number ?? prevMeta.lr_number),
        eway_bill_no: eway_bill_no !== undefined ? eway_bill_no : (existing.eway_bill_no ?? prevMeta.eway_bill_no),
        invoice_number: invoice_number !== undefined ? invoice_number : (existing.invoice_number ?? prevMeta.invoice_number),
        seal_number: seal_number !== undefined ? seal_number : (existing.seal_number ?? prevMeta.seal_number),
        party_id: updateFields.party_id ?? existing.party_id ?? prevMeta.party_id,
        party_gstin: party_gstin !== undefined ? party_gstin : prevMeta.party_gstin,
        party_phone: party_phone !== undefined ? party_phone : prevMeta.party_phone,
        party_city: party_city !== undefined ? party_city : prevMeta.party_city,
        party_address: party_address !== undefined ? party_address : prevMeta.party_address,
      });
      if (erpMetaTag) {
        compRemarks = `${compRemarks} ${erpMetaTag}`.trim();
      }
      updateFields.remarks = compRemarks;
    }
    updateFields.updated_at = new Date().toISOString();

    // Update dispatch header using adminDb
    let { data: updatedDispatch, error: updateError } = await adminDb
      .from('dispatches')
      .update(updateFields)
      .eq('id', id)
      .select()
      .single();

    // Fallback if destination_plant, transfer_status, is_coloading, or ERP columns do not exist
    if (
      updateError &&
      (updateError.message?.includes('destination_plant') ||
        updateError.message?.includes('transfer_status') ||
        updateError.message?.includes('dispatch_type') ||
        updateError.message?.includes('is_coloading') ||
        updateError.message?.includes('coloading_status') ||
        updateError.message?.includes('next_loading_plant') ||
        updateError.message?.includes('second_plant') ||
        updateError.message?.includes('third_plant') ||
        updateError.message?.includes('driver_name') ||
        updateError.message?.includes('lr_number') ||
        updateError.code === 'PGRST204' ||
        updateError.code === '42703')
    ) {
      delete updateFields.destination_plant;
      delete updateFields.transfer_status;
      delete updateFields.is_coloading;
      delete updateFields.coloading_status;
      delete updateFields.next_loading_plant;
      delete updateFields.second_plant;
      delete updateFields.third_plant;
      delete updateFields.dispatch_type;
      delete updateFields.driver_name;
      delete updateFields.driver_phone;
      delete updateFields.transporter_name;
      delete updateFields.lr_number;
      delete updateFields.eway_bill_no;
      delete updateFields.invoice_number;
      delete updateFields.seal_number;
      delete updateFields.party_id;

      const retryResult = await adminDb
        .from('dispatches')
        .update(updateFields)
        .eq('id', id)
        .select()
        .single();
      updatedDispatch = retryResult.data;
      updateError = retryResult.error;
    }

    if (updateError) {
      return NextResponse.json({ error: updateError.message }, { status: 400 });
    }

    // If items were provided, replace line items, sync serials, and update stock ledger atomically
    if (Array.isArray(normalizedItems)) {
      let { data: previousItems, error: prevItemsErr } = await adminDb
        .from('dispatch_items')
        .select('dispatch_id, model_id, quantity, loaded_plant, loaded_by')
        .eq('dispatch_id', id);

      if (prevItemsErr && isMissingSchemaError(prevItemsErr)) {
        const fbPrevItems = await adminDb
          .from('dispatch_items')
          .select('dispatch_id, model_id, quantity')
          .eq('dispatch_id', id);
        previousItems = fbPrevItems.data;
      }

      const lineItems = normalizedItems.map((it) => ({
        dispatch_id: id,
        model_id: it.model_id,
        quantity: it.quantity,
        loaded_plant: it.loaded_plant,
        loaded_by: it.loaded_by || auth.employee.id,
      }));

      const { error: delError } = await adminDb
        .from('dispatch_items')
        .delete()
        .eq('dispatch_id', id);

      if (delError) {
        return NextResponse.json({ error: delError.message }, { status: 400 });
      }

      if (lineItems.length > 0) {
        let { error: insertItemsError } = await adminDb
          .from('dispatch_items')
          .insert(lineItems);

        if (insertItemsError && isMissingSchemaError(insertItemsError)) {
          const fallbackItems = lineItems.map(({ loaded_plant, loaded_by, ...rest }) => rest);
          const fbResult = await adminDb.from('dispatch_items').insert(fallbackItems);
          insertItemsError = fbResult.error;
        }

        if (insertItemsError) {
          await restoreDispatchItemsSnapshot(adminDb, previousItems);
          return NextResponse.json({ error: insertItemsError.message }, { status: 400 });
        }
      }

      const serialSync = await syncDispatchSerials(adminDb, id, hasSerialPayload ? serialEntries : []);
      if (serialSync?.error) {
        await adminDb.from('dispatch_items').delete().eq('dispatch_id', id);
        await restoreDispatchItemsSnapshot(adminDb, previousItems);
        return NextResponse.json(
          { error: `Failed to sync scanned serial numbers: ${serialSync.error}` },
          { status: 409 }
        );
      }

      if (existing.status === 'confirmed') {
        // Pair any legacy unpaired co-load transfer_in offloads with a matching transfer_out
        // before replacing customer dispatch deductions so company stock stays exact
        try {
          let { data: transferTxs, error: ttErr } = await adminDb
            .from('stock_transactions')
            .select('model_id, transaction_type, quantity, plant, notes')
            .eq('reference_id', id)
            .in('transaction_type', ['transfer_in', 'transfer_out', 'adjustment']);
          if (ttErr && isMissingSchemaError(ttErr)) {
            const fbTt = await adminDb
              .from('stock_transactions')
              .select('model_id, transaction_type, quantity, notes')
              .eq('reference_id', id)
              .in('transaction_type', ['transfer_in', 'transfer_out', 'adjustment']);
            transferTxs = fbTt.data;
          }

          const netOffloadByModel = {};
          for (const tRow of transferTxs || []) {
            const notesStr = String(tRow.notes || '');
            const isCredit = tRow.transaction_type === 'transfer_in' || (tRow.transaction_type === 'adjustment' && notesStr.includes('[Transfer-In]'));
            const isDebit = tRow.transaction_type === 'transfer_out' || (tRow.transaction_type === 'adjustment' && notesStr.includes('[Transfer-Out]'));
            if (isCredit || isDebit) {
              netOffloadByModel[tRow.model_id] = (netOffloadByModel[tRow.model_id] || 0) + Number(tRow.quantity || 0);
            }
          }

          for (const [mid, unpairedQty] of Object.entries(netOffloadByModel)) {
            if (unpairedQty > 0) {
              const outRow = {
                model_id: mid,
                transaction_type: 'transfer_out',
                quantity: -unpairedQty,
                reference_id: id,
                employee_id: auth.employee.id,
                plant: effectiveFromPlant,
                notes: `[Co-Load Offload Balance] Reconciled origin stock from ${effectiveFromPlant} (Vehicle: ${updateFields.vehicle_number || existing.vehicle_number})`,
              };
              const { error: outErr } = await adminDb.from('stock_transactions').insert(outRow);
              if (outErr) {
                const { plant, ...restOut } = outRow;
                await adminDb.from('stock_transactions').insert({
                  ...restOut,
                  transaction_type: 'adjustment',
                  notes: `[Transfer-Out] [Plant: ${plant}] ${restOut.notes}`,
                });
              }
            }
          }
        } catch (offloadSyncErr) {
          console.warn('Legacy offload check note:', offloadSyncErr?.message);
        }

        let { data: prevStockTxs, error: prevTxErr } = await adminDb
          .from('stock_transactions')
          .select('model_id, transaction_type, quantity, reference_id, employee_id, plant, notes')
          .eq('reference_id', id)
          .eq('transaction_type', 'dispatch');

        if (prevTxErr && (prevTxErr.message?.includes('plant') || prevTxErr.code === 'PGRST204' || prevTxErr.code === '42703')) {
          const fbPrevTxs = await adminDb
            .from('stock_transactions')
            .select('model_id, transaction_type, quantity, reference_id, employee_id, notes')
            .eq('reference_id', id)
            .eq('transaction_type', 'dispatch');
          prevStockTxs = fbPrevTxs.data;
        }

        await adminDb
          .from('stock_transactions')
          .delete()
          .eq('reference_id', id)
          .eq('transaction_type', 'dispatch');

        if (lineItems.length > 0) {
          const vNum = updateFields.vehicle_number || existing.vehicle_number || '';
          const stockTxs = lineItems.map((it) => ({
            model_id: it.model_id,
            transaction_type: 'dispatch',
            quantity: -Number(it.quantity),
            reference_id: id,
            employee_id: auth.employee.id,
            plant: it.loaded_plant,
            notes: `[Dispatch Updated] Loaded at ${it.loaded_plant} (Vehicle: ${vNum})`,
          }));

          let { error: stockInsertError } = await adminDb
            .from('stock_transactions')
            .insert(stockTxs);

          if (stockInsertError && (stockInsertError.message?.includes('plant') || stockInsertError.code === 'PGRST204' || stockInsertError.code === '42703')) {
            const fallbackTxs = stockTxs.map(({ plant, ...rest }) => ({
              ...rest,
              notes: `[Dispatch Updated] [Plant: ${plant}] (Vehicle: ${vNum})`,
            }));
            const fbStockRes = await adminDb.from('stock_transactions').insert(fallbackTxs);
            stockInsertError = fbStockRes.error;
          }

          if (stockInsertError) {
            await adminDb.from('dispatch_items').delete().eq('dispatch_id', id);
            await restoreDispatchItemsSnapshot(adminDb, previousItems);
            if (prevStockTxs && prevStockTxs.length > 0) {
              const { error: restoreStockErr } = await adminDb.from('stock_transactions').insert(prevStockTxs);
              if (restoreStockErr && isMissingSchemaError(restoreStockErr)) {
                await adminDb
                  .from('stock_transactions')
                  .insert(prevStockTxs.map(({ plant, ...rest }) => rest));
              }
            }
            const headerRestore = {
              vehicle_number: existing.vehicle_number,
              from_location: existing.from_location,
              destination: existing.destination,
              dispatch_date: existing.dispatch_date,
              remarks: existing.remarks || '',
              updated_at: existing.updated_at || new Date().toISOString(),
            };
            await adminDb.from('dispatches').update(headerRestore).eq('id', id);
            return NextResponse.json(
              { error: `Failed to update stock ledger for dispatch: ${stockInsertError.message}` },
              { status: 500 }
            );
          }
        }
      }
    }

    clearStockCache();
    invalidateCache('dispatch_', 'planning_', 'parties_');

    return NextResponse.json(
      {
        success: true,
        data: updatedDispatch,
      },
      { status: 200 }
    );
  } catch (err) {
    console.error('API /dispatch/[id] PUT error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}

// DELETE: Delete dispatch (admin can delete any dispatch and restore stock; dispatch staff can only delete drafts)
export async function DELETE(request, { params }) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['admin', 'dispatch', 'owner'], fresh: true });
    if (auth.error) return auth.error;
    const { supabase } = auth;
    const adminDb = createAdminSupabase() || supabase;
    const { id } = params;

    // Verify existing dispatch status
    let { data: existing, error: checkError } = await adminDb
      .from('dispatches')
      .select('status, vehicle_number, from_location, destination, destination_plant, dispatch_type, transfer_status, remarks')
      .eq('id', id)
      .single();

    if (checkError || !existing) {
      const userCheck = await supabase
        .from('dispatches')
        .select('status, vehicle_number, from_location, destination, remarks')
        .eq('id', id)
        .single();
      existing = userCheck.data;
      checkError = userCheck.error;
    }

    if (checkError || !existing) {
      return NextResponse.json({ error: 'Dispatch record not found' }, { status: 404 });
    }

    if (isVehicleInward(existing)) {
      return NextResponse.json(
        { error: 'Vehicle Inward entries must be deleted via /api/dispatch/inward.' },
        { status: 400 }
      );
    }

    const isAdmin = isOwnerUser(auth.employee) || auth.employee.role === 'admin';

    if (existing.status !== 'draft' && !isAdmin) {
      return NextResponse.json(
        { error: `Cannot delete dispatch with status "${existing.status}". Only Admins can delete non-draft dispatches.` },
        { status: 403 }
      );
    }

    if (!isOwnerUser(auth.employee) && auth.employee.plant && auth.employee.plant !== 'ALL' && normalizePlant(existing.from_location || 'E41 G2') !== normalizePlant(auth.employee.plant)) {
      return NextResponse.json(
        { error: `Unauthorized: You can only delete dispatches from your assigned plant (${normalizePlant(auth.employee.plant)}).` },
        { status: 403 }
      );
    }

    if (
      existing.status === 'confirmed' &&
      resolveDispatchType(existing) === 'local' &&
      resolveTransferStatus(existing) === 'received'
    ) {
      return NextResponse.json(
        { error: 'Cannot delete an inter-plant transfer that has already been received by the destination plant. Use Cancel Dispatch instead so both plants remain auditable.' },
        { status: 400 }
      );
    }

    // Snapshot prior state before deleting so any failure can roll back cleanly
    let { data: previousItems, error: delPrevItemsErr } = await adminDb
      .from('dispatch_items')
      .select('dispatch_id, model_id, quantity, loaded_plant, loaded_by')
      .eq('dispatch_id', id);
    if (delPrevItemsErr && isMissingSchemaError(delPrevItemsErr)) {
      const fbPrev = await adminDb
        .from('dispatch_items')
        .select('dispatch_id, model_id, quantity')
        .eq('dispatch_id', id);
      previousItems = fbPrev.data;
    }

    let { data: previousSerials, error: delPrevSerErr } = await adminDb
      .from('dispatch_serials')
      .select('model_id, model_code, qr_data, raw_qr, serial_number, unique_key, loaded_plant')
      .eq('dispatch_id', id);
    if (delPrevSerErr && isMissingSchemaError(delPrevSerErr)) {
      if (delPrevSerErr.code === 'PGRST205' || delPrevSerErr.code === '42P01') {
        previousSerials = [];
      } else {
        const fbSer = await adminDb
          .from('dispatch_serials')
          .select('model_id, model_code, serial_number, unique_key, loaded_plant')
          .eq('dispatch_id', id);
        previousSerials = fbSer.error && isMissingSchemaError(fbSer.error) ? [] : fbSer.data;
      }
    }

    let prevStockTxs = [];
    if (existing.status !== 'draft') {
      let { data: snapTxs, error: snapErr } = await adminDb
        .from('stock_transactions')
        .select('model_id, transaction_type, quantity, reference_id, employee_id, plant, notes')
        .eq('reference_id', id);
      if (snapErr && (snapErr.message?.includes('plant') || snapErr.code === 'PGRST204' || snapErr.code === '42703')) {
        const fbSnap = await adminDb
          .from('stock_transactions')
          .select('model_id, transaction_type, quantity, reference_id, employee_id, notes')
          .eq('reference_id', id);
        snapTxs = fbSnap.data;
      }
      prevStockTxs = snapTxs || [];

      const { error: stockDelErr } = await adminDb
        .from('stock_transactions')
        .delete()
        .eq('reference_id', id);

      if (stockDelErr) {
        return NextResponse.json(
          { error: `Failed to reverse stock ledger before deleting dispatch: ${stockDelErr.message}` },
          { status: 500 }
        );
      }
    }

    // Release any tracked box serials & delete line items first
    await syncDispatchSerials(adminDb, id, []);
    await adminDb.from('dispatch_items').delete().eq('dispatch_id', id);

    // Delete dispatch
    const { error: deleteError } = await adminDb
      .from('dispatches')
      .delete()
      .eq('id', id);

    if (deleteError) {
      if (previousItems?.length) await adminDb.from('dispatch_items').insert(previousItems);
      if (previousSerials?.length) await syncDispatchSerials(adminDb, id, previousSerials);
      if (prevStockTxs.length) await adminDb.from('stock_transactions').insert(prevStockTxs);
      return NextResponse.json({ error: deleteError.message }, { status: 400 });
    }

    clearStockCache();
    invalidateCache('dispatch_', 'planning_');

    return NextResponse.json(
      {
        success: true,
        message:
          existing.status === 'confirmed'
            ? `Dispatch ${existing.vehicle_number} deleted and deducted stock restored to inventory.`
            : `Dispatch ${existing.vehicle_number} deleted successfully.`,
      },
      { status: 200 }
    );
  } catch (err) {
    console.error('API /dispatch/[id] DELETE error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}
