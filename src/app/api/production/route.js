import { NextResponse } from 'next/server';
import { createAdminSupabase } from '@/lib/supabase-server';
import { authenticateRequest } from '@/lib/auth';
import { getTodayIST } from '@/lib/date';
import {
  normalizePlant,
  resolveModelManufacturingPlant,
  isRawMaterialModel,
  ALL_PLANTS_ID,
} from '@/lib/plants';

import { clearStockCache } from '@/app/api/stock/route';
import { getCached, setCached, invalidateCache } from '@/lib/serverCache';
import { fetchAggregatedStockByPlant } from '@/lib/stockQuery';
import { deleteProductionBomBackflush, syncProductionBomBackflush } from '@/lib/bom-server';
import { tagProductionSerials } from '@/lib/serial-lifecycle';

export const dynamic = 'force-dynamic';

const PRODUCTION_CACHE_TTL = 15 * 1000;

export function clearProductionCache() {
  invalidateCache('prod_', 'dashboard_', 'reports_', 'models_', 'stock_', 'ledger_', 'agg_stock_');
}

async function getPlantStockForModel(db, modelId, plant) {
  const targetPlant = normalizePlant(plant || 'E41 G2');
  const stockMapByPlant = await fetchAggregatedStockByPlant(db, true);
  return stockMapByPlant?.[targetPlant]?.[modelId] ?? 0;
}

function resolveProductionEntryPlant(entry, fallback = 'E41 G2') {
  if (entry?.plant) return normalizePlant(entry.plant);
  const m = String(entry?.remarks || '').match(/\[Plant:\s*([^\]]+)\]/i);
  if (m && m[1]) return normalizePlant(m[1]);
  return normalizePlant(fallback);
}

/**
 * Helper to determine if an entry was created / logged "today"
 * Checks UTC date, IST local date (Asia/Kolkata), and 24-hour window
 */
function isEntryFromToday(entry) {
  if (!entry) return false;
  const now = new Date();
  const localToday = getTodayIST();

  // 1. Check production_date
  if (entry.production_date === localToday) {
    return true;
  }

  // 2. Check created_at date
  if (entry.created_at) {
    const createdDate = new Date(entry.created_at);
    const createdLocal = createdDate.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    if (createdLocal === localToday) {
      return true;
    }

    // 3. Within 24 hours of creation
    const diffHours = (now.getTime() - createdDate.getTime()) / (1000 * 60 * 60);
    if (diffHours >= 0 && diffHours <= 24) {
      return true;
    }
  }

  return false;
}

/**
 * Helper to extract Thekedar (Contractor) name from entry or remarks fallback
 */
function extractThekedar(row) {
  if (row.contractor_name && typeof row.contractor_name === 'string' && row.contractor_name.trim()) {
    return row.contractor_name.trim();
  }
  if (row.remarks && typeof row.remarks === 'string') {
    const match = row.remarks.match(/\[(?:Thekedar|Contractor):\s*([^\]]+)\]/i) ||
                  row.remarks.match(/(?:Thekedar|Contractor):\s*([^\n,;]+)/i);
    if (match && match[1]) {
      return match[1].trim();
    }
  }
  return 'General Assembly';
}

/**
 * Helper to extract Manpower (worker count) from entry or remarks fallback
 */
function extractManpower(row) {
  if (row.manpower !== undefined && row.manpower !== null && !isNaN(Number(row.manpower))) {
    return Number(row.manpower);
  }
  if (row.remarks && typeof row.remarks === 'string') {
    const match = row.remarks.match(/\[(?:Manpower|Workers|Labors|Labour):\s*(\d+)\]/i) ||
                  row.remarks.match(/(?:Manpower|Workers|Labors|Labour):\s*(\d+)/i);
    if (match && match[1]) {
      return parseInt(match[1], 10);
    }
  }
  return null;
}


/**
 * GET /api/production
 * Fetch production entries with cooler model, employee, and Thekedar details
 * Query params:
 *   - date (optional, YYYY-MM-DD, defaults to today; 'all' for all dates)
 *   - start_date & end_date (optional date range)
 *   - contractor_name / thekedar (optional filter)
 *   - model_id (optional filter)
 */
