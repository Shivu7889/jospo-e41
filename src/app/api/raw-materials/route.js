import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { createAdminSupabase } from '@/lib/supabase-server';
import { getTodayIST } from '@/lib/date';
import { getCached, setCached, invalidateCache } from '@/lib/serverCache';
import {
  isRawMaterialModel,
  extractRawMaterialUnit,
  extractRawMaterialMinStock,
  isOwnerUser,
  normalizePlant,
} from '@/lib/plants';

export const dynamic = 'force-dynamic';
const RAW_MATERIALS_CACHE_KEY = 'raw_materials_list';
const RAW_MATERIALS_CACHE_TTL = 20 * 1000;

function buildRawMaterialDescription(unit = 'kg', minStock = 0, notes = '') {
  const cleanUnit = String(unit || 'kg').replace(/[\[\]]/g, '').trim() || 'kg';
  const cleanMin = Math.max(0, parseInt(minStock, 10) || 0);
  const cleanNotes = String(notes || '')
    .replace(/\[(?:MfgPlant|Plant|RawMaterial|Unit|MinStock):[^\]]*\]/gi, '')
    .replace(/\[RawMaterial\]/gi, '')
    .trim();
  const tags = `[MfgPlant: F37_RM] [RawMaterial] [Unit: ${cleanUnit}] [MinStock: ${cleanMin}]`;
  return cleanNotes ? `${tags} ${cleanNotes}` : tags;
}

function cleanRawMaterialNotes(desc = '') {
  return String(desc || '')
    .replace(/\[(?:MfgPlant|Plant|RawMaterial|Unit|MinStock):[^\]]*\]/gi, '')
    .replace(/\[RawMaterial\]/gi, '')
    .trim();
}

function cleanTransactionNote(note = '') {
  return String(note || '')
    .replace(/\[F37_RM\]/gi, '')
    .replace(/\[RM_IN\]/gi, '')
    .replace(/\[RM_USE\]/gi, '')
    .replace(/\[Plant:[^\]]*\]/gi, '')
    .trim();
}

