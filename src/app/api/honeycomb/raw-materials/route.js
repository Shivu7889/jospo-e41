import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { createAdminSupabase } from '@/lib/supabase-server';
import { getTodayIST } from '@/lib/date';

const ALLOWED_ROLES = ['owner', 'admin', 'production', 'dispatch'];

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

  // 1. Add New Raw Material (Roll, Glue, Resin, or any custom material)
  if (action === 'create_material') {
    const name = String(body.name || '').trim();
    const category = String(body.category || 'General').trim();
    const unit = String(body.unit || 'kg').trim();
    const openingStock = Math.max(0, Number(body.current_stock) || 0);
    const minStock = Math.max(0, Number(body.min_stock) || 0);

    if (!name) {
      return NextResponse.json({ error: 'Raw material name is required' }, { status: 400 });
    }

    const { data: material, error: insErr } = await adminDb
      .from('f37_raw_materials')
      .insert({
        name,
        category,
        unit,
        current_stock: openingStock,
        min_stock: minStock,
      })
      .select()
      .single();

    if (insErr) return NextResponse.json({ error: insErr.message }, { status: 400 });

    if (openingStock > 0 && material) {
      await adminDb.from('f37_raw_material_logs').insert({
        material_id: material.id,
        log_date: getTodayIST(),
        txn_type: 'IN',
        quantity: openingStock,
        party_or_reason: 'Opening Stock',
        recorded_by: employee.id,
      });
    }

    return NextResponse.json({ material }, { status: 201 });
  }

  // 2. Log Raw Material IN (Purchase/Receipt) or OUT (Production Consumption)
  if (action === 'log_transaction') {
    const materialId = body.material_id;
    const txnType = body.txn_type === 'OUT' ? 'OUT' : 'IN';
    const quantity = Number(body.quantity);
    const logDate = body.log_date || getTodayIST();
    const partyOrReason = String(body.party_or_reason || '').trim() || null;

    if (!materialId) return NextResponse.json({ error: 'Select a raw material' }, { status: 400 });
    if (!quantity || quantity <= 0) {
      return NextResponse.json({ error: 'Enter a valid quantity (> 0)' }, { status: 400 });
    }

    const { data: mat, error: mErr } = await adminDb
      .from('f37_raw_materials')
      .select('id, name, current_stock')
      .eq('id', materialId)
      .single();

    if (mErr || !mat) {
      return NextResponse.json({ error: 'Raw material not found' }, { status: 404 });
    }

    const { data: log, error: lErr } = await adminDb
      .from('f37_raw_material_logs')
      .insert({
        material_id: materialId,
        log_date: logDate,
        txn_type: txnType,
        quantity,
        party_or_reason: partyOrReason,
        recorded_by: employee.id,
      })
      .select()
      .single();

    if (lErr) return NextResponse.json({ error: lErr.message }, { status: 400 });

    const delta = txnType === 'IN' ? quantity : -quantity;
    const nextStock = Math.max(0, Number(mat.current_stock || 0) + delta);

    const { error: uErr } = await adminDb
      .from('f37_raw_materials')
      .update({ current_stock: nextStock, updated_at: new Date().toISOString() })
      .eq('id', materialId);

    if (uErr) return NextResponse.json({ error: uErr.message }, { status: 500 });

    return NextResponse.json({ log, nextStock }, { status: 201 });
  }

  // 3. Delete Raw Material Log (reverses stock)
  if (action === 'delete_log') {
    const id = body.id;
    if (!id) return NextResponse.json({ error: 'Log ID required' }, { status: 400 });

    const { data: log, error: lErr } = await adminDb
      .from('f37_raw_material_logs')
      .select('*')
      .eq('id', id)
      .single();

    if (lErr || !log) return NextResponse.json({ error: 'Log not found' }, { status: 404 });

    const { data: mat } = await adminDb
      .from('f37_raw_materials')
      .select('id, current_stock')
      .eq('id', log.material_id)
      .single();

    if (mat) {
      const reverseDelta = log.txn_type === 'IN' ? -Number(log.quantity) : Number(log.quantity);
      const nextStock = Math.max(0, Number(mat.current_stock || 0) + reverseDelta);
      await adminDb
        .from('f37_raw_materials')
        .update({ current_stock: nextStock, updated_at: new Date().toISOString() })
        .eq('id', mat.id);
    }

    const { error: delErr } = await adminDb.from('f37_raw_material_logs').delete().eq('id', id);
    if (delErr) return NextResponse.json({ error: delErr.message }, { status: 400 });
    return NextResponse.json({ success: true });
  }

  return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
}
