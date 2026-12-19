import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { createAdminSupabase } from '@/lib/supabase-server';
import {
  isVehicleInward,
  resolveInwardPlant,
  resolveInwardSource,
  resolveInwardSerialsList,
  resolveDispatchLogistics,
  cleanDispatchRemarks,
} from '@/lib/dispatch';
import {
  validateAndPrepareInwardPayload,
  releaseIncomingDispatchSerials,
  insertInwardStockTransactions,
} from '@/lib/inward-server';
import { normalizePlant, isOwnerUser } from '@/lib/plants';
import { clearStockCache } from '@/app/api/stock/route';
import { invalidateCache, isMissingSchemaError } from '@/lib/serverCache';

export const dynamic = 'force-dynamic';

export async function GET(request, { params }) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'dispatch'] });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;
    const { id } = params;

    let { data, error } = await adminDb
      .from('dispatches')
      .select(`
        *,
        dispatch_items(
          id,
          quantity,
          model_id,
          loaded_plant,
          cooler_models(id, name, code, qr_data)
        ),
        employees!dispatches_employee_id_fkey(id, name, email, role)
      `)
      .eq('id', id)
      .single();

    if (error && (error.code === 'PGRST204' || error.code === '42703' || error.message?.includes('loaded_plant'))) {
      const fb = await adminDb
        .from('dispatches')
        .select(`
          *,
          dispatch_items(id, quantity, model_id, cooler_models(id, name, code, qr_data)),
          employees!dispatches_employee_id_fkey(id, name, email, role)
        `)
        .eq('id', id)
        .single();
      data = fb.data;
      error = fb.error;
    }

    if (error || !data || !isVehicleInward(data)) {
      return NextResponse.json({ error: 'Vehicle Inward record not found' }, { status: 404 });
    }

    const receivingPlant = resolveInwardPlant(data);
    const empPlant = employee.plant && employee.plant !== 'ALL' ? normalizePlant(employee.plant) : '';
    if (!isOwnerUser(employee) && empPlant && empPlant !== receivingPlant) {
      return NextResponse.json(
        { error: `Unauthorized: You can only view inward receipts for ${empPlant} plant.` },
        { status: 403 }
      );
    }

    const src = resolveInwardSource(data);
    return NextResponse.json({
      success: true,
      data: {
        ...data,
        receiving_plant: receivingPlant,
        source_type: src.sourceType,
        source_name: src.sourceName,
        source_plant: src.sourcePlant,
        clean_notes: cleanDispatchRemarks(data.remarks || ''),
        inward_serials: resolveInwardSerialsList(data),
        logistics: resolveDispatchLogistics(data),
      },
    });
  } catch (err) {
    console.error('API /dispatch/inward/[id] GET error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}

export async function PUT(request, { params }) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'dispatch'], fresh: true });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;
    const { id } = params;

    const { data: existing, error: fetchErr } = await adminDb
      .from('dispatches')
      .select('*')
      .eq('id', id)
      .single();

    if (fetchErr || !existing || !isVehicleInward(existing)) {
      return NextResponse.json({ error: 'Vehicle Inward record not found' }, { status: 404 });
    }

    const existingPlant = resolveInwardPlant(existing);
    const body = await request.json().catch(() => ({}));
    body._existingRemarks = existing.remarks || '';

    const prep = await validateAndPrepareInwardPayload(adminDb, employee, body, existingPlant);
    if (prep.error) {
      return NextResponse.json({ error: prep.error }, { status: prep.status || 400 });
    }

    // Snapshot previous dispatch_items and stock_transactions before mutation for atomic rollback
    let { data: prevItems, error: prevItemsErr } = await adminDb
      .from('dispatch_items')
      .select('dispatch_id, model_id, quantity, loaded_plant, loaded_by')
      .eq('dispatch_id', id);

    if (prevItemsErr && isMissingSchemaError(prevItemsErr)) {
      const fbPrevItems = await adminDb
        .from('dispatch_items')
        .select('dispatch_id, model_id, quantity')
        .eq('dispatch_id', id);
      prevItems = fbPrevItems.data;
    }

    const restorePriorInwardSnapshot = async (restoreStock = false) => {
      if (prevItems?.length) {
        const { error: rItemErr } = await adminDb.from('dispatch_items').insert(prevItems);
        if (rItemErr && isMissingSchemaError(rItemErr)) {
          await adminDb
            .from('dispatch_items')
            .insert(prevItems.map(({ loaded_plant, loaded_by, ...rest }) => rest));
        }
      }
      if (restoreStock && prevStockTxs?.length) {
        const { error: rTxErr } = await adminDb.from('stock_transactions').insert(prevStockTxs);
        if (rTxErr && isMissingSchemaError(rTxErr)) {
          await adminDb
            .from('stock_transactions')
            .insert(prevStockTxs.map(({ plant, ...rest }) => rest));
        }
      }
      const headerSnapshot = {
        vehicle_number: existing.vehicle_number,
        from_location: existing.from_location,
        destination: existing.destination,
        dispatch_date: existing.dispatch_date,
        remarks: existing.remarks || '',
        updated_at: existing.updated_at || new Date().toISOString(),
        ...('destination_plant' in existing ? { destination_plant: existing.destination_plant ?? null } : {}),
        ...('dispatch_type' in existing ? { dispatch_type: existing.dispatch_type ?? null } : {}),
      };
      await adminDb.from('dispatches').update(headerSnapshot).eq('id', id);
    };

    let { data: prevStockTxs, error: prevTxErr } = await adminDb
      .from('stock_transactions')
      .select('model_id, transaction_type, quantity, reference_id, employee_id, plant, notes')
      .eq('reference_id', id);

    if (prevTxErr && (prevTxErr.code === 'PGRST204' || prevTxErr.code === '42703' || prevTxErr.message?.includes('plant'))) {
      const fbTxs = await adminDb
        .from('stock_transactions')
        .select('model_id, transaction_type, quantity, reference_id, employee_id, notes')
        .eq('reference_id', id);
      prevStockTxs = fbTxs.data;
    }

    const nowIso = new Date().toISOString();
    const updatePayload = {
      vehicle_number: prep.vehicleNumber,
      from_location: prep.sourceLabel,
      destination: prep.receivingPlant,
      destination_plant: prep.receivingPlant,
      dispatch_date: prep.dispatchDate,
      remarks: prep.compiledRemarks,
      dispatch_type: prep.sourceType === 'plant' ? 'local' : 'party',
      driver_name: prep.driver_name,
      driver_phone: prep.driver_phone,
      transporter_name: prep.transporter_name,
      lr_number: prep.lr_number,
      invoice_number: prep.invoice_number,
      seal_number: prep.seal_number,
      updated_at: nowIso,
    };

    let { data: updated, error: updErr } = await adminDb
      .from('dispatches')
      .update(updatePayload)
      .eq('id', id)
      .select()
      .single();

    if (updErr && (updErr.code === 'PGRST204' || updErr.code === '42703' || updErr.message?.includes('destination_plant'))) {
      const {
        destination_plant,
        dispatch_type,
        driver_name,
        driver_phone,
        transporter_name,
        lr_number,
        invoice_number,
        seal_number,
        ...baseUpdate
      } = updatePayload;
      const fbUpd = await adminDb.from('dispatches').update(baseUpdate).eq('id', id).select().single();
      updated = fbUpd.data;
      updErr = fbUpd.error;
    }

    if (updErr) {
      return NextResponse.json({ error: updErr.message }, { status: 400 });
    }

    // Replace dispatch_items cleanly
    await adminDb.from('dispatch_items').delete().eq('dispatch_id', id);
    const lineItems = prep.normalizedItems.map((it) => ({
      dispatch_id: id,
      model_id: it.model_id,
      quantity: Math.abs(Number(it.quantity)),
      loaded_plant: prep.receivingPlant,
      loaded_by: employee.id,
    }));

    let { error: insItemErr } = await adminDb.from('dispatch_items').insert(lineItems);
    if (insItemErr && (insItemErr.code === 'PGRST204' || insItemErr.code === '42703' || insItemErr.message?.includes('loaded_plant'))) {
      const fbItems = lineItems.map(({ loaded_plant, loaded_by, ...rest }) => rest);
      const fbIns = await adminDb.from('dispatch_items').insert(fbItems);
      insItemErr = fbIns.error;
    }

    if (insItemErr) {
      await restorePriorInwardSnapshot(false);
      return NextResponse.json({ error: insItemErr.message }, { status: 400 });
    }

    // Replace stock_transactions atomically
    await adminDb.from('stock_transactions').delete().eq('reference_id', id);
    const { error: stockErr } = await insertInwardStockTransactions(adminDb, {
      inwardId: id,
      receivingPlant: prep.receivingPlant,
      vehicleNumber: prep.vehicleNumber,
      sourceLabel: prep.sourceLabel,
      items: lineItems,
      employeeId: employee.id,
    });

    if (stockErr) {
      await adminDb.from('dispatch_items').delete().eq('dispatch_id', id);
      await restorePriorInwardSnapshot(true);
      return NextResponse.json(
        { error: `Failed to sync inward stock ledger: ${stockErr.message}` },
        { status: 500 }
      );
    }

    await releaseIncomingDispatchSerials(adminDb, prep.inwardSerials);

    const totalQty = lineItems.reduce((sum, it) => sum + it.quantity, 0);
    clearStockCache();
    invalidateCache('inward_', 'dispatch_', 'dashboard_', 'planning_');

    return NextResponse.json({
      success: true,
      message: `Vehicle ${prep.vehicleNumber} inward updated (${totalQty} pcs in ${prep.receivingPlant} stock).`,
      data: { ...updated, receiving_plant: prep.receivingPlant, items: lineItems },
    });
  } catch (err) {
    console.error('API /dispatch/inward/[id] PUT error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}

export async function DELETE(request, { params }) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'dispatch'], fresh: true });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;
    const { id } = params;

    const { data: existing, error: fetchErr } = await adminDb
      .from('dispatches')
      .select('id, vehicle_number, destination, destination_plant, remarks')
      .eq('id', id)
      .single();

    if (fetchErr || !existing || !isVehicleInward(existing)) {
      return NextResponse.json({ error: 'Vehicle Inward record not found' }, { status: 404 });
    }

    const receivingPlant = resolveInwardPlant(existing);
    const canManageAllPlants =
      isOwnerUser(employee) || (employee.role === 'admin' && (!employee.plant || employee.plant === 'ALL'));
    if (!canManageAllPlants && employee.plant && normalizePlant(employee.plant) !== receivingPlant) {
      return NextResponse.json(
        { error: `Unauthorized: You can only delete inward entries for ${normalizePlant(employee.plant)} plant.` },
        { status: 403 }
      );
    }

    const { error: stockDelErr } = await adminDb
      .from('stock_transactions')
      .delete()
      .eq('reference_id', id);

    if (stockDelErr) {
      return NextResponse.json(
        { error: `Failed to reverse inward stock ledger: ${stockDelErr.message}` },
        { status: 500 }
      );
    }

    await adminDb.from('dispatch_items').delete().eq('dispatch_id', id);
    const { error: delErr } = await adminDb.from('dispatches').delete().eq('id', id);
    if (delErr) {
      return NextResponse.json({ error: delErr.message }, { status: 400 });
    }

    clearStockCache();
    invalidateCache('inward_', 'dispatch_', 'dashboard_', 'planning_');

    return NextResponse.json({
      success: true,
      message: `Vehicle Inward ${existing.vehicle_number} deleted and stock reversed from ${receivingPlant}.`,
    });
  } catch (err) {
    console.error('API /dispatch/inward/[id] DELETE error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}