export async function GET(request) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'production', 'dispatch'] });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const isOwnerOrAdmin = isOwnerUser(employee) || employee?.role === 'admin';
    if (!isOwnerOrAdmin && employee?.plant && normalizePlant(employee.plant) !== 'F37') {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: F37 Raw Material access is restricted to F37 plant staff.' },
        { status: 403 }
      );
    }
    const { searchParams } = new URL(request.url);

    const forceRefresh = searchParams.get('refresh') === 'true';

    if (!forceRefresh) {
      const cached = getCached(RAW_MATERIALS_CACHE_KEY);
      if (cached) {
        return NextResponse.json(cached, { headers: { 'X-Cache': 'HIT' } });
      }
    }

    const adminDb = createAdminSupabase();
    const db = adminDb || supabase;

    // 1. Fetch active cooler_models and filter to F37 Raw Materials
    const { data: rawModels, error: modelErr } = await db
      .from('cooler_models')
      .select('id, name, code, description, is_active, created_at, updated_at, manufacturing_plant')
      .eq('is_active', true)
      .order('name', { ascending: true });

    let modelList = rawModels;
    if (modelErr && (modelErr.code === 'PGRST204' || modelErr.message?.includes('manufacturing_plant'))) {
      const fb = await db
        .from('cooler_models')
        .select('id, name, code, description, is_active, created_at, updated_at')
        .eq('is_active', true)
        .order('name', { ascending: true });
      if (fb.error) throw fb.error;
      modelList = fb.data;
    } else if (modelErr) {
      throw modelErr;
    }

    const rawMaterials = (modelList || []).filter((m) => isRawMaterialModel(m));
    const rmIds = rawMaterials.map((m) => m.id);

    if (rmIds.length === 0) {
      return NextResponse.json({
        success: true,
        materials: [],
        logs: [],
        summary: {
          total_materials: 0,
          low_stock_count: 0,
          today_in: 0,
          today_used: 0,
        },
      });
    }

    // 2. Fetch ALL stock_transactions for these raw materials without 1,000-row truncation
    let txRows = [];
    let offset = 0;
    while (true) {
      const { data: chunk, error: txErr } = await db
        .from('stock_transactions')
        .select('id, model_id, transaction_type, quantity, notes, created_at, employee_id, employees(name)')
        .in('model_id', rmIds)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(offset, offset + 999);
      if (txErr) throw txErr;
      if (!chunk || chunk.length === 0) break;
      txRows = txRows.concat(chunk);
      if (chunk.length < 1000) break;
      offset += 1000;
    }

    const todayStr = getTodayIST();
    const statsById = {};
    rmIds.forEach((id) => {
      statsById[id] = {
        current_stock: 0,
        total_in: 0,
        total_used: 0,
        today_in: 0,
        today_used: 0,
      };
    });

    const materialMap = {};
    rawMaterials.forEach((m) => {
      materialMap[m.id] = m;
    });

    let totalTodayIn = 0;
    let totalTodayUsed = 0;
    const logs = [];

    (txRows || []).forEach((tx) => {
      const qty = Number(tx.quantity) || 0;
      const st = statsById[tx.model_id];
      if (!st) return;

      st.current_stock += qty;
      const isToday = tx.created_at
        ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(tx.created_at)) === todayStr
        : false;

      if (qty >= 0) {
        st.total_in += qty;
        if (isToday) {
          st.today_in += qty;
          totalTodayIn += qty;
        }
      } else {
        const usedAbs = Math.abs(qty);
        st.total_used += usedAbs;
        if (isToday) {
          st.today_used += usedAbs;
          totalTodayUsed += usedAbs;
        }
      }

      const mat = materialMap[tx.model_id];
      logs.push({
        id: tx.id,
        material_id: tx.model_id,
        material_name: mat?.name || 'Material',
        material_code: mat?.code || '',
        unit: extractRawMaterialUnit(mat),
        type: qty < 0 ? 'used' : 'in',
        quantity: Math.abs(qty),
        raw_quantity: qty,
        notes: cleanTransactionNote(tx.notes),
        employee_name: tx.employees?.name || 'Staff',
        created_at: tx.created_at,
      });
    });

    const enrichedMaterials = rawMaterials.map((m) => {
      const st = statsById[m.id] || {
        current_stock: 0,
        total_in: 0,
        total_used: 0,
        today_in: 0,
        today_used: 0,
      };
      const minStock = extractRawMaterialMinStock(m);
      return {
        id: m.id,
        name: m.name,
        code: m.code,
        unit: extractRawMaterialUnit(m),
        min_stock: minStock,
        notes: cleanRawMaterialNotes(m.description),
        current_stock: st.current_stock,
        total_in: st.total_in,
        total_used: st.total_used,
        today_in: st.today_in,
        today_used: st.today_used,
        is_low_stock: st.current_stock <= minStock,
        created_at: m.created_at,
      };
    });

    const lowStockCount = enrichedMaterials.filter((m) => m.is_low_stock).length;

    const payload = {
      success: true,
      materials: enrichedMaterials,
      logs: logs.slice(0, 100),
      summary: {
        total_materials: enrichedMaterials.length,
        low_stock_count: lowStockCount,
        today_in: totalTodayIn,
        today_used: totalTodayUsed,
      },
    };
    setCached(RAW_MATERIALS_CACHE_KEY, payload, RAW_MATERIALS_CACHE_TTL);

    return NextResponse.json(payload);
  } catch (error) {
    console.error('API /api/raw-materials GET error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to fetch raw materials' },
      { status: 500 }
    );
  }
}

