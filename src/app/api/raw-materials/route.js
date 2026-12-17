import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { createAdminSupabase } from '@/lib/supabase-server';
import { getTodayIST } from '@/lib/date';
import { getCached, setCached, invalidateCache } from '@/lib/serverCache';
import { fetchAllPaginated } from '@/lib/stockQuery';
import { isValidBillStoragePath } from '@/lib/material-bills';
import {
  ALL_PLANTS_ID,
  DEFAULT_PLANT_ID,
  isRawMaterialModel,
  extractRawMaterialUnit,
  extractRawMaterialMinStock,
  extractRawMaterialCategory,
  getRawMaterialStoragePlant,
  resolveRawMaterialPlant,
  isOwnerUser,
  normalizePlant,
} from '@/lib/plants';

export const dynamic = 'force-dynamic';
const RAW_MATERIALS_CACHE_KEY = 'raw_materials_list';
const RAW_MATERIALS_CACHE_TTL = 15 * 1000;

function sanitizeTagVal(val = '') {
  return String(val || '').replace(/[\[\]]/g, '').trim();
}

function buildRawMaterialDescription(unit = 'pcs', minStock = 0, category = 'General', notes = '', plant = 'F37') {
  const cleanUnit = sanitizeTagVal(unit || 'pcs') || 'pcs';
  const cleanMin = Math.max(0, parseInt(minStock, 10) || 0);
  const cleanCat = sanitizeTagVal(category || 'General') || 'General';
  const rmStoragePlant = getRawMaterialStoragePlant(plant);
  const cleanNotes = String(notes || '')
    .replace(/\[(?:MfgPlant|MaterialPlant|Plant|RawMaterial|Unit|MinStock|Category):[^\]]*\]/gi, '')
    .replace(/\[RawMaterial\]/gi, '')
    .trim();
  const tags = `[MfgPlant: ${rmStoragePlant}] [RawMaterial] [Unit: ${cleanUnit}] [MinStock: ${cleanMin}] [Category: ${cleanCat}]`;
  return cleanNotes ? `${tags} ${cleanNotes}` : tags;
}

function cleanRawMaterialNotes(desc = '') {
  return String(desc || '')
    .replace(/\[(?:MfgPlant|MaterialPlant|Plant|RawMaterial|Unit|MinStock|Category):[^\]]*\]/gi, '')
    .replace(/\[RawMaterial\]/gi, '')
    .trim();
}

function extractNoteTag(note = '', tagName = '') {
  const re = new RegExp(`\\[${tagName}:\\s*([^\\]]+)\\]`, 'i');
  const match = String(note || '').match(re);
  return match && match[1] ? match[1].trim() : '';
}

function cleanTransactionNote(note = '') {
  return String(note || '')
    .replace(/\[(?:E41(?:\s+G2)?|D4|C116|F37)_RM\]/gi, '')
    .replace(/\[RM_(?:IN|USE|BOM)\]/gi, '')
    .replace(/\[(?:Plant|Vendor|BillNo|BillDate|BillAmt|Vehicle|SourceType|SourcePlant|BillFile|ShortNote|ModelCode):[^\]]*\]/gi, '')
    .trim();
}