export async function GET(request) {
  try {
    const auth = await authenticateRequest({ requireActive: false });
    if (auth.error) return auth.error;
    const { supabase } = auth;
    const { searchParams } = new URL(request.url);

    const dateParam = searchParams.get('date');
    const startDateParam = searchParams.get('start_date');
    const endDateParam = searchParams.get('end_date');
    const contractorParam = searchParams.get('contractor_name') || searchParams.get('thekedar');
    const modelIdParam = searchParams.get('model_id');
    const plantParam = searchParams.get('plant');
    const forceRefresh = searchParams.get('refresh') === 'true';

    // Default to today unless specified or 'all' or date range given
    const todayStr = getTodayIST();
    const filterDate = startDateParam || endDateParam ? null : dateParam === null ? todayStr : dateParam === 'all' ? null : dateParam;

    const cacheKey = `prod_${filterDate || 'all'}_${startDateParam || ''}_${endDateParam || ''}_${plantParam || 'all'}_${contractorParam || 'all'}_${modelIdParam || 'all'}`;
    if (!forceRefresh) {
      const cached = getCached(cacheKey);
      if (cached) {
        return NextResponse.json(cached, {
          headers: { 'X-Cache': 'HIT' },
        });
      }
    }

    const selectQuery = `
      id,
      quantity,
      production_date,
      remarks,
      created_at,
      model_id,
      employee_id,
      cooler_models (
        id,
        name,
        code
      ),
      employees (
        id,
        name,
        email,
        role
      )
    `;

    // Try selecting with contractor_name and manpower columns first
    let query = supabase
      .from('production_entries')
      .select(`contractor_name, manpower, plant, ${selectQuery}`)
      .order('production_date', { ascending: false })
      .order('created_at', { ascending: false });

    if (filterDate) {
      query = query.eq('production_date', filterDate);
    }
    if (startDateParam) {
      query = query.gte('production_date', startDateParam);
    }
    if (endDateParam) {
      query = query.lte('production_date', endDateParam);
    }
    if (modelIdParam) {
      query = query.eq('model_id', modelIdParam);
    }
    if (!filterDate && !startDateParam && !endDateParam) {
      query = query.limit(500);
    }

    let { data: entries, error } = await query;

    // Fallback if contractor_name, manpower, or plant columns don't exist yet in Supabase schema cache
    if (error && (error.message?.includes('contractor_name') || error.message?.includes('manpower') || error.message?.includes('plant') || error.code === 'PGRST204')) {
      let fallbackQuery = supabase
        .from('production_entries')
        .select(selectQuery)
        .order('production_date', { ascending: false })
        .order('created_at', { ascending: false });

      if (filterDate) fallbackQuery = fallbackQuery.eq('production_date', filterDate);
      if (startDateParam) fallbackQuery = fallbackQuery.gte('production_date', startDateParam);
      if (endDateParam) fallbackQuery = fallbackQuery.lte('production_date', endDateParam);
      if (modelIdParam) fallbackQuery = fallbackQuery.eq('model_id', modelIdParam);
      if (!filterDate && !startDateParam && !endDateParam) fallbackQuery = fallbackQuery.limit(500);

      const fallbackResult = await fallbackQuery;
      entries = fallbackResult.data;
      error = fallbackResult.error;
    }

    if (error) {
      throw error;
    }

    // Flatten / normalize helper fields for ease of frontend consumption
    let normalizedEntries = (entries || []).map((entry) => {
      const thekedar = extractThekedar(entry);
      const manpower = extractManpower(entry);
      const rawPlant = entry.plant || (entry.remarks?.match(/\[Plant:\s*([^\]]+)\]/i)?.[1]) || 'E41 G2';
      const plant = normalizePlant(rawPlant);

      // Clean remarks by removing duplicate tags
      const displayRemarks = (entry.remarks || '')
        .replace(/\[(?:Thekedar|Contractor):\s*[^\]]+\]/gi, '')
        .replace(/\[(?:Manpower|Workers|Labors|Labour):\s*[^\]]+\]/gi, '')
        .replace(/\[Plant:\s*[^\]]+\]/gi, '')
        .trim();

      return {
        ...entry,
        plant,
        contractor_name: thekedar || 'Unknown',
        thekedar_name: thekedar || 'Unknown',
        manpower: manpower || null,
        display_remarks: displayRemarks,
        model_name: entry.cooler_models?.name || 'Unknown Model',
        model_code: entry.cooler_models?.code || 'N/A',
        employee_name: entry.employees?.name || 'Unknown Employee',
      };
    });

    // Filter by plant if requested and not 'ALL'
    if (plantParam && plantParam !== 'ALL') {
      const targetP = normalizePlant(plantParam);
      normalizedEntries = normalizedEntries.filter((e) => e.plant === targetP);
    }

    // Collect all unique Thekedars ONLY for the scoped plant entries
    const uniqueThekedarsSet = new Set();
    normalizedEntries.forEach((e) => {
      if (e.contractor_name && e.contractor_name !== 'Unknown') {
        uniqueThekedarsSet.add(e.contractor_name);
      }
    });

    // Apply contractor filter in memory if specified and not 'all'
    if (contractorParam && contractorParam !== 'all') {
      normalizedEntries = normalizedEntries.filter(
        (e) => e.contractor_name.toLowerCase() === contractorParam.toLowerCase()
      );
    }

    const resultPayload = {
      success: true,
      entries: normalizedEntries,
      count: normalizedEntries.length,
      contractors: Array.from(uniqueThekedarsSet).sort(),
      date: filterDate || (startDateParam && endDateParam ? `${startDateParam} to ${endDateParam}` : 'all'),
    };

    setCached(cacheKey, resultPayload, PRODUCTION_CACHE_TTL);

    return NextResponse.json(resultPayload);
  } catch (error) {
    console.error('API /api/production GET error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to fetch production entries' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/production
 * Create production entry and corresponding stock_transaction
 * Body can be either:
 *   - Single: { model_id, quantity, production_date, remarks }
 *   - Batch:  { entries: [{ model_id, quantity }], production_date, remarks }
 * Validations:
 *   - User authenticated & role in ('admin', 'production')
 *   - model_id exists and is_active = true
 *   - quantity > 0
 */
export async function POST(request) {
  try {
    // 1. Fast in-memory cached authentication (0ms on warm connection vs 1000ms+ cold)
    const auth = await authenticateRequest({
      allowedRoles: ['owner', 'admin', 'production'],
      fresh: true,
    });
    if (auth.error) return auth.error;
    const { employee, supabase } = auth;

    // 2. Parse payload
    const body = await request.json();
    const todayStr = getTodayIST();
    const defaultContractor = (body.contractor_name || body.thekedar_name || body.thekedar || '').trim();
    const defaultManpower = body.manpower !== undefined && body.manpower !== '' && !isNaN(Number(body.manpower))
      ? parseInt(body.manpower, 10)
      : null;

    // Support both batch ({ entries: [...] }) and single ({ model_id, quantity })
    let rawItems = [];
    if (Array.isArray(body.entries) && body.entries.length > 0) {
      rawItems = body.entries.map((item) => ({
        model_id: item.model_id,
        quantity: Number(item.quantity),
        production_date: item.production_date || body.production_date || todayStr,
        remarks: item.remarks || body.remarks || null,
        contractor_name: (item.contractor_name || defaultContractor || '').trim(),
        manpower: item.manpower !== undefined && item.manpower !== '' && !isNaN(Number(item.manpower))
          ? parseInt(item.manpower, 10)
          : defaultManpower,
        plant: item.plant || body.plant,
        serial_batch_token: item.serial_batch_token || body.serial_batch_token || '',
        serial_start: item.serial_start ?? body.serial_start ?? null,
        serial_end: item.serial_end ?? body.serial_end ?? null,
        serial_numbers: Array.isArray(item.serial_numbers) ? item.serial_numbers : [],
      }));
    } else if (body.model_id) {
      rawItems = [
        {
          model_id: body.model_id,
          quantity: Number(body.quantity),
          production_date: body.production_date || todayStr,
          remarks: body.remarks || null,
          contractor_name: defaultContractor,
          manpower: defaultManpower,
          plant: body.plant,
          serial_batch_token: body.serial_batch_token || '',
          serial_start: body.serial_start ?? null,
          serial_end: body.serial_end ?? null,
          serial_numbers: Array.isArray(body.serial_numbers) ? body.serial_numbers : [],
        },
      ];
    } else {
      return NextResponse.json(
        { success: false, error: 'Invalid payload: model_id and quantity are required.' },
        { status: 400 }
      );
    }

    // 3. Validate all items
    for (const item of rawItems) {
      if (!item.model_id) {
        return NextResponse.json(
          { success: false, error: 'Model selection is required for each entry.' },
          { status: 400 }
        );
      }
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        return NextResponse.json(
          {
            success: false,
            error: `Invalid quantity "${item.quantity}". Quantity must be a positive whole number greater than 0.`,
          },
          { status: 400 }
        );
      }
    }

    // 4. Fetch cooler models referenced to verify they exist, are active, and belong to this plant
    const modelIds = [...new Set(rawItems.map((i) => i.model_id))];
    const { data: modelsData, error: mErr } = await supabase
      .from('cooler_models')
      .select('id, name, code, is_active, description, manufacturing_plant')
      .in('id', modelIds);

    if (mErr || !modelsData) {
      throw new Error('Failed to verify cooler models.');
    }

    const modelsMap = Object.fromEntries(modelsData.map((m) => [m.id, m]));
    const isAdminOrOwner = employee.role === 'admin' || employee.role === 'owner' || employee.is_owner === true;
    const requestedPlant = normalizePlant(body.plant || employee.plant || 'E41 G2');
    if (
      !isAdminOrOwner &&
      employee.plant &&
      employee.plant !== ALL_PLANTS_ID &&
      requestedPlant !== normalizePlant(employee.plant)
    ) {
      return NextResponse.json(
        { success: false, error: `Unauthorized: You can only record production for ${normalizePlant(employee.plant)} plant.` },
        { status: 403 }
      );
    }
    const targetPlant = requestedPlant;

    for (const item of rawItems) {
      const model = modelsMap[item.model_id];
      if (!model) {
        return NextResponse.json(
          { success: false, error: `Model ID ${item.model_id} does not exist.` },
          { status: 400 }
        );
      }
      if (isRawMaterialModel(model)) {
        return NextResponse.json(
          { success: false, error: `"${model.name}" is a raw material item, not a finished production model.` },
          { status: 400 }
        );
      }
      if (!model.is_active) {
        return NextResponse.json(
          {
            success: false,
            error: `Model "${model.name} (${model.code})" is marked inactive and cannot accept production entries.`,
          },
          { status: 400 }
        );
      }

      // Check plant manufacturing authorization
      const modelMfgPlant = resolveModelManufacturingPlant(model);
      if (targetPlant !== ALL_PLANTS_ID && modelMfgPlant !== targetPlant) {
        return NextResponse.json(
          {
            success: false,
            error: `Model "${model.code}" is manufactured exclusively at plant "${modelMfgPlant}". Plant "${targetPlant}" cannot record production for this model. (Material must be transferred via dispatch).`,
          },
          { status: 400 }
        );
      }
    }

    // 5. Prepare batch payloads for production entries
    const insertPayloads = rawItems.map((item) => {
      const thekedarName = item.contractor_name || 'General Assembly';

      let combinedRemarks = item.remarks ? item.remarks.trim() : '';
      if (thekedarName && !combinedRemarks.includes(`[Thekedar: ${thekedarName}]`)) {
        combinedRemarks = combinedRemarks
          ? `[Thekedar: ${thekedarName}] ${combinedRemarks}`
          : `[Thekedar: ${thekedarName}]`;
      }
      if (item.manpower !== null && item.manpower !== undefined && item.manpower > 0) {
        if (!combinedRemarks.includes(`[Manpower: ${item.manpower}]`)) {
          combinedRemarks = combinedRemarks
            ? `[Manpower: ${item.manpower}] ${combinedRemarks}`
            : `[Manpower: ${item.manpower}]`;
        }
      }

      const itemPlant = normalizePlant(item.plant || targetPlant);
      if (itemPlant) {
        combinedRemarks = `[Plant: ${itemPlant}] ${combinedRemarks}`.trim();
      }

      return {
        model_id: item.model_id,
        quantity: item.quantity,
        production_date: item.production_date,
        remarks: combinedRemarks || null,
        employee_id: employee.id,
        contractor_name: thekedarName,
        plant: itemPlant,
        ...(item.manpower && item.manpower > 0 ? { manpower: item.manpower } : {}),
      };
    });

    const selectFields = `
      id,
      model_id,
      quantity,
      production_date,
      remarks,
      contractor_name,
      manpower,
      plant,
      created_at,
      cooler_models (id, name, code),
      employees (id, name)
    `;

    // High-performance single batch insert for all production entries
    let { data: insertedEntries, error: prodErr } = await supabase
      .from('production_entries')
      .insert(insertPayloads)
      .select(selectFields);

    // Fallback if schema cache issue on optional columns
    if (prodErr && (prodErr.message?.includes('contractor_name') || prodErr.message?.includes('manpower') || prodErr.message?.includes('plant') || prodErr.code === 'PGRST204')) {
      const fbPayloads = insertPayloads.map((p) => {
        const c = { ...p };
        delete c.contractor_name;
        delete c.manpower;
        delete c.plant;
        return c;
      });
      const fbSelectFields = `
        id,
        model_id,
        quantity,
        production_date,
        remarks,
        created_at,
        cooler_models (id, name, code),
        employees (id, name)
      `;
      const retryResult = await supabase
        .from('production_entries')
        .insert(fbPayloads)
        .select(fbSelectFields);
      insertedEntries = retryResult.data;
      prodErr = retryResult.error;
    }

    if (prodErr || !insertedEntries || insertedEntries.length === 0) {
      throw new Error(prodErr?.message || 'Failed to insert production entries');
    }

    // 6. High-performance single batch insert for all corresponding stock transactions
    const stockPayloads = insertedEntries.map((entry) => {
      const model = modelsMap[entry.model_id] || { code: entry.cooler_models?.code || 'Units' };
      const thekedarName = entry.contractor_name || 'General Assembly';
      const itemPlant = entry.plant || targetPlant;
      const stockNote = `Production: +${entry.quantity} units of ${model.code} at ${itemPlant} (Thekedar: ${thekedarName}${entry.manpower ? `, Manpower: ${entry.manpower}` : ''})`;

      return {
        model_id: entry.model_id,
        transaction_type: 'production',
        quantity: entry.quantity,
        reference_id: entry.id,
        employee_id: employee.id,
        plant: itemPlant,
        notes: stockNote,
      };
    });

    let { error: stockErr } = await supabase
      .from('stock_transactions')
      .insert(stockPayloads);

    if (stockErr && (stockErr.message?.includes('plant') || stockErr.code === 'PGRST204')) {
      const fbStockPayloads = stockPayloads.map((sp) => {
        const c = { ...sp };
        delete c.plant;
        c.notes = `[Plant: ${sp.plant}] ${sp.notes}`;
        return c;
      });
      const fbStock = await supabase.from('stock_transactions').insert(fbStockPayloads);
      stockErr = fbStock.error;
    }

    if (stockErr) {
      // Rollback inserted production entries if stock transactions failed
      const insertedIds = insertedEntries.map((e) => e.id);
      await supabase.from('production_entries').delete().in('id', insertedIds);
      throw new Error(`Stock ledger error: ${stockErr.message}`);
    }

    // 6b. Auto-backflush BOM raw materials / components (best-effort rollback on failure)
    const bomResult = await syncProductionBomBackflush(supabase, {
      entries: insertedEntries,
      modelsMap,
      employeeId: employee.id,
      targetPlant,
    });

    // 6c. Tag serial numbers / printed QR batch onto production entries (if provided)
    for (let idx = 0; idx < insertedEntries.length; idx += 1) {
      const entry = insertedEntries[idx];
      const rawReq = rawItems[idx];
      if (!rawReq) continue;
      if (
        (rawReq.serial_batch_token && rawReq.serial_start && rawReq.serial_end) ||
        (Array.isArray(rawReq.serial_numbers) && rawReq.serial_numbers.length > 0)
      ) {
        try {
          await tagProductionSerials(supabase, {
            entryId: entry.id,
            model: modelsMap[entry.model_id],
            plant: entry.plant || targetPlant,
            contractorName: entry.contractor_name || defaultContractor || 'General Assembly',
            producedDate: entry.production_date,
            batchToken: rawReq.serial_batch_token,
            startSeq: rawReq.serial_start,
            endSeq: rawReq.serial_end,
            serialNumbers: rawReq.serial_numbers,
          });
        } catch (serErr) {
          console.warn('Non-fatal production serial tag note:', serErr?.message);
        }
      }
    }

    // 7. Format clean response
    const createdEntries = insertedEntries.map((entry) => {
      const thekedar = entry.contractor_name || extractThekedar(entry) || 'General Assembly';
      const manpower = entry.manpower || extractManpower(entry) || null;
      const model = modelsMap[entry.model_id];

      return {
        ...entry,
        contractor_name: thekedar,
        thekedar_name: thekedar,
        manpower,
        display_remarks: (entry.remarks || '')
          .replace(/\[(?:Thekedar|Contractor):\s*[^\]]+\]/gi, '')
          .replace(/\[(?:Manpower|Workers|Labors|Labour):\s*[^\]]+\]/gi, '')
          .replace(/\[Plant:\s*[^\]]+\]/gi, '')
          .trim(),
        model_name: entry.cooler_models?.name || model?.name || 'Cooler',
        model_code: entry.cooler_models?.code || model?.code || 'N/A',
        employee_name: entry.employees?.name || employee.name,
      };
    });

    clearProductionCache();
    clearStockCache();

    return NextResponse.json(
      {
        success: true,
        message:
          createdEntries.length === 1
            ? `Successfully logged ${createdEntries[0].quantity} units of ${createdEntries[0].model_code}`
            : `Successfully logged ${createdEntries.length} production entries`,
        entry: createdEntries[0],
        entries: createdEntries,
        bom_deductions: bomResult.deductions,
        bom_warnings: bomResult.warnings,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error('API /api/production POST error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Internal server error while logging production' },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/production
 * Edit an entire Thekedar production sheet (add missed models, change quantities, remove models, update manpower/remarks)
 */
export async function PUT(request) {
  try {
    const auth = await authenticateRequest({
      allowedRoles: ['owner', 'admin', 'production'],
      fresh: true,
    });
    if (auth.error) return auth.error;
    const { employee, supabase: db } = auth;

    const isAdmin = employee.role === 'admin' || employee.role === 'owner';

    const body = await request.json();
    const {
      contractor_name,
      production_date,
      plant,
      manpower,
      remarks,
      entries = [],
      deleted_ids = [],
    } = body;

    const thekedarName = (contractor_name || 'General Assembly').trim();
    const targetPlant = normalizePlant(plant || employee.plant || 'E41 G2');
    const targetDate = production_date || getTodayIST();
    if (!isAdmin && employee.plant && employee.plant !== 'ALL' && normalizePlant(employee.plant) !== targetPlant) {
      return NextResponse.json(
        { success: false, error: `Unauthorized: You can only modify production for ${normalizePlant(employee.plant)} plant.` },
        { status: 403 }
      );
    }
    const cleanManpower = manpower !== undefined && manpower !== '' && !isNaN(Number(manpower))
      ? parseInt(manpower, 10)
      : null;

    if (!Array.isArray(entries) || entries.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Production sheet must have at least one cooler model entry.' },
        { status: 400 }
      );
    }

    // Validate entries
    for (let i = 0; i < entries.length; i++) {
      const item = entries[i];
      if (!item.model_id) {
        return NextResponse.json(
          { success: false, error: `Row #${i + 1}: Cooler model is required.` },
          { status: 400 }
        );
      }
      const q = Number(item.quantity);
      if (!Number.isInteger(q) || q <= 0) {
        return NextResponse.json(
          { success: false, error: `Row #${i + 1}: Quantity must be a positive whole number greater than 0.` },
          { status: 400 }
        );
      }
    }

    // Prepare remarks with tags
    let cleanRemarks = (remarks || '').trim();
    cleanRemarks = cleanRemarks
      .replace(/\[(?:Thekedar|Contractor):\s*[^\]]+\]/gi, '')
      .replace(/\[(?:Manpower|Workers|Labors|Labour):\s*[^\]]+\]/gi, '')
      .replace(/\[Plant:\s*[^\]]+\]/gi, '')
      .trim();

    let combinedRemarks = cleanRemarks;
    if (thekedarName && thekedarName !== 'General Assembly') {
      combinedRemarks = combinedRemarks ? `[Thekedar: ${thekedarName}] ${combinedRemarks}` : `[Thekedar: ${thekedarName}]`;
    }
    if (cleanManpower && cleanManpower > 0) {
      combinedRemarks = combinedRemarks ? `[Manpower: ${cleanManpower}] ${combinedRemarks}` : `[Manpower: ${cleanManpower}]`;
    }
    if (targetPlant) {
      combinedRemarks = `[Plant: ${targetPlant}] ${combinedRemarks}`.trim();
    }

    // Fetch models for validation & stock transaction notes
    const allModelIds = [...new Set(entries.map((e) => e.model_id))];
    const { data: modelsData, error: mFetchErr } = await db
      .from('cooler_models')
      .select('id, name, code, description, manufacturing_plant')
      .in('id', allModelIds);
    if (mFetchErr) {
      throw new Error('Failed to verify cooler models.');
    }
    const modelsMap = Object.fromEntries((modelsData || []).map((m) => [m.id, m]));

    for (const item of entries) {
      const m = modelsMap[item.model_id];
      if (!m) {
        return NextResponse.json(
          { success: false, error: `Cooler model ${item.model_id} not found.` },
          { status: 400 }
        );
      }
      if (isRawMaterialModel(m)) {
        return NextResponse.json(
          { success: false, error: `"${m.name}" is a raw material item and cannot be logged in production.` },
          { status: 400 }
        );
      }
      const mfgPlant = resolveModelManufacturingPlant(m);
      if (targetPlant !== ALL_PLANTS_ID && mfgPlant !== targetPlant) {
        return NextResponse.json(
          {
            success: false,
            error: `Model "${m.code}" is manufactured exclusively at "${mfgPlant}". Plant "${targetPlant}" cannot record production for it.`,
          },
          { status: 400 }
        );
      }
    }

    // Verify authorization & plant-accurate negative-stock guards for all modified/deleted existing entries
    const touchedIds = [
      ...entries.map((e) => e.id).filter(Boolean),
      ...(Array.isArray(deleted_ids) ? deleted_ids.filter(Boolean) : []),
    ];
    const existingById = new Map();
    if (touchedIds.length > 0) {
      let { data: existingRows, error: exErr } = await db
        .from('production_entries')
        .select('id, model_id, quantity, production_date, created_at, employee_id, plant, remarks')
        .in('id', touchedIds);

      if (exErr && (exErr.code === 'PGRST204' || exErr.message?.includes('plant'))) {
        const fbEx = await db
          .from('production_entries')
          .select('id, model_id, quantity, production_date, created_at, employee_id, remarks')
          .in('id', touchedIds);
        existingRows = fbEx.data;
        exErr = fbEx.error;
      }
      if (exErr) throw new Error(exErr.message || 'Failed to verify existing production entries.');
      for (const row of existingRows || []) {
        existingById.set(row.id, row);
        const rowPlant = resolveProductionEntryPlant(row, targetPlant);
        if (!isAdmin) {
          if (row.employee_id && row.employee_id !== employee.id) {
            return NextResponse.json(
              { success: false, error: 'Permission denied: You can only edit sheet entries that you personally logged.' },
              { status: 403 }
            );
          }
          if (!isEntryFromToday(row)) {
            return NextResponse.json(
              { success: false, error: 'Locked: Production entries can only be edited on the day they were created.' },
              { status: 403 }
            );
          }
          if (employee.plant && employee.plant !== 'ALL' && rowPlant !== normalizePlant(employee.plant)) {
            return NextResponse.json(
              { success: false, error: `Unauthorized: Entry belongs to ${rowPlant} plant.` },
              { status: 403 }
            );
          }
        }
      }

      // Compute net stock delta per model at targetPlant to ensure reductions/deletes don't drive plant stock < 0
      const deltaByModel = {};
      if (Array.isArray(deleted_ids)) {
        for (const delId of deleted_ids) {
          const prev = existingById.get(delId);
          if (prev) deltaByModel[prev.model_id] = (deltaByModel[prev.model_id] || 0) - Number(prev.quantity || 0);
        }
      }
      for (const item of entries) {
        const q = Number(item.quantity);
        if (item.id && existingById.has(item.id)) {
          const prev = existingById.get(item.id);
          if (prev.model_id === item.model_id) {
            deltaByModel[item.model_id] = (deltaByModel[item.model_id] || 0) + (q - Number(prev.quantity || 0));
          } else {
            deltaByModel[prev.model_id] = (deltaByModel[prev.model_id] || 0) - Number(prev.quantity || 0);
            deltaByModel[item.model_id] = (deltaByModel[item.model_id] || 0) + q;
          }
        } else if (!item.id) {
          deltaByModel[item.model_id] = (deltaByModel[item.model_id] || 0) + q;
        }
      }

      const reductions = Object.entries(deltaByModel).filter(([, d]) => d < 0);
      if (reductions.length > 0) {
        const stockMapByPlant = await fetchAggregatedStockByPlant(db, true);
        for (const [mId, netDelta] of reductions) {
          const availableAtPlant = stockMapByPlant?.[targetPlant]?.[mId] ?? 0;
          if (availableAtPlant + netDelta < 0) {
            const mCode = modelsMap[mId]?.code || 'model';
            return NextResponse.json(
              {
                success: false,
                error: `Cannot reduce/remove ${mCode} by ${Math.abs(netDelta)} units at ${targetPlant}: only ${availableAtPlant} units currently in stock (already dispatched).`,
              },
              { status: 400 }
            );
          }
        }
      }
    }

    // 1. Handle deleted rows
    if (Array.isArray(deleted_ids) && deleted_ids.length > 0) {
      await deleteProductionBomBackflush(db, deleted_ids);

      const { error: stockDelErr } = await db
        .from('stock_transactions')
        .delete()
        .in('reference_id', deleted_ids)
        .eq('transaction_type', 'production');
      if (stockDelErr) {
        throw new Error(`Failed to remove stock transactions: ${stockDelErr.message}`);
      }

      const { error: prodDelErr } = await db
        .from('production_entries')
        .delete()
        .in('id', deleted_ids);
      if (prodDelErr) {
        throw new Error(`Failed to delete production entries: ${prodDelErr.message}`);
      }
    }

    const updatedBomIds = [];
    const bomSyncEntries = [];

    // 2. Handle updates & inserts for entries
    for (const item of entries) {
      const q = Number(item.quantity);
      const model = modelsMap[item.model_id] || { code: 'Units' };
      const stockNote = `Production: +${q} units of ${model.code} at ${targetPlant} (Thekedar: ${thekedarName}${cleanManpower ? `, Manpower: ${cleanManpower}` : ''})`;

      if (item.id) {
        // UPDATE existing entry
        const updatePayload = {
          model_id: item.model_id,
          quantity: q,
          production_date: targetDate,
          remarks: combinedRemarks || null,
          contractor_name: thekedarName,
          plant: targetPlant,
          manpower: cleanManpower,
        };

        let { error: updateErr } = await db
          .from('production_entries')
          .update(updatePayload)
          .eq('id', item.id);

        if (updateErr && (updateErr.message?.includes('contractor_name') || updateErr.message?.includes('manpower') || updateErr.message?.includes('plant') || updateErr.code === 'PGRST204')) {
          delete updatePayload.contractor_name;
          delete updatePayload.manpower;
          delete updatePayload.plant;
          await db.from('production_entries').update(updatePayload).eq('id', item.id);
        }

        // Sync stock transaction for existing entry
        const { data: existingTx } = await db
          .from('stock_transactions')
          .select('id')
          .eq('reference_id', item.id)
          .eq('transaction_type', 'production')
          .maybeSingle();

        if (existingTx) {
          let txUpdate = {
            model_id: item.model_id,
            quantity: q,
            plant: targetPlant,
            notes: stockNote,
          };
          let { error: txErr } = await db.from('stock_transactions').update(txUpdate).eq('id', existingTx.id);
          if (txErr && (txErr.message?.includes('plant') || txErr.code === 'PGRST204')) {
            delete txUpdate.plant;
            txUpdate.notes = `[Plant: ${targetPlant}] ${stockNote}`;
            const fbTxUpd = await db.from('stock_transactions').update(txUpdate).eq('id', existingTx.id);
            txErr = fbTxUpd.error;
          }
          if (txErr) throw txErr;
        } else {
          let txInsert = {
            model_id: item.model_id,
            transaction_type: 'production',
            quantity: q,
            reference_id: item.id,
            employee_id: employee.id,
            plant: targetPlant,
            notes: stockNote,
          };
          let { error: txErr } = await db.from('stock_transactions').insert(txInsert);
          if (txErr && (txErr.message?.includes('plant') || txErr.code === 'PGRST204')) {
            delete txInsert.plant;
            txInsert.notes = `[Plant: ${targetPlant}] ${stockNote}`;
            const fbTxIns = await db.from('stock_transactions').insert(txInsert);
            txErr = fbTxIns.error;
          }
          if (txErr) throw txErr;
        }
        updatedBomIds.push(item.id);
        bomSyncEntries.push({ id: item.id, model_id: item.model_id, quantity: q, plant: targetPlant });
      } else {
        // INSERT new entry (e.g. missed model added to sheet)
        const insertPayload = {
          model_id: item.model_id,
          quantity: q,
          production_date: targetDate,
          remarks: combinedRemarks || null,
          employee_id: employee.id,
          contractor_name: thekedarName,
          plant: targetPlant,
          manpower: cleanManpower,
        };

        let { data: newEntry, error: insertErr } = await db
          .from('production_entries')
          .insert(insertPayload)
          .select('id')
          .single();

        if (insertErr && (insertErr.message?.includes('contractor_name') || insertErr.message?.includes('manpower') || insertErr.message?.includes('plant') || insertErr.code === 'PGRST204')) {
          delete insertPayload.contractor_name;
          delete insertPayload.manpower;
          delete insertPayload.plant;
          const retry = await db.from('production_entries').insert(insertPayload).select('id').single();
          newEntry = retry.data;
          insertErr = retry.error;
        }

        if (insertErr || !newEntry) {
          throw new Error(insertErr?.message || 'Failed to insert missed model entry');
        }

        let stockPayload = {
          model_id: item.model_id,
          transaction_type: 'production',
          quantity: q,
          reference_id: newEntry.id,
          employee_id: employee.id,
          plant: targetPlant,
          notes: stockNote,
        };

        let { error: stockErr } = await db.from('stock_transactions').insert(stockPayload);
        if (stockErr && (stockErr.message?.includes('plant') || stockErr.code === 'PGRST204')) {
          delete stockPayload.plant;
          stockPayload.notes = `[Plant: ${targetPlant}] ${stockNote}`;
          const fbStockRes = await db.from('stock_transactions').insert(stockPayload);
          stockErr = fbStockRes.error;
        }
        if (stockErr) {
          await db.from('production_entries').delete().eq('id', newEntry.id);
          throw new Error(`Failed to record stock transaction: ${stockErr.message}`);
        }
        bomSyncEntries.push({ id: newEntry.id, model_id: item.model_id, quantity: q, plant: targetPlant });
      }
    }

    if (updatedBomIds.length > 0) {
      await deleteProductionBomBackflush(db, updatedBomIds);
    }
    const putBomResult = await syncProductionBomBackflush(db, {
      entries: bomSyncEntries,
      modelsMap,
      employeeId: employee.id,
      targetPlant,
    });

    clearProductionCache();
    clearStockCache();

    return NextResponse.json({
      success: true,
      message: `Production sheet for "${thekedarName}" updated successfully!`,
      bom_deductions: putBomResult.deductions,
      bom_warnings: putBomResult.warnings,
    });
  } catch (error) {
    console.error('API /api/production PUT error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Error updating production sheet' },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/production
 * Edit production entry (Quantity, Model, Thekedar, Remarks) or Batch Thekedar reassign.
 * Permissions:
 *   - Admin: Can edit any entry anytime, or batch reassign Thekedars.
 *   - Production Employee: Can ONLY edit entries they personally logged, and ONLY on the date they were added (today).
 */
export async function PATCH(request) {
  try {
    const auth = await authenticateRequest({
      allowedRoles: ['owner', 'admin', 'production'],
      fresh: true,
    });
    if (auth.error) return auth.error;
    const { employee, supabase: db } = auth;

    const isAdmin = employee.role === 'admin' || employee.role === 'owner';
    const isProduction = employee.role === 'production';

    const body = await request.json();
    const { id, ids, contractor_name, model_id, quantity, production_date, remarks, manpower } = body;

    // CASE A: Admin Batch Contractor Update
    if (ids && Array.isArray(ids) && ids.length > 0) {
      if (!isAdmin) {
        return NextResponse.json(
          { success: false, error: 'Forbidden. Only Admins can batch update Thekedars.' },
          { status: 403 }
        );
      }
      const cleanContractor = (contractor_name || '').trim();
      if (!cleanContractor) {
        return NextResponse.json({ success: false, error: 'Contractor name cannot be empty.' }, { status: 400 });
      }

      let { data: updated, error: updateErr } = await db
        .from('production_entries')
        .update({ contractor_name: cleanContractor })
        .in('id', ids)
        .select('id, production_date, quantity, remarks, contractor_name');

      if (updateErr) {
        const { data: prevRows } = await db
          .from('production_entries')
          .select('id, remarks')
          .in('id', ids);
        const updatedFallback = [];
        for (const r of prevRows || []) {
          const stripped = String(r.remarks || '')
            .replace(/\[(?:Thekedar|Contractor):\s*[^\]]+\]/gi, '')
            .trim();
          const nextRem = stripped ? `[Thekedar: ${cleanContractor}] ${stripped}` : `[Thekedar: ${cleanContractor}]`;
          const { data: uRow, error: fbErr } = await db
            .from('production_entries')
            .update({ remarks: nextRem })
            .eq('id', r.id)
            .select('id, production_date, quantity, remarks')
            .single();
          if (fbErr) throw fbErr;
          if (uRow) updatedFallback.push(uRow);
        }
        updated = updatedFallback;
      }

      clearProductionCache();
      clearStockCache();

      return NextResponse.json({
        success: true,
        message: `Updated ${ids.length} entry/entries to Thekedar "${cleanContractor}".`,
        data: updated,
      });
    }

    // CASE B: Single Entry Update
    if (!id) {
      return NextResponse.json({ success: false, error: 'Production entry ID is required.' }, { status: 400 });
    }

    // Fetch the existing production entry to verify ownership, plant, and creation date
    let { data: targetEntry, error: fetchErr } = await db
      .from('production_entries')
      .select('id, model_id, quantity, production_date, remarks, employee_id, created_at, contractor_name, manpower, plant')
      .eq('id', id)
      .single();

    if (fetchErr && (fetchErr.code === 'PGRST204' || fetchErr.message?.includes('plant') || fetchErr.message?.includes('manpower'))) {
      const fbFetch = await db
        .from('production_entries')
        .select('id, model_id, quantity, production_date, remarks, employee_id, created_at, contractor_name')
        .eq('id', id)
        .single();
      targetEntry = fbFetch.data;
      fetchErr = fbFetch.error;
    }

    if (fetchErr || !targetEntry) {
      return NextResponse.json({ success: false, error: 'Production entry not found.' }, { status: 404 });
    }
    const entryPlant = resolveProductionEntryPlant(targetEntry, employee.plant || 'E41 G2');

    // Strict Permissions:
    // Plant-bound staff cannot edit entries from another plant
    if (!isAdmin && employee.plant && employee.plant !== ALL_PLANTS_ID && normalizePlant(employee.plant) !== entryPlant) {
      return NextResponse.json(
        { success: false, error: `Forbidden: This entry belongs to ${entryPlant} plant.` },
        { status: 403 }
      );
    }
    // If not Admin, user MUST be the employee who logged it, AND entry MUST be from today!
    if (!isAdmin) {
      if (targetEntry.employee_id && targetEntry.employee_id !== employee.id) {
        return NextResponse.json(
          {
            success: false,
            error: 'Permission denied. You can only edit production entries that you personally logged.',
          },
          { status: 403 }
        );
      }

      if (!isEntryFromToday(targetEntry)) {
        return NextResponse.json(
          {
            success: false,
            error: 'Locked: Production entries can only be edited on the day they were created.',
          },
          { status: 403 }
        );
      }
    }

    // Prepare update payload
    const updatePayload = {};
    let newQuantity = targetEntry.quantity;
    let newModelId = targetEntry.model_id;
    let newContractor = targetEntry.contractor_name || extractThekedar(targetEntry);
    let newManpower = targetEntry.manpower !== undefined ? targetEntry.manpower : extractManpower(targetEntry);

    if (quantity !== undefined) {
      const q = Number(quantity);
      if (!Number.isInteger(q) || q <= 0) {
        return NextResponse.json(
          { success: false, error: 'Quantity must be a positive whole number greater than 0.' },
          { status: 400 }
        );
      }

      // Plant-accurate negative stock guard: if reducing quantity, verify plant stock doesn't fall below zero
      if (q < targetEntry.quantity) {
        const reduction = targetEntry.quantity - q;
        const available = await getPlantStockForModel(db, targetEntry.model_id, entryPlant);
        if (available < reduction) {
          return NextResponse.json(
            {
              success: false,
              error: `Cannot reduce quantity by ${reduction} units at ${entryPlant}. Current plant stock is only ${available} units (some units may have already been dispatched).`,
            },
            { status: 400 }
          );
        }
      }

      updatePayload.quantity = q;
      newQuantity = q;
    }

    if (model_id !== undefined && model_id !== targetEntry.model_id) {
      const { data: modelData, error: modelErr } = await db
        .from('cooler_models')
        .select('id, name, code, is_active, description, manufacturing_plant')
        .eq('id', model_id)
        .single();
      if (modelErr || !modelData) {
        return NextResponse.json({ success: false, error: 'Selected cooler model not found.' }, { status: 400 });
      }
      if (!modelData.is_active || isRawMaterialModel(modelData)) {
        return NextResponse.json(
          { success: false, error: `Model "${modelData.name}" is inactive or not a valid production model.` },
          { status: 400 }
        );
      }
      const newModelPlant = resolveModelManufacturingPlant(modelData);
      if (newModelPlant !== entryPlant) {
        return NextResponse.json(
          {
            success: false,
            error: `Model "${modelData.code}" belongs to ${newModelPlant} plant and cannot be assigned to a ${entryPlant} entry.`,
          },
          { status: 400 }
        );
      }

      // Plant-accurate negative stock guard: verify current stock of original model at entryPlant
      const origAvailable = await getPlantStockForModel(db, targetEntry.model_id, entryPlant);
      if (origAvailable < targetEntry.quantity) {
        return NextResponse.json(
          {
            success: false,
            error: `Cannot change model. Current stock at ${entryPlant} for original model is only ${origAvailable} units, which is less than the entry's ${targetEntry.quantity} units (some units were already dispatched).`,
          },
          { status: 400 }
        );
      }

      updatePayload.model_id = model_id;
      newModelId = model_id;
    }

    if (contractor_name !== undefined) {
      const clean = contractor_name.trim();
      if (clean) {
        updatePayload.contractor_name = clean;
        newContractor = clean;
      }
    }

    if (production_date !== undefined && production_date !== null && String(production_date).trim() !== '') {
      const cleanDate = String(production_date).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
        return NextResponse.json(
          { success: false, error: 'Invalid production date format. Expected YYYY-MM-DD.' },
          { status: 400 }
        );
      }
      updatePayload.production_date = cleanDate;
    }

    if (manpower !== undefined) {
      if (manpower === '' || manpower === null) {
        updatePayload.manpower = null;
        newManpower = null;
      } else {
        const mp = Number(manpower);
        if (!isNaN(mp) && mp > 0) {
          updatePayload.manpower = parseInt(mp, 10);
          newManpower = parseInt(mp, 10);
        }
      }
    }

    // Format remarks to retain Plant, Thekedar & Manpower tags for backward compatibility
    let cleanRemarks = remarks !== undefined ? (remarks || '').trim() : (targetEntry.remarks || '');
    cleanRemarks = cleanRemarks
      .replace(/\[(?:Thekedar|Contractor):\s*[^\]]+\]/gi, '')
      .replace(/\[(?:Manpower|Workers|Labors|Labour):\s*[^\]]+\]/gi, '')
      .replace(/\[Plant:\s*[^\]]+\]/gi, '')
      .trim();
    if (newContractor && newContractor !== 'General Assembly') {
      cleanRemarks = cleanRemarks ? `[Thekedar: ${newContractor}] ${cleanRemarks}` : `[Thekedar: ${newContractor}]`;
    }
    if (newManpower && newManpower > 0) {
      cleanRemarks = cleanRemarks ? `[Manpower: ${newManpower}] ${cleanRemarks}` : `[Manpower: ${newManpower}]`;
    }
    if (entryPlant) {
      cleanRemarks = `[Plant: ${entryPlant}] ${cleanRemarks}`.trim();
    }
    updatePayload.remarks = cleanRemarks || null;

    // 1. Update production_entries
    const selectFields = `
      id,
      quantity,
      production_date,
      remarks,
      created_at,
      model_id,
      employee_id,
      cooler_models (id, name, code),
      employees (id, name)
    `;

    let { data: updatedEntry, error: updateErr } = await db
      .from('production_entries')
      .update(updatePayload)
      .eq('id', id)
      .select(selectFields)
      .single();

    if (updateErr && (updateErr.message?.includes('contractor_name') || updateErr.message?.includes('manpower') || updateErr.code === 'PGRST204')) {
      delete updatePayload.contractor_name;
      delete updatePayload.manpower;
      const retry = await db
        .from('production_entries')
        .update(updatePayload)
        .eq('id', id)
        .select(selectFields)
        .single();
      updatedEntry = retry.data;
      updateErr = retry.error;
    }

    if (updateErr || !updatedEntry) {
      throw new Error(updateErr?.message || 'Failed to update production entry');
    }

    // 2. Synchronize stock_transactions to keep inventory ledger exact (with plant attribution)
    const modelCode = updatedEntry.cooler_models?.code || 'Units';
    const stockNote = `Production: +${newQuantity} units of ${modelCode} at ${entryPlant} (Thekedar: ${newContractor}${newManpower ? `, Manpower: ${newManpower}` : ''})`;

    const { data: existingTx } = await db
      .from('stock_transactions')
      .select('id')
      .eq('reference_id', id)
      .eq('transaction_type', 'production')
      .maybeSingle();

    if (existingTx) {
      let txPatch = { model_id: newModelId, quantity: newQuantity, plant: entryPlant, notes: stockNote };
      let { error: txErr } = await db.from('stock_transactions').update(txPatch).eq('id', existingTx.id);
      if (txErr && (txErr.message?.includes('plant') || txErr.code === 'PGRST204')) {
        delete txPatch.plant;
        txPatch.notes = `[Plant: ${entryPlant}] ${stockNote}`;
        const fbTx = await db.from('stock_transactions').update(txPatch).eq('id', existingTx.id);
        txErr = fbTx.error;
      }
      if (txErr) throw txErr;
    } else {
      let txIns = {
        model_id: newModelId,
        transaction_type: 'production',
        quantity: newQuantity,
        reference_id: id,
        employee_id: employee.id,
        plant: entryPlant,
        notes: stockNote,
      };
      let { error: txErr } = await db.from('stock_transactions').insert(txIns);
      if (txErr && (txErr.message?.includes('plant') || txErr.code === 'PGRST204')) {
        delete txIns.plant;
        txIns.notes = `[Plant: ${entryPlant}] ${stockNote}`;
        const fbTx = await db.from('stock_transactions').insert(txIns);
        txErr = fbTx.error;
      }
      if (txErr) throw txErr;
    }

    // 3. Re-sync BOM material backflush if model or quantity changed
    let patchBomResult = { deductions: [], warnings: [] };
    if (newQuantity !== targetEntry.quantity || newModelId !== targetEntry.model_id) {
      await deleteProductionBomBackflush(db, [id]);
      let { data: patchModelRow } = await db
        .from('cooler_models')
        .select('id, name, code, description, manufacturing_plant')
        .eq('id', newModelId)
        .maybeSingle();
      if (!patchModelRow) {
        const fbPatchModel = await db
          .from('cooler_models')
          .select('id, name, code, description')
          .eq('id', newModelId)
          .maybeSingle();
        patchModelRow = fbPatchModel.data;
      }
      if (patchModelRow) {
        patchBomResult = await syncProductionBomBackflush(db, {
          entries: [{ id, model_id: newModelId, quantity: newQuantity, plant: entryPlant }],
          modelsMap: { [newModelId]: patchModelRow },
          employeeId: employee.id,
          targetPlant: entryPlant,
        });
      }
    }

    clearProductionCache();
    clearStockCache();

    return NextResponse.json({
      success: true,
      message: `Production entry updated successfully (+${newQuantity} units).`,
      bom_deductions: patchBomResult.deductions,
      bom_warnings: patchBomResult.warnings,
      entry: {
        ...updatedEntry,
        contractor_name: newContractor,
        thekedar_name: newContractor,
        manpower: newManpower,
        model_name: updatedEntry.cooler_models?.name || 'Cooler Model',
        model_code: updatedEntry.cooler_models?.code || 'N/A',
        employee_name: updatedEntry.employees?.name || employee.name,
      },
    });
  } catch (error) {
    console.error('API /api/production PATCH error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Error updating production entry' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/production
 * Delete a production entry and reverse its stock transaction.
 * Permissions:
 *   - Admin: Can delete any entry anytime.
 *   - Production Employee: Can ONLY delete entries they personally logged, and ONLY on the date they were added (today).
 */
export async function DELETE(request) {
  try {
    const auth = await authenticateRequest({
      allowedRoles: ['owner', 'admin', 'production'],
      fresh: true,
    });
    if (auth.error) return auth.error;
    const { employee, supabase: db } = auth;

    const isAdmin = employee.role === 'admin' || employee.role === 'owner';
    const isProduction = employee.role === 'production';

    // Get entry ID from URL search params or request body
    const { searchParams } = new URL(request.url);
    let id = searchParams.get('id');
    if (!id) {
      try {
        const body = await request.json();
        id = body?.id;
      } catch (e) {}
    }

    if (!id) {
      return NextResponse.json({ success: false, error: 'Production entry ID is required.' }, { status: 400 });
    }

    // Fetch existing entry to check ownership, plant, and creation date
    let { data: targetEntry, error: fetchErr } = await db
      .from('production_entries')
      .select('id, quantity, production_date, employee_id, created_at, model_id, plant, remarks, cooler_models(code, name)')
      .eq('id', id)
      .single();

    if (fetchErr && (fetchErr.code === 'PGRST204' || fetchErr.message?.includes('plant'))) {
      const fbDelFetch = await db
        .from('production_entries')
        .select('id, quantity, production_date, employee_id, created_at, model_id, remarks, cooler_models(code, name)')
        .eq('id', id)
        .single();
      targetEntry = fbDelFetch.data;
      fetchErr = fbDelFetch.error;
    }

    if (fetchErr || !targetEntry) {
      return NextResponse.json({ success: false, error: 'Production entry not found.' }, { status: 404 });
    }
    const delEntryPlant = resolveProductionEntryPlant(targetEntry, employee.plant || 'E41 G2');

    if (!isAdmin && employee.plant && employee.plant !== ALL_PLANTS_ID && normalizePlant(employee.plant) !== delEntryPlant) {
      return NextResponse.json(
        { success: false, error: `Forbidden: This entry belongs to ${delEntryPlant} plant.` },
        { status: 403 }
      );
    }

    // Strict Permissions:
    // If not Admin, user MUST be the employee who logged it, AND entry MUST be from today!
    if (!isAdmin) {
      if (targetEntry.employee_id && targetEntry.employee_id !== employee.id) {
        return NextResponse.json(
          {
            success: false,
            error: 'Permission denied. You can only delete production entries that you personally logged.',
          },
          { status: 403 }
        );
      }

      if (!isEntryFromToday(targetEntry)) {
        return NextResponse.json(
          {
            success: false,
            error: 'Locked: Production entries can only be deleted on the day they were created.',
          },
          { status: 403 }
        );
      }
    }

    // Plant-accurate negative stock guard: verify plant available stock does not drop below zero
    const available = await getPlantStockForModel(db, targetEntry.model_id, delEntryPlant);
    if (available < targetEntry.quantity) {
      return NextResponse.json(
        {
          success: false,
          error: `Cannot delete entry: only ${available} units available at ${delEntryPlant}, but this entry added ${targetEntry.quantity} units. Some units have already been dispatched.`,
        },
        { status: 400 }
      );
    }

    // 1. Delete associated stock transactions (production + BOM backflush) first
    await deleteProductionBomBackflush(db, [id]);

    const { error: stockDelErr } = await db
      .from('stock_transactions')
      .delete()
      .eq('reference_id', id)
      .eq('transaction_type', 'production');

    if (stockDelErr) {
      throw new Error(`Failed to remove stock transaction before deleting entry: ${stockDelErr.message}`);
    }

    // 2. Delete production entry
    const { error: delErr } = await db
      .from('production_entries')
      .delete()
      .eq('id', id);

    if (delErr) {
      throw new Error(delErr.message || 'Failed to delete production entry');
    }

    clearProductionCache();
    clearStockCache();

    const modelLabel = targetEntry.cooler_models?.code || 'Cooler';
    return NextResponse.json({
      success: true,
      message: `Deleted production entry of ${targetEntry.quantity} units (${modelLabel}) and updated stock ledger.`,
      deletedId: id,
    });
  } catch (error) {
    console.error('API /api/production DELETE error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Error deleting production entry' },
      { status: 500 }
    );
  }
}