export async function POST(request) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'production', 'dispatch'] });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const isOwnerOrAdmin = isOwnerUser(employee) || employee?.role === 'admin';
    if (!isOwnerOrAdmin && employee?.plant && normalizePlant(employee.plant) !== 'F37') {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Only F37 plant staff or Admin can manage raw materials.' },
        { status: 403 }
      );
    }
    const adminDb = createAdminSupabase();
    const db = adminDb || supabase;

    const body = await request.json();
    const { action } = body;

    if (action === 'create_material') {
      const { name, unit = 'kg', opening_stock = 0, min_stock = 0, notes = '' } = body;
      const cleanName = String(name || '').trim();
      if (!cleanName) {
        return NextResponse.json({ success: false, error: 'Raw material name is required' }, { status: 400 });
      }

      const uniqueSuffix = Date.now().toString(36).toUpperCase().slice(-6);
      const code = `RM-${uniqueSuffix}`;
      const qrData = `JOSPO-RM-${uniqueSuffix}`;
      const description = buildRawMaterialDescription(unit, min_stock, notes);

      let newMat = null;
      const insertWithPlant = await db
        .from('cooler_models')
        .insert({
          name: cleanName,
          code,
          description,
          qr_data: qrData,
          manufacturing_plant: 'F37_RM',
          is_active: true,
        })
        .select('id, name, code, description')
        .single();

      if (
        insertWithPlant.error &&
        (insertWithPlant.error.code === 'PGRST204' ||
          insertWithPlant.error.message?.includes('manufacturing_plant'))
      ) {
        const fbInsert = await db
          .from('cooler_models')
          .insert({
            name: cleanName,
            code,
            description,
            qr_data: qrData,
            is_active: true,
          })
          .select('id, name, code, description')
          .single();
        if (fbInsert.error) throw fbInsert.error;
        newMat = fbInsert.data;
      } else if (insertWithPlant.error) {
        throw insertWithPlant.error;
      } else {
        newMat = insertWithPlant.data;
      }

      const openingQty = parseInt(opening_stock, 10);
      if (!Number.isNaN(openingQty) && openingQty > 0) {
        const txPayload = {
          model_id: newMat.id,
          transaction_type: 'adjustment',
          quantity: openingQty,
          plant: 'F37_RM',
          employee_id: employee.id,
          notes: `[F37_RM] [RM_IN] Opening stock for ${cleanName}`,
        };
        const txRes = await db.from('stock_transactions').insert(txPayload);
        if (txRes.error && (txRes.error.code === 'PGRST204' || txRes.error.message?.includes('plant'))) {
          delete txPayload.plant;
          const fbTx = await db.from('stock_transactions').insert(txPayload);
          if (fbTx.error) throw fbTx.error;
        } else if (txRes.error) {
          throw txRes.error;
        }
      }

      invalidateCache('raw_materials_');
      return NextResponse.json(
        {
          success: true,
          message: `Raw material "${cleanName}" created successfully`,
          material: newMat,
        },
        { status: 201 }
      );
    }

    if (action === 'use_stock' || action === 'add_stock') {
      const isUse = action === 'use_stock';
      const rawEntries = Array.isArray(body.entries)
        ? body.entries
        : [{ material_id: body.material_id, quantity: body.quantity }];
      const userNote = String(body.notes || '').trim();

      const validEntries = rawEntries
        .map((e) => ({
          material_id: e.material_id,
          quantity: parseInt(e.quantity, 10),
        }))
        .filter((e) => e.material_id && !Number.isNaN(e.quantity) && e.quantity > 0);

      if (validEntries.length === 0) {
        return NextResponse.json(
          { success: false, error: 'Please select a raw material and enter a valid whole-number quantity > 0' },
          { status: 400 }
        );
      }

      // Verify all material_ids actually belong to F37_RM raw materials
      const matIds = Array.from(new Set(validEntries.map((e) => e.material_id)));
      const { data: matRows, error: matErr } = await db
        .from('cooler_models')
        .select('id, name, code, manufacturing_plant, description')
        .in('id', matIds);
      if (matErr) throw matErr;
      const rmMap = new Map((matRows || []).filter((m) => isRawMaterialModel(m)).map((m) => [m.id, m]));
      const invalidId = matIds.find((mid) => !rmMap.has(mid));
      if (invalidId) {
        return NextResponse.json(
          { success: false, error: 'Invalid raw material ID selected.' },
          { status: 400 }
        );
      }

      // Check current balance before use_stock so usage cannot push stock negative accidentally
      if (isUse) {
        const currentStockById = {};
        matIds.forEach((mid) => { currentStockById[mid] = 0; });
        let balOffset = 0;
        while (true) {
          const { data: balChunk, error: balErr } = await db
            .from('stock_transactions')
            .select('id, model_id, quantity')
            .in('model_id', matIds)
            .order('id', { ascending: true })
            .range(balOffset, balOffset + 999);
          if (balErr) throw balErr;
          if (!balChunk || balChunk.length === 0) break;
          balChunk.forEach((t) => {
            currentStockById[t.model_id] = (currentStockById[t.model_id] || 0) + (Number(t.quantity) || 0);
          });
          if (balChunk.length < 1000) break;
          balOffset += 1000;
        }
        const totalUseByMat = {};
        validEntries.forEach((e) => {
          totalUseByMat[e.material_id] = (totalUseByMat[e.material_id] || 0) + e.quantity;
        });
        for (const [mid, useTotal] of Object.entries(totalUseByMat)) {
          const available = currentStockById[mid] || 0;
          if (available - useTotal < 0) {
            const matName = rmMap.get(mid)?.name || 'Raw Material';
            return NextResponse.json(
              {
                success: false,
                error: `Insufficient stock for "${matName}": available ${available}, trying to use ${useTotal}. Add stock first.`,
              },
              { status: 400 }
            );
          }
        }
      }

      const tag = isUse ? '[RM_USE]' : '[RM_IN]';
      const defaultNote = isUse ? 'Raw material used in production' : 'Raw material stock added';
      const finalNotes = `[F37_RM] ${tag} ${userNote || defaultNote}`.trim();

      const txPayloads = validEntries.map((e) => ({
        model_id: e.material_id,
        transaction_type: 'adjustment',
        quantity: isUse ? -Math.abs(e.quantity) : Math.abs(e.quantity),
        plant: 'F37_RM',
        employee_id: employee.id,
        notes: finalNotes,
      }));

      const insertRes = await db.from('stock_transactions').insert(txPayloads).select('id');
      if (insertRes.error && (insertRes.error.code === 'PGRST204' || insertRes.error.message?.includes('plant'))) {
        const fbPayloads = txPayloads.map(({ plant: _p, ...rest }) => rest);
        const fbRes = await db.from('stock_transactions').insert(fbPayloads).select('id');
        if (fbRes.error) throw fbRes.error;
      } else if (insertRes.error) {
        throw insertRes.error;
      }

      invalidateCache('raw_materials_');
      return NextResponse.json({
        success: true,
        message: isUse
          ? `Recorded usage for ${validEntries.length} raw material(s)`
          : `Added stock for ${validEntries.length} raw material(s)`,
      });
    }

    return NextResponse.json({ success: false, error: 'Invalid action' }, { status: 400 });
  } catch (error) {
    console.error('API /api/raw-materials POST error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to save raw material entry' },
      { status: 500 }
    );
  }
}