function buildTransactionMetaNotes({
  matPlant,
  tag,
  sourceType = '',
  sourcePlant = '',
  vendorName = '',
  billNumber = '',
  billDate = '',
  billAmount = '',
  vehicleNumber = '',
  billPath = '',
  shortNote = '',
  userNote = '',
  defaultNote = '',
}) {
  const rmStoragePlant = getRawMaterialStoragePlant(matPlant);
  const parts = [`[${rmStoragePlant}]`, tag];

  const cleanSourceType = sanitizeTagVal(sourceType);
  const cleanSourcePlant = sanitizeTagVal(sourcePlant);
  const cleanVendor = sanitizeTagVal(vendorName);
  const cleanBillNo = sanitizeTagVal(billNumber);
  const cleanBillDate = sanitizeTagVal(billDate);
  const cleanBillAmt = sanitizeTagVal(billAmount);
  const cleanVehicle = sanitizeTagVal(vehicleNumber);
  const cleanShort = sanitizeTagVal(shortNote);

  if (cleanSourceType) parts.push(`[SourceType: ${cleanSourceType}]`);
  if (cleanSourcePlant) parts.push(`[SourcePlant: ${cleanSourcePlant}]`);
  if (cleanVendor) parts.push(`[Vendor: ${cleanVendor}]`);
  if (cleanBillNo) parts.push(`[BillNo: ${cleanBillNo}]`);
  if (cleanBillDate) parts.push(`[BillDate: ${cleanBillDate}]`);
  if (cleanBillAmt) parts.push(`[BillAmt: ${cleanBillAmt}]`);
  if (cleanVehicle) parts.push(`[Vehicle: ${cleanVehicle}]`);
  if (billPath && isValidBillStoragePath(billPath)) parts.push(`[BillFile: ${billPath}]`);
  if (cleanShort) parts.push(`[ShortNote: ${cleanShort}]`);

  const text = String(userNote || '').trim() || defaultNote;
  if (text) parts.push(text);
  return parts.join(' ');
}

function parseMaterialLog(tx, mat) {
  const qty = Number(tx.quantity) || 0;
  const rawNote = String(tx.notes || '');
  const isBom = /\[RM_BOM\]/i.test(rawNote);
  const type = isBom ? 'bom' : qty < 0 ? 'used' : 'in';

  const billPathRaw = extractNoteTag(rawNote, 'BillFile');
  const validBillPath = isValidBillStoragePath(billPathRaw) ? billPathRaw : null;

  return {
    id: tx.id,
    material_id: tx.model_id,
    material_name: mat?.name || 'Material',
    material_code: mat?.code || '',
    plant: resolveRawMaterialPlant(mat || tx),
    unit: extractRawMaterialUnit(mat),
    category: extractRawMaterialCategory(mat),
    type,
    quantity: Math.abs(qty),
    raw_quantity: qty,
    vendor_name: extractNoteTag(rawNote, 'Vendor'),
    bill_number: extractNoteTag(rawNote, 'BillNo'),
    bill_date: extractNoteTag(rawNote, 'BillDate'),
    bill_amount: extractNoteTag(rawNote, 'BillAmt'),
    vehicle_number: extractNoteTag(rawNote, 'Vehicle'),
    source_type: extractNoteTag(rawNote, 'SourceType'),
    source_plant: extractNoteTag(rawNote, 'SourcePlant'),
    short_note: extractNoteTag(rawNote, 'ShortNote'),
    bom_model_code: extractNoteTag(rawNote, 'ModelCode'),
    bill_path: validBillPath,
    bill_url: validBillPath ? `/api/raw-materials/bill?path=${encodeURIComponent(validBillPath)}` : null,
    notes: cleanTransactionNote(rawNote),
    employee_name: tx.employees?.name || 'Staff',
    created_at: tx.created_at,
  };
}

