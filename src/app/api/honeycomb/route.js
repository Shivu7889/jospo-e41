import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { createAdminSupabase } from '@/lib/supabase-server';
import { getTodayIST } from '@/lib/date';

const ALLOWED_ROLES = ['owner', 'admin', 'production', 'dispatch'];

function isMissingTableError(err) {
  if (!err) return false;
  const msg = String(err.message || '');
  return err.code === '42P01' || err.code === 'PGRST205' || msg.includes('does not exist') || msg.includes('schema cache');
}

export async function GET(request) {
  const { employee, error } = await authenticateRequest(request, ALLOWED_ROLES);
  if (error) return error;

  const adminDb = createAdminSupabase();

  const [modelsRes, prodRes, dispRes, matRes, matLogsRes, coolerModelsRes] = await Promise.all([
    adminDb
      .from('f37_honeycomb_models')
      .select('id, model_name, model_code, back_silli_spec, back_pads_per_silli, side_silli_spec, side_pads_per_silli, back_stock, side_stock, is_active, created_at')
      .eq('is_active', true)
      .order('model_name', { ascending: true }),
    adminDb
      .from('f37_production_logs')
      .select('id, model_id, production_date, pad_type, silli_qty, pads_per_silli, pads_produced, notes, created_at, f37_honeycomb_models(model_name, model_code)')
      .order('production_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(120),
    adminDb
      .from('f37_dispatches')
      .select('id, dispatch_date, destination_plant, vehicle_number, challan_number, remarks, created_at, f37_dispatch_items(id, model_id, back_qty, side_qty, f37_honeycomb_models(model_name, model_code))')
      .order('dispatch_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(100),
    adminDb
      .from('f37_raw_materials')
      .select('id, name, category, unit, current_stock, min_stock, is_active, updated_at')
      .eq('is_active', true)
      .order('name', { ascending: true }),
    adminDb
      .from('f37_raw_material_logs')
      .select('id, material_id, log_date, txn_type, quantity, party_or_reason, created_at, f37_raw_materials(name, unit, category)')
      .order('log_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(120),
    adminDb
      .from('cooler_models')
      .select('id, name, code')
      .eq('is_active', true)
      .order('name', { ascending: true }),
  ]);

  if (
    isMissingTableError(modelsRes.error) ||
    isMissingTableError(prodRes.error) ||
    isMissingTableError(dispRes.error) ||
    isMissingTableError(matRes.error)
  ) {
    return NextResponse.json({
      needsSetup: true,
      models: [],
      productionLogs: [],
      dispatches: [],
      rawMaterials: [],
      rawMaterialLogs: [],
      coolerModels: coolerModelsRes.data || [],
    });
  }

  const firstErr = modelsRes.error || prodRes.error || dispRes.error || matRes.error || matLogsRes.error;
  if (firstErr) {
    return NextResponse.json({ error: firstErr.message || 'Failed to load F37 Honeycomb data' }, { status: 500 });
  }

  return NextResponse.json({
    needsSetup: false,
    userRole: employee.role,
    models: modelsRes.data || [],
    productionLogs: prodRes.data || [],
    dispatches: dispRes.data || [],
    rawMaterials: matRes.data || [],
    rawMaterialLogs: matLogsRes.data || [],
    coolerModels: coolerModelsRes.data || [],
  });
}

export async function POST(request) {
  const { employee, error } = await authenticateRequest(request, ALLOWED_ROLES);
  if (error) return error;

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const adminDb = createAdminSupabase();
  const action = body?.action;

  // 1. Create / Update / Delete Honeycomb Model Silli Spec
  if (action === 'create_model') {
    const modelName = String(body.model_name || '').trim();
    const modelCode = String(body.model_code || modelName)
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9-]+/g, '-')
      .replace(/^-|-$/g, '');
    const backPadsPerSilli = Math.max(0.01, Number(body.back_pads_per_silli) || 1);
    const sidePadsPerSilli = Math.max(0.01, Number(body.side_pads_per_silli) || 1);

    if (!modelName || !modelCode) {
      return NextResponse.json({ error: 'Model name and code are required' }, { status: 400 });
    }

    const { data, error: insErr } = await adminDb
      .from('f37_honeycomb_models')
      .insert({
        model_name: modelName,
        model_code: modelCode,
        back_silli_spec: String(body.back_silli_spec || '').trim() || null,
        back_pads_per_silli: backPadsPerSilli,
        side_silli_spec: String(body.side_silli_spec || '').trim() || null,
        side_pads_per_silli: sidePadsPerSilli,
      })
      .select()
      .single();

    if (insErr) {
      return NextResponse.json({ error: insErr.message }, { status: 400 });
    }
    return NextResponse.json({ model: data }, { status: 201 });
  }

  if (action === 'update_model') {
    const id = body.id;
    if (!id) return NextResponse.json({ error: 'Model ID is required' }, { status: 400 });

    const updates = {
      model_name: String(body.model_name || '').trim(),
      back_silli_spec: String(body.back_silli_spec || '').trim() || null,
      back_pads_per_silli: Math.max(0.01, Number(body.back_pads_per_silli) || 1),
      side_silli_spec: String(body.side_silli_spec || '').trim() || null,
      side_pads_per_silli: Math.max(0.01, Number(body.side_pads_per_silli) || 1),
      updated_at: new Date().toISOString(),
    };
    if (!updates.model_name) {
      return NextResponse.json({ error: 'Model name is required' }, { status: 400 });
    }

    const { data, error: updErr } = await adminDb
      .from('f37_honeycomb_models')
      .update(updates)
      .eq('id', id)
      .select()
      .single();

    if (updErr) return NextResponse.json({ error: updErr.message }, { status: 400 });
    return NextResponse.json({ model: data });
  }

  if (action === 'delete_model') {
    const id = body.id;
    if (!id) return NextResponse.json({ error: 'Model ID is required' }, { status: 400 });
    const { error: delErr } = await adminDb
      .from('f37_honeycomb_models')
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq('id', id);
    if (delErr) return NextResponse.json({ error: delErr.message }, { status: 400 });
    return NextResponse.json({ success: true });
  }

  // 2. Add Silli-based Production (supports Back Silli, Side Silli, or both)
  if (action === 'add_production') {
    const modelId = body.model_id;
    const productionDate = body.production_date || getTodayIST();
    const backSilliQty = Math.max(0, Number(body.back_silli_qty) || 0);
    const sideSilliQty = Math.max(0, Number(body.side_silli_qty) || 0);
    const notes = String(body.notes || '').trim() || null;

    if (!modelId) return NextResponse.json({ error: 'Select a model' }, { status: 400 });
    if (backSilliQty <= 0 && sideSilliQty <= 0) {
      return NextResponse.json({ error: 'Enter Back Silli or Side Silli quantity (> 0)' }, { status: 400 });
    }

    const { data: model, error: mErr } = await adminDb
      .from('f37_honeycomb_models')
      .select('*')
      .eq('id', modelId)
      .single();

    if (mErr || !model) {
      return NextResponse.json({ error: 'Honeycomb model not found' }, { status: 404 });
    }

    const logsToInsert = [];
    let backPadsAdd = 0;
    let sidePadsAdd = 0;

    if (backSilliQty > 0) {
      const rate = Number(model.back_pads_per_silli) || 1;
      backPadsAdd = body.back_pads_override !== undefined && body.back_pads_override !== ''
        ? Math.max(0, Math.round(Number(body.back_pads_override)))
        : Math.round(backSilliQty * rate);
      logsToInsert.push({
        model_id: modelId,
        production_date: productionDate,
        pad_type: 'BACK',
        silli_qty: backSilliQty,
        pads_per_silli: rate,
        pads_produced: backPadsAdd,
        notes,
        recorded_by: employee.id,
      });
    }

    if (sideSilliQty > 0) {
      const rate = Number(model.side_pads_per_silli) || 1;
      sidePadsAdd = body.side_pads_override !== undefined && body.side_pads_override !== ''
        ? Math.max(0, Math.round(Number(body.side_pads_override)))
        : Math.round(sideSilliQty * rate);
      logsToInsert.push({
        model_id: modelId,
        production_date: productionDate,
        pad_type: 'SIDE',
        silli_qty: sideSilliQty,
        pads_per_silli: rate,
        pads_produced: sidePadsAdd,
        notes,
        recorded_by: employee.id,
      });
    }

    const { error: logErr } = await adminDb.from('f37_production_logs').insert(logsToInsert);
    if (logErr) return NextResponse.json({ error: logErr.message }, { status: 400 });

    const { error: stockErr } = await adminDb
      .from('f37_honeycomb_models')
      .update({
        back_stock: Number(model.back_stock || 0) + backPadsAdd,
        side_stock: Number(model.side_stock || 0) + sidePadsAdd,
        updated_at: new Date().toISOString(),
      })
      .eq('id', modelId);

    if (stockErr) return NextResponse.json({ error: stockErr.message }, { status: 500 });

    return NextResponse.json({
      success: true,
      backPadsAdded: backPadsAdd,
      sidePadsAdded: sidePadsAdd,
    }, { status: 201 });
  }

  // 3. Delete Production Log (reverses pad stock)
  if (action === 'delete_production') {
    const id = body.id;
    if (!id) return NextResponse.json({ error: 'Log ID required' }, { status: 400 });

    const { data: log, error: lErr } = await adminDb
      .from('f37_production_logs')
      .select('*')
      .eq('id', id)
      .single();

    if (lErr || !log) return NextResponse.json({ error: 'Production log not found' }, { status: 404 });

    const { data: model } = await adminDb
      .from('f37_honeycomb_models')
      .select('id, back_stock, side_stock')
      .eq('id', log.model_id)
      .single();

    if (model) {
      const nextBack = log.pad_type === 'BACK'
        ? Math.max(0, Number(model.back_stock || 0) - Number(log.pads_produced || 0))
        : Number(model.back_stock || 0);
      const nextSide = log.pad_type === 'SIDE'
        ? Math.max(0, Number(model.side_stock || 0) - Number(log.pads_produced || 0))
        : Number(model.side_stock || 0);

      await adminDb
        .from('f37_honeycomb_models')
        .update({ back_stock: nextBack, side_stock: nextSide, updated_at: new Date().toISOString() })
        .eq('id', model.id);
    }

    const { error: delErr } = await adminDb.from('f37_production_logs').delete().eq('id', id);
    if (delErr) return NextResponse.json({ error: delErr.message }, { status: 400 });
    return NextResponse.json({ success: true });
  }

  // 4. Create Honeycomb Dispatch (by Back Pad Qty & Side Pad Qty)
  if (action === 'create_dispatch') {
    const dispatchDate = body.dispatch_date || getTodayIST();
    const destinationPlant = String(body.destination_plant || '').trim();
    const vehicleNumber = String(body.vehicle_number || '').trim().toUpperCase() || null;
    const challanNumber = String(body.challan_number || '').trim() || null;
    const remarks = String(body.remarks || '').trim() || null;
    const items = Array.isArray(body.items) ? body.items : [];

    if (!destinationPlant) {
      return NextResponse.json({ error: 'Destination plant / party is required' }, { status: 400 });
    }

    const validItems = items
      .map((it) => ({
        model_id: it.model_id,
        back_qty: Math.max(0, Math.round(Number(it.back_qty) || 0)),
        side_qty: Math.max(0, Math.round(Number(it.side_qty) || 0)),
      }))
      .filter((it) => it.model_id && (it.back_qty > 0 || it.side_qty > 0));

    if (validItems.length === 0) {
      return NextResponse.json({ error: 'Add at least one model with Back or Side pad quantity' }, { status: 400 });
    }

    // Fetch current stocks for involved models
    const modelIds = [...new Set(validItems.map((i) => i.model_id))];
    const { data: modelRows, error: mErr } = await adminDb
      .from('f37_honeycomb_models')
      .select('id, model_name, back_stock, side_stock')
      .in('id', modelIds);

    if (mErr) return NextResponse.json({ error: mErr.message }, { status: 500 });
    const stockMap = new Map((modelRows || []).map((m) => [m.id, { ...m }]));

    const { data: dispatch, error: dErr } = await adminDb
      .from('f37_dispatches')
      .insert({
        dispatch_date: dispatchDate,
        destination_plant: destinationPlant,
        vehicle_number: vehicleNumber,
        challan_number: challanNumber,
        remarks,
        dispatched_by: employee.id,
      })
      .select()
      .single();

    if (dErr || !dispatch) {
      return NextResponse.json({ error: dErr?.message || 'Failed to create dispatch' }, { status: 400 });
    }

    const itemRows = validItems.map((it) => ({
      dispatch_id: dispatch.id,
      model_id: it.model_id,
      back_qty: it.back_qty,
      side_qty: it.side_qty,
    }));

    const { error: iErr } = await adminDb.from('f37_dispatch_items').insert(itemRows);
    if (iErr) {
      await adminDb.from('f37_dispatches').delete().eq('id', dispatch.id);
      return NextResponse.json({ error: iErr.message }, { status: 400 });
    }

    // Deduct Back & Side Pad stock per model
    for (const it of validItems) {
      const m = stockMap.get(it.model_id);
      if (m) {
        m.back_stock = Number(m.back_stock || 0) - it.back_qty;
        m.side_stock = Number(m.side_stock || 0) - it.side_qty;
      }
    }

    await Promise.all(
      Array.from(stockMap.values()).map((m) =>
        adminDb
          .from('f37_honeycomb_models')
          .update({
            back_stock: m.back_stock,
            side_stock: m.side_stock,
            updated_at: new Date().toISOString(),
          })
          .eq('id', m.id)
      )
    );

    return NextResponse.json({ dispatch }, { status: 201 });
  }

  // 5. Delete Dispatch (restores Back & Side Pad stock)
  if (action === 'delete_dispatch') {
    const id = body.id;
    if (!id) return NextResponse.json({ error: 'Dispatch ID required' }, { status: 400 });

    const { data: items } = await adminDb
      .from('f37_dispatch_items')
      .select('model_id, back_qty, side_qty')
      .eq('dispatch_id', id);

    if (items && items.length > 0) {
      const modelIds = [...new Set(items.map((i) => i.model_id))];
      const { data: models } = await adminDb
        .from('f37_honeycomb_models')
        .select('id, back_stock, side_stock')
        .in('id', modelIds);

      const stockMap = new Map((models || []).map((m) => [m.id, { ...m }]));
      for (const it of items) {
        const m = stockMap.get(it.model_id);
        if (m) {
          m.back_stock = Number(m.back_stock || 0) + Number(it.back_qty || 0);
          m.side_stock = Number(m.side_stock || 0) + Number(it.side_qty || 0);
        }
      }
      await Promise.all(
        Array.from(stockMap.values()).map((m) =>
          adminDb
            .from('f37_honeycomb_models')
            .update({ back_stock: m.back_stock, side_stock: m.side_stock, updated_at: new Date().toISOString() })
            .eq('id', m.id)
        )
      );
    }

    const { error: delErr } = await adminDb.from('f37_dispatches').delete().eq('id', id);
    if (delErr) return NextResponse.json({ error: delErr.message }, { status: 400 });
    return NextResponse.json({ success: true });
  }

  return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
}