export async function PATCH(request) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'production', 'dispatch'] });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const isOwnerOrAdmin = isOwnerUser(employee) || employee?.role === 'admin';
    if (!isOwnerOrAdmin && employee?.plant && normalizePlant(employee.plant) !== 'F37') {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Only F37 plant staff or Admin can update raw materials.' },
        { status: 403 }
      );
    }
    const adminDb = createAdminSupabase();
    const db = adminDb || supabase;

    const body = await request.json();
    const { id, name, unit, min_stock, notes, current_stock } = body;

    if (!id || !String(name || '').trim()) {
      return NextResponse.json({ success: false, error: 'Material ID and name are required' }, { status: 400 });
    }

    const { data: existingMat, error: lookupErr } = await db
      .from('cooler_models')
      .select('id, name, manufacturing_plant, description')
      .eq('id', id)
      .maybeSingle();
    if (lookupErr) throw lookupErr;
    if (!existingMat || !isRawMaterialModel(existingMat)) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: Target record is not an F37 raw material.' },
        { status: 403 }
      );
    }

    const resolvedUnit = unit !== undefined ? unit : extractRawMaterialUnit(existingMat);
    const resolvedMin = min_stock !== undefined ? min_stock : extractRawMaterialMinStock(existingMat);
    const resolvedNotes = notes !== undefined ? notes : cleanRawMaterialNotes(existingMat.description);

    const description = buildRawMaterialDescription(resolvedUnit, resolvedMin, resolvedNotes);
    const { data, error } = await db
      .from('cooler_models')
      .update({
        name: String(name).trim(),
        description,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .select('id, name, code, description')
      .single();

    if (error) throw error;

    // If current_stock is provided, adjust stock_transactions (paginated) so balance matches new quantity
    if (current_stock !== undefined && current_stock !== null && current_stock !== '') {
      const targetQty = parseInt(current_stock, 10);
      if (!Number.isNaN(targetQty)) {
        let existingQty = 0;
        let offset = 0;
        while (true) {
          const { data: chunk, error: txFetchErr } = await db
            .from('stock_transactions')
            .select('id, quantity')
            .eq('model_id', id)
            .order('id', { ascending: true })
            .range(offset, offset + 999);
          if (txFetchErr) throw txFetchErr;
          if (!chunk || chunk.length === 0) break;
          existingQty += chunk.reduce((sum, t) => sum + (Number(t.quantity) || 0), 0);
          if (chunk.length < 1000) break;
          offset += 1000;
        }
        const diff = targetQty - existingQty;

        if (diff !== 0) {
          const tag = diff > 0 ? '[RM_IN]' : '[RM_USE]';
          const adjPayload = {
            model_id: id,
            transaction_type: 'adjustment',
            quantity: diff,
            plant: 'F37_RM',
            employee_id: employee.id,
            notes: `[F37_RM] ${tag} Stock adjusted via edit (${existingQty} → ${targetQty})`,
          };
          const adjRes = await db.from('stock_transactions').insert(adjPayload);
          if (adjRes.error && (adjRes.error.code === 'PGRST204' || adjRes.error.message?.includes('plant'))) {
            delete adjPayload.plant;
            const fbAdj = await db.from('stock_transactions').insert(adjPayload);
            if (fbAdj.error) throw fbAdj.error;
          } else if (adjRes.error) {
            throw adjRes.error;
          }
        }
      }
    }

    invalidateCache('raw_materials_');
    return NextResponse.json({
      success: true,
      message: `Updated "${data.name}" successfully`,
      material: data,
    });
  } catch (error) {
    console.error('API /api/raw-materials PATCH error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to update raw material' },
      { status: 500 }
    );
  }
}