export async function GET(request) {
  try {
    const auth = await authenticateRequest({
      allowedRoles: ['owner', 'admin', 'production', 'dispatch'],
    });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;

    const isOwner = isOwnerUser(employee);
    const empPlant =
      employee?.plant && employee.plant !== ALL_PLANTS_ID ? normalizePlant(employee.plant) : null;

    const { searchParams } = new URL(request.url);
    const rawPlant = searchParams.get('plant');
    let targetPlant =
      rawPlant && rawPlant.toUpperCase() === ALL_PLANTS_ID
        ? ALL_PLANTS_ID
        : rawPlant
        ? normalizePlant(rawPlant)
        : empPlant || ALL_PLANTS_ID;

    if (!isOwner && empPlant) {
      targetPlant = empPlant;
    }

    const forceRefresh = searchParams.get('refresh') === 'true';
    const cacheKey = `${RAW_MATERIALS_CACHE_KEY}_${targetPlant}`;
    if (!forceRefresh) {
      const cached = getCached(cacheKey);
      if (cached) {
        return NextResponse.json(cached, { headers: { 'X-Cache': 'HIT' } });
      }
    }

    const adminDb = createAdminSupabase();
    const db = adminDb || supabase;

    // 1. Fetch active cooler_models and filter to plant-scoped raw materials
    let { data: modelList, error: modelErr } = await db
      .from('cooler_models')
      .select('id, name, code, description, is_active, created_at, updated_at, manufacturing_plant')
      .eq('is_active', true)
      .order('name', { ascending: true });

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

    const rawMaterials = (modelList || []).filter((m) => {
      if (!isRawMaterialModel(m)) return false;
      const matPlant = resolveRawMaterialPlant(m);
      if (targetPlant === ALL_PLANTS_ID) {
        return matPlant !== 'F37';
      }
      return matPlant === targetPlant;
    });

    const rmIds = rawMaterials.map((m) => m.id);
    if (rmIds.length === 0) {
      const emptyPayload = {
        success: true,
        plant: targetPlant,
        materials: [],
        logs: [],
        inward_bills: [],
        summary: {
          total_materials: 0,
          low_stock_count: 0,
          today_in: 0,
          today_used: 0,
          today_bills_count: 0,
        },
      };
      setCached(cacheKey, emptyPayload, RAW_MATERIALS_CACHE_TTL);
      return NextResponse.json(emptyPayload);
    }

    // 2. Fetch ALL stock_transactions for these raw materials without 1,000-row truncation
    const txRes = await fetchAllPaginated(() =>
      db
        .from('stock_transactions')
        .select('id, model_id, transaction_type, quantity, notes, created_at, employee_id, plant, employees(name)')
        .in('model_id', rmIds)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
    );

    let txRows = txRes.data;
    if (txRes.error && (txRes.error.code === 'PGRST204' || txRes.error.message?.includes('plant'))) {
      const fbTx = await fetchAllPaginated(() =>
        db
          .from('stock_transactions')
          .select('id, model_id, transaction_type, quantity, notes, created_at, employee_id, employees(name)')
          .in('model_id', rmIds)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
      );
      if (fbTx.error) throw fbTx.error;
      txRows = fbTx.data;
    } else if (txRes.error) {
      throw txRes.error;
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
    const billMap = new Map();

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
      const parsed = parseMaterialLog(tx, mat);
      logs.push(parsed);

      if (
        parsed.type === 'in' &&
        (parsed.bill_path || parsed.bill_number || parsed.vendor_name || parsed.source_plant)
      ) {
        const minuteStamp = parsed.created_at ? String(parsed.created_at).slice(0, 16) : '';
        const billKey =
          parsed.bill_path ||
          `${parsed.plant}_${parsed.bill_number || parsed.vendor_name || parsed.source_plant}_${minuteStamp}`;

        if (!billMap.has(billKey)) {
          billMap.set(billKey, {
            bill_key: billKey,
            plant: parsed.plant,
            vendor_name: parsed.vendor_name,
            bill_number: parsed.bill_number,
            bill_date: parsed.bill_date || (parsed.created_at ? String(parsed.created_at).slice(0, 10) : ''),
            bill_amount: parsed.bill_amount,
            vehicle_number: parsed.vehicle_number,
            source_type: parsed.source_type || (parsed.source_plant ? 'plant_transfer' : 'vendor'),
            source_plant: parsed.source_plant,
            bill_path: parsed.bill_path,
            bill_url: parsed.bill_url,
            short_note: parsed.short_note,
            notes: parsed.notes,
            employee_name: parsed.employee_name,
            created_at: parsed.created_at,
            is_today: isToday,
            items: [],
          });
        }
        billMap.get(billKey).items.push({
          log_id: parsed.id,
          material_id: parsed.material_id,
          material_name: parsed.material_name,
          unit: parsed.unit,
          quantity: parsed.quantity,
        });
      }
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
        plant: resolveRawMaterialPlant(m),
        unit: extractRawMaterialUnit(m),
        category: extractRawMaterialCategory(m),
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
    const inwardBills = Array.from(billMap.values()).slice(0, 60);
    const todayBillsCount = Array.from(billMap.values()).filter((b) => b.is_today).length;

    const payload = {
      success: true,
      plant: targetPlant,
      materials: enrichedMaterials,
      logs: logs.slice(0, 150),
      inward_bills: inwardBills,
      summary: {
        total_materials: enrichedMaterials.length,
        low_stock_count: lowStockCount,
        today_in: totalTodayIn,
        today_used: totalTodayUsed,
        today_bills_count: todayBillsCount,
      },
    };
    setCached(cacheKey, payload, RAW_MATERIALS_CACHE_TTL);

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
    const auth = await authenticateRequest({
      allowedRoles: ['owner', 'admin', 'production', 'dispatch'],
      fresh: true,
    });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;

    const isOwner = isOwnerUser(employee);
    const empPlant =
      employee?.plant && employee.plant !== ALL_PLANTS_ID ? normalizePlant(employee.plant) : null;

    const adminDb = createAdminSupabase();
    const db = adminDb || supabase;

    const body = await request.json();
    const { action } = body;

    if (action === 'create_material') {
      const {
        name,
        unit = 'pcs',
        category = 'General',
        opening_stock = 0,
        min_stock = 0,
        notes = '',
        plant: bodyPlant,
      } = body;

      const cleanName = String(name || '').trim();
      if (!cleanName) {
        return NextResponse.json({ success: false, error: 'Raw material name is required' }, { status: 400 });
      }

      const reqPlant =
        bodyPlant && String(bodyPlant).toUpperCase() !== ALL_PLANTS_ID
          ? normalizePlant(bodyPlant)
          : null;
      if (!isOwner && empPlant && reqPlant && reqPlant !== empPlant) {
        return NextResponse.json(
          { success: false, error: `Unauthorized: You can only create materials for ${empPlant} plant.` },
          { status: 403 }
        );
      }

      const matPlant = !isOwner && empPlant ? empPlant : (reqPlant || empPlant || DEFAULT_PLANT_ID);
      const rmStoragePlant = getRawMaterialStoragePlant(matPlant);

      const uniqueSuffix = `${Date.now().toString(36).toUpperCase().slice(-6)}${Math.random()
        .toString(36)
        .toUpperCase()
        .slice(2, 4)}`;
      const code = `RM-${uniqueSuffix}`;
      const qrData = `JOSPO-RM-${uniqueSuffix}`;
      const description = buildRawMaterialDescription(unit, min_stock, category, notes, matPlant);

      let newMat = null;
      const insertWithPlant = await db
        .from('cooler_models')
        .insert({
          name: cleanName,
          code,
          description,
          qr_data: qrData,
          manufacturing_plant: rmStoragePlant,
          is_active: true,
        })
        .select('id, name, code, description, manufacturing_plant')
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
          plant: rmStoragePlant,
          employee_id: employee.id,
          notes: `[${rmStoragePlant}] [RM_IN] Opening stock for ${cleanName}`,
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

      invalidateCache('raw_materials_', 'bom_');
      return NextResponse.json(
        {
          success: true,
          message: `Material "${cleanName}" created for ${matPlant} Plant`,
          material: {
            ...newMat,
            plant: matPlant,
            unit: extractRawMaterialUnit(newMat),
            category: extractRawMaterialCategory(newMat),
            min_stock: extractRawMaterialMinStock(newMat),
            current_stock: !Number.isNaN(openingQty) && openingQty > 0 ? openingQty : 0,
          },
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

      if (body.bill_path && !isValidBillStoragePath(body.bill_path)) {
        return NextResponse.json(
          { success: false, error: 'Invalid uploaded bill path reference.' },
          { status: 400 }
        );
      }

      const validEntries = rawEntries
        .map((e) => ({
          material_id: e.material_id,
          quantity: parseInt(e.quantity, 10),
        }))
        .filter((e) => e.material_id && !Number.isNaN(e.quantity) && e.quantity > 0);

      if (validEntries.length === 0) {
        return NextResponse.json(
          { success: false, error: 'Please select a material and enter a valid whole-number quantity > 0' },
          { status: 400 }
        );
      }

      // Verify all material_ids belong to active raw materials and authorized plant
      const matIds = Array.from(new Set(validEntries.map((e) => e.material_id)));
      let { data: matRows, error: matErr } = await db
        .from('cooler_models')
        .select('id, name, code, is_active, manufacturing_plant, description')
        .in('id', matIds);

      if (matErr && (matErr.code === 'PGRST204' || matErr.message?.includes('manufacturing_plant'))) {
        const fbMat = await db
          .from('cooler_models')
          .select('id, name, code, is_active, description')
          .in('id', matIds);
        if (fbMat.error) throw fbMat.error;
        matRows = fbMat.data;
      } else if (matErr) {
        throw matErr;
      }

      const rmMap = new Map(
        (matRows || []).filter((m) => isRawMaterialModel(m) && m.is_active !== false).map((m) => [m.id, m])
      );
      const invalidId = matIds.find((mid) => !rmMap.has(mid));
      if (invalidId) {
        return NextResponse.json(
          { success: false, error: 'Invalid or inactive material ID selected.' },
          { status: 400 }
        );
      }

      if (!isOwner && empPlant) {
        for (const rm of rmMap.values()) {
          const rmPlant = resolveRawMaterialPlant(rm);
          if (rmPlant !== empPlant) {
            return NextResponse.json(
              { success: false, error: `Unauthorized: "${rm.name}" belongs to ${rmPlant} plant.` },
              { status: 403 }
            );
          }
        }
      }

      // Check current balance before manual use_stock so typos cannot push stock negative accidentally
      if (isUse) {
        const currentStockById = {};
        matIds.forEach((mid) => { currentStockById[mid] = 0; });
        const balRes = await fetchAllPaginated(() =>
          db
            .from('stock_transactions')
            .select('id, model_id, quantity')
            .in('model_id', matIds)
            .order('id', { ascending: true })
        );
        if (balRes.error) throw balRes.error;
        (balRes.data || []).forEach((t) => {
          currentStockById[t.model_id] = (currentStockById[t.model_id] || 0) + (Number(t.quantity) || 0);
        });

        const totalUseByMat = {};
        validEntries.forEach((e) => {
          totalUseByMat[e.material_id] = (totalUseByMat[e.material_id] || 0) + e.quantity;
        });
        for (const [mid, useTotal] of Object.entries(totalUseByMat)) {
          const available = currentStockById[mid] || 0;
          if (available - useTotal < 0) {
            const matName = rmMap.get(mid)?.name || 'Material';
            return NextResponse.json(
              {
                success: false,
                error: `Insufficient stock for "${matName}": available ${available}, trying to use ${useTotal}. Record inward stock first.`,
              },
              { status: 400 }
            );
          }
        }
      }

      const tag = isUse ? '[RM_USE]' : '[RM_IN]';
      const defaultNote = isUse
        ? 'Material manually issued / used'
        : body.bill_number
        ? `Received via Bill #${String(body.bill_number).trim()}`
        : 'Material inward added';

      const txPayloads = validEntries.map((e) => {
        const mat = rmMap.get(e.material_id);
        const matPlant = resolveRawMaterialPlant(mat);
        const rmStoragePlant = getRawMaterialStoragePlant(matPlant);
        const finalNotes = buildTransactionMetaNotes({
          matPlant,
          tag,
          sourceType: !isUse ? body.source_type || (body.source_plant ? 'plant_transfer' : 'vendor') : '',
          sourcePlant: !isUse ? body.source_plant : '',
          vendorName: !isUse ? body.vendor_name : '',
          billNumber: !isUse ? body.bill_number : '',
          billDate: !isUse ? body.bill_date : '',
          billAmount: !isUse ? body.bill_amount : '',
          vehicleNumber: !isUse ? body.vehicle_number : '',
          billPath: !isUse ? body.bill_path : '',
          shortNote: !isUse ? body.short_note : '',
          userNote,
          defaultNote,
        });

        return {
          model_id: e.material_id,
          transaction_type: 'adjustment',
          quantity: isUse ? -Math.abs(e.quantity) : Math.abs(e.quantity),
          plant: rmStoragePlant,
          employee_id: employee.id,
          notes: finalNotes,
        };
      });

      const insertRes = await db.from('stock_transactions').insert(txPayloads).select('id');
      if (insertRes.error && (insertRes.error.code === 'PGRST204' || insertRes.error.message?.includes('plant'))) {
        const fbPayloads = txPayloads.map(({ plant: _p, ...rest }) => rest);
        const fbRes = await db.from('stock_transactions').insert(fbPayloads).select('id');
        if (fbRes.error) throw fbRes.error;
      } else if (insertRes.error) {
        throw insertRes.error;
      }

      invalidateCache('raw_materials_', 'bom_');
      return NextResponse.json({
        success: true,
        message: isUse
          ? `Recorded usage for ${validEntries.length} material(s)`
          : `Added inward stock for ${validEntries.length} material(s)${body.bill_path ? ' with bill image' : ''}`,
      });
    }

    return NextResponse.json({ success: false, error: 'Invalid action' }, { status: 400 });
  } catch (error) {
    console.error('API /api/raw-materials POST error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to save material entry' },
      { status: 500 }
    );
  }
}

export async function PATCH(request) {
  try {
    const auth = await authenticateRequest({
      allowedRoles: ['owner', 'admin', 'production', 'dispatch'],
      fresh: true,
    });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;

    const isOwner = isOwnerUser(employee);
    const empPlant =
      employee?.plant && employee.plant !== ALL_PLANTS_ID ? normalizePlant(employee.plant) : null;

    const adminDb = createAdminSupabase();
    const db = adminDb || supabase;

    const body = await request.json();
    const { id, name, unit, category, min_stock, notes, current_stock } = body;

    if (!id || !String(name || '').trim()) {
      return NextResponse.json({ success: false, error: 'Material ID and name are required' }, { status: 400 });
    }

    let { data: existingMat, error: lookupErr } = await db
      .from('cooler_models')
      .select('id, name, manufacturing_plant, description')
      .eq('id', id)
      .maybeSingle();

    if (lookupErr && (lookupErr.code === 'PGRST204' || lookupErr.message?.includes('manufacturing_plant'))) {
      const fbLookup = await db
        .from('cooler_models')
        .select('id, name, description')
        .eq('id', id)
        .maybeSingle();
      if (fbLookup.error) throw fbLookup.error;
      existingMat = fbLookup.data;
    } else if (lookupErr) {
      throw lookupErr;
    }

    if (!existingMat || !isRawMaterialModel(existingMat)) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: Target record is not a raw material.' },
        { status: 403 }
      );
    }

    const matPlant = resolveRawMaterialPlant(existingMat);
    if (!isOwner && empPlant && matPlant !== empPlant) {
      return NextResponse.json(
        { success: false, error: `Unauthorized: You can only edit raw materials for ${empPlant} plant.` },
        { status: 403 }
      );
    }

    const rmStoragePlant = getRawMaterialStoragePlant(matPlant);
    const resolvedUnit = unit !== undefined ? unit : extractRawMaterialUnit(existingMat);
    const resolvedMin = min_stock !== undefined ? min_stock : extractRawMaterialMinStock(existingMat);
    const resolvedCategory = category !== undefined ? category : extractRawMaterialCategory(existingMat);
    const resolvedNotes = notes !== undefined ? notes : cleanRawMaterialNotes(existingMat.description);

    const description = buildRawMaterialDescription(resolvedUnit, resolvedMin, resolvedCategory, resolvedNotes, matPlant);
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
        const balRes = await fetchAllPaginated(() =>
          db.from('stock_transactions').select('id, quantity').eq('model_id', id).order('id', { ascending: true })
        );
        if (balRes.error) throw balRes.error;
        const existingQty = (balRes.data || []).reduce((sum, t) => sum + (Number(t.quantity) || 0), 0);
        const diff = targetQty - existingQty;

        if (diff !== 0) {
          const tag = diff > 0 ? '[RM_IN]' : '[RM_USE]';
          const adjPayload = {
            model_id: id,
            transaction_type: 'adjustment',
            quantity: diff,
            plant: rmStoragePlant,
            employee_id: employee.id,
            notes: `[${rmStoragePlant}] ${tag} Stock adjusted via edit (${existingQty} → ${targetQty})`,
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

    invalidateCache('raw_materials_', 'bom_');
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
    const auth = await authenticateRequest({
      allowedRoles: ['owner', 'admin', 'production', 'dispatch'],
      fresh: true,
    });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;

    const isOwner = isOwnerUser(employee);
    const isOwnerOrAdmin = isOwner || employee?.role === 'admin';
    const empPlant =
      employee?.plant && employee.plant !== ALL_PLANTS_ID ? normalizePlant(employee.plant) : null;

    const adminDb = createAdminSupabase();
    const db = adminDb || supabase;

    const { searchParams } = new URL(request.url);
    const logId = searchParams.get('log_id');
    const id = searchParams.get('id');

    if (logId) {
      let { data: txRow, error: txLookupErr } = await db
        .from('stock_transactions')
        .select('id, model_id, plant, notes, transaction_type')
        .eq('id', logId)
        .maybeSingle();

      if (txLookupErr && (txLookupErr.code === 'PGRST204' || txLookupErr.message?.includes('plant'))) {
        const fbTxLookup = await db
          .from('stock_transactions')
          .select('id, model_id, notes, transaction_type')
          .eq('id', logId)
          .maybeSingle();
        if (fbTxLookup.error) throw fbTxLookup.error;
        txRow = fbTxLookup.data;
      } else if (txLookupErr) {
        throw txLookupErr;
      }

      if (!txRow) {
        return NextResponse.json({ success: false, error: 'Log entry not found' }, { status: 404 });
      }
      if (/\[RM_BOM\]/i.test(txRow.notes || '')) {
        return NextResponse.json(
          {
            success: false,
            error: 'BOM auto-consumed entries are linked to production logs. Edit or delete the production entry instead.',
          },
          { status: 403 }
        );
      }

      let { data: matRow } = await db
        .from('cooler_models')
        .select('id, manufacturing_plant, description')
        .eq('id', txRow.model_id)
        .maybeSingle();
      if (!matRow) {
        const fbMat = await db
          .from('cooler_models')
          .select('id, description')
          .eq('id', txRow.model_id)
          .maybeSingle();
        matRow = fbMat.data;
      }

      const isRmTx =
        /_RM$/i.test(String(txRow.plant || '').trim()) ||
        /\[(?:F37|E41(?:\s+G2)?|D4|C116)_RM\]/i.test(txRow.notes || '') ||
        isRawMaterialModel(matRow);

      if (!isRmTx || txRow.transaction_type !== 'adjustment') {
        return NextResponse.json(
          { success: false, error: 'Forbidden: Only raw material stock adjustment logs can be deleted here.' },
          { status: 403 }
        );
      }

      const txPlant = resolveRawMaterialPlant(matRow || txRow);
      if (!isOwner && empPlant && txPlant !== empPlant) {
        return NextResponse.json(
          { success: false, error: `Unauthorized: You can only delete material logs for ${empPlant} plant.` },
          { status: 403 }
        );
      }

      const { error } = await db.from('stock_transactions').delete().eq('id', logId);
      if (error) throw error;
      invalidateCache('raw_materials_', 'bom_');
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
      let { data: targetMat, error: targetErr } = await db
        .from('cooler_models')
        .select('id, manufacturing_plant, description')
        .eq('id', id)
        .maybeSingle();
      if (targetErr && (targetErr.code === 'PGRST204' || targetErr.message?.includes('manufacturing_plant'))) {
        const fbTarget = await db.from('cooler_models').select('id, description').eq('id', id).maybeSingle();
        if (fbTarget.error) throw fbTarget.error;
        targetMat = fbTarget.data;
      } else if (targetErr) {
        throw targetErr;
      }

      if (!targetMat || !isRawMaterialModel(targetMat)) {
        return NextResponse.json(
          { success: false, error: 'Forbidden: Only raw material items can be removed here.' },
          { status: 403 }
        );
      }

      const matPlant = resolveRawMaterialPlant(targetMat);
      if (!isOwner && empPlant && matPlant !== empPlant) {
        return NextResponse.json(
          { success: false, error: `Unauthorized: You can only remove raw materials for ${empPlant} plant.` },
          { status: 403 }
        );
      }

      const { error } = await db
        .from('cooler_models')
        .update({ is_active: false, updated_at: new Date().toISOString() })
        .eq('id', id);
      if (error) throw error;
      invalidateCache('raw_materials_', 'bom_');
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