export async function DELETE(request) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'production', 'dispatch'] });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const isOwnerOrAdmin = isOwnerUser(employee) || employee?.role === 'admin';
    if (!isOwnerOrAdmin && employee?.plant && normalizePlant(employee.plant) !== 'F37') {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Only F37 plant staff or Admin can delete raw material entries.' },
        { status: 403 }
      );
    }
    const adminDb = createAdminSupabase();
    const db = adminDb || supabase;

    const { searchParams } = new URL(request.url);
    const logId = searchParams.get('log_id');
    const id = searchParams.get('id');

    if (logId) {
      // Strictly verify the transaction belongs to an F37_RM raw material before deleting
      const { data: txRow, error: txLookupErr } = await db
        .from('stock_transactions')
        .select('id, model_id, plant, notes, transaction_type')
        .eq('id', logId)
        .maybeSingle();
      if (txLookupErr) throw txLookupErr;
      if (!txRow) {
        return NextResponse.json({ success: false, error: 'Log entry not found' }, { status: 404 });
      }
      const { data: matRow } = await db
        .from('cooler_models')
        .select('id, manufacturing_plant, description')
        .eq('id', txRow.model_id)
        .maybeSingle();
      const isRmTx =
        String(txRow.plant || '').toUpperCase() === 'F37_RM' ||
        String(txRow.notes || '').includes('[F37_RM]') ||
        isRawMaterialModel(matRow);
      if (!isRmTx || txRow.transaction_type !== 'adjustment') {
        return NextResponse.json(
          { success: false, error: 'Forbidden: Only F37 raw material adjustment logs can be deleted here.' },
          { status: 403 }
        );
      }

      const { error } = await db.from('stock_transactions').delete().eq('id', logId);
      if (error) throw error;
      invalidateCache('raw_materials_');
      return NextResponse.json({
        success: true,
        message: 'Log entry deleted and stock balance updated',
      });
    }

    if (id) {
      if (!isOwnerOrAdmin) {
        return NextResponse.json(
          { success: false, error: 'Only Admin or Owner can remove a raw material item.' },
          { status: 403 }
        );
      }
      const { data: targetMat, error: targetErr } = await db
        .from('cooler_models')
        .select('id, manufacturing_plant, description')
        .eq('id', id)
        .maybeSingle();
      if (targetErr) throw targetErr;
      if (!targetMat || !isRawMaterialModel(targetMat)) {
        return NextResponse.json(
          { success: false, error: 'Forbidden: Only F37 raw material items can be removed here.' },
          { status: 403 }
        );
      }
      const { error } = await db
        .from('cooler_models')
        .update({ is_active: false, updated_at: new Date().toISOString() })
        .eq('id', id);
      if (error) throw error;
      invalidateCache('raw_materials_');
      return NextResponse.json({
        success: true,
        message: 'Raw material removed',
      });
    }

    return NextResponse.json({ success: false, error: 'Missing id or log_id' }, { status: 400 });
  } catch (error) {
    console.error('API /api/raw-materials DELETE error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to delete raw material' },
      { status: 500 }
    );
  }
}
