import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import {
  normalizePlant,
  resolveModelManufacturingPlant,
  formatModelDescription,
  extractPadsPerSilli,
  extractModelBom,
  resolveBaseModelFamily,
  isModelManufacturableAtPlant,
  isModelVisibleInPlantStock,
  isRawMaterialModel,
  buildBrandPrefixedQrData,
  normalizeBrandQrData,
  DEFAULT_PLANT_ID,
  ALL_PLANTS_ID,
} from '@/lib/plants';
import { createAdminSupabase } from '@/lib/supabase-server';
import { clearStockCache } from '@/app/api/stock/route';
import { getCached, setCached, invalidateCache } from '@/lib/serverCache';
import { fetchAggregatedStockByPlant } from '@/lib/stockQuery';

export const dynamic = 'force-dynamic';

const MODELS_CACHE_TTL = 60 * 1000;

export function clearModelsCache() {
  invalidateCache('models_', 'stock_', 'dashboard_', 'reports_', 'prod_', 'agg_stock_');
}

/**
 * GET /api/models
 * List cooler models with their current stock from current_stock view
 * Query params:
 * - active_only (boolean, default: true)
 * - for_plant (string, e.g. 'E41 G2', 'D4', 'C116', 'ALL')
 * - view ('production' | 'stock' | 'all')
 */
export async function GET(request) {
  try {
    const auth = await authenticateRequest();
    if (auth.error) return auth.error;
    const { supabase } = auth;
    const { searchParams } = new URL(request.url);
    const activeOnlyParam = searchParams.get('active_only');
    const activeOnly = activeOnlyParam !== 'false';
    const forPlant = searchParams.get('for_plant') || '';
    const view = searchParams.get('view') || '';
    const forceRefresh = searchParams.get('refresh') === 'true';

    const cacheKey = `models_${activeOnly}_${forPlant}_${view}`;
    if (!forceRefresh) {
      const cached = getCached(cacheKey);
      if (cached) {
        return NextResponse.json(cached, {
          headers: { 'X-Cache': 'HIT' },
        });
      }
    }

    // 1. Fetch cooler models (dual-mode: native manufacturing_plant column with fallback)
    let models = [];
    let queryWithPlant = supabase
      .from('cooler_models')
      .select('id, name, code, description, qr_data, is_active, created_at, updated_at, manufacturing_plant')
      .order('code', { ascending: true });

    if (activeOnly) {
      queryWithPlant = queryWithPlant.eq('is_active', true);
    }

    const needStock = view !== 'production' && view !== 'catalog';
    const normalizedForPlant = forPlant && forPlant !== ALL_PLANTS_ID ? normalizePlant(forPlant) : null;

    const [modelsQueryRes, aggregatedStock] = await Promise.all([
      queryWithPlant,
      needStock ? fetchAggregatedStockByPlant(supabase, forceRefresh) : Promise.resolve(null),
    ]);

    const { data: dataWithPlant, error: errorWithPlant } = modelsQueryRes;

    if (errorWithPlant && (errorWithPlant.code === 'PGRST204' || errorWithPlant.message?.includes('manufacturing_plant'))) {
      let fallbackQuery = supabase
        .from('cooler_models')
        .select('id, name, code, description, qr_data, is_active, created_at, updated_at')
        .order('code', { ascending: true });

      if (activeOnly) {
        fallbackQuery = fallbackQuery.eq('is_active', true);
      }
      const { data: fallbackData, error: fallbackError } = await fallbackQuery;
      if (fallbackError) throw fallbackError;
      models = fallbackData || [];
    } else if (errorWithPlant) {
      throw errorWithPlant;
    } else {
      models = dataWithPlant || [];
    }

    // 2. Select plant-specific or consolidated stock map
    let stockMap = {};
    if (needStock && aggregatedStock) {
      stockMap = normalizedForPlant
        ? (aggregatedStock[normalizedForPlant] || {})
        : (aggregatedStock.total || {});
    }

    // 3. Exclude raw materials and attach normalized manufacturing_plant & plant-specific stock
    let modelsWithStock = (models || []).filter((m) => !isRawMaterialModel(m)).map((m) => {
      const resolvedPlant = resolveModelManufacturingPlant(m);
      return {
        ...m,
        qr_data: normalizeBrandQrData(m),
        manufacturing_plant: resolvedPlant,
        pads_per_silli: extractPadsPerSilli(m),
        bom_items: resolvedPlant === 'F37' ? [] : extractModelBom(m),
        current_stock: stockMap[m.id] ?? 0,
      };
    });

    // 4. Apply plant filtering based on user perspective:
    if (normalizedForPlant) {
      if (view === 'production') {
        // Can only assemble/manufacture models assigned to this plant
        modelsWithStock = modelsWithStock.filter((m) => isModelManufacturableAtPlant(m, normalizedForPlant));
      } else if (view === 'dispatch') {
        if (normalizedForPlant === 'D4') {
          // Keep all cooler models for D4, excluding independent F37 honeycomb models
          modelsWithStock = modelsWithStock.filter((m) => m.manufacturing_plant !== 'F37');
        } else {
          modelsWithStock = modelsWithStock.filter(
            (m) => m.manufacturing_plant === normalizedForPlant || (normalizedForPlant !== 'F37' && m.manufacturing_plant !== 'F37' && (stockMap[m.id] || 0) > 0)
          );
        }
      } else if (view === 'stock') {
        modelsWithStock = modelsWithStock.filter((m) =>
          isModelVisibleInPlantStock(m, normalizedForPlant, stockMap[m.id])
        );
      } else {
        if (normalizedForPlant === 'D4') {
          // D4 hub shows all cooler models with D4 stock (excludes F37)
          modelsWithStock = modelsWithStock.filter((m) => m.manufacturing_plant !== 'F37');
        } else {
          modelsWithStock = modelsWithStock.filter(
            (m) => m.manufacturing_plant === normalizedForPlant || (normalizedForPlant !== 'F37' && m.manufacturing_plant !== 'F37' && (stockMap[m.id] || 0) > 0)
          );
        }
      }
    } else {
      // ALL_PLANTS_ID / consolidated view excludes independent F37 plant
      modelsWithStock = modelsWithStock.filter((m) => m.manufacturing_plant !== 'F37');
    }

    const resultPayload = {
      success: true,
      models: modelsWithStock,
      total: modelsWithStock.length,
    };

    setCached(cacheKey, resultPayload, MODELS_CACHE_TTL);

    return NextResponse.json(resultPayload);
  } catch (error) {
    console.error('API /api/models GET error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to fetch cooler models' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/models
 * Create a new cooler model
 * Body: { name, code, description, qr_data, manufacturing_plant }
 * Required role: admin or owner
 */
export async function POST(request) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['admin', 'owner', 'production'] });
    if (auth.error) return auth.error;
    const { supabase } = auth;

    const body = await request.json();
    const { name, code, description, qr_data, manufacturing_plant, pads_per_silli } = body;

    const trimmedName = typeof name === 'string' ? name.trim() : '';
    const trimmedCode = typeof code === 'string' ? code.trim().toUpperCase() : '';
    let trimmedQr = typeof qr_data === 'string' ? qr_data.trim() : '';

    // Auto-generate brand-aware QR data if omitted (JOSPO-... only for Jospo models)
    if (!trimmedQr && (trimmedCode || trimmedName)) {
      trimmedQr = buildBrandPrefixedQrData({ name: trimmedName, code: trimmedCode });
    }

    const userPlant = auth.employee?.plant ? normalizePlant(auth.employee.plant) : null;
    const isAdminOrOwner = auth.employee?.role === 'admin' || auth.employee?.role === 'owner' || auth.employee?.is_owner === true;
    let assignedPlant = normalizePlant(manufacturing_plant || userPlant || DEFAULT_PLANT_ID);
    if (!isAdminOrOwner && userPlant && userPlant !== ALL_PLANTS_ID) {
      // Production staff can only create models for their own assigned plant
      assignedPlant = userPlant;
    } else if (assignedPlant === ALL_PLANTS_ID) {
      assignedPlant = userPlant && userPlant !== ALL_PLANTS_ID ? userPlant : DEFAULT_PLANT_ID;
    }
    const parsedPadsPerSilli =
      pads_per_silli !== undefined && pads_per_silli !== null && Number(pads_per_silli) > 0
        ? Number(pads_per_silli)
        : null;

    // Auto-inherit BOM from a matching base physical model (different brand, same model spec & plant) if not explicitly supplied
    let effectiveBomItems = assignedPlant === 'F37' ? [] : (Array.isArray(body.bom_items) ? body.bom_items : undefined);
    let inheritedBomFrom = null;
    if (effectiveBomItems === undefined && body.auto_inherit_bom !== false && assignedPlant !== 'F37') {
      try {
        const copySourceId = body.copy_bom_from_model_id || null;
        let { data: samePlantModels, error: sibErr } = await supabase
          .from('cooler_models')
          .select('id, name, code, qr_data, description, manufacturing_plant, is_active')
          .eq('is_active', true);

        if (sibErr && (sibErr.code === 'PGRST204' || sibErr.message?.includes('manufacturing_plant'))) {
          const fbSib = await supabase
            .from('cooler_models')
            .select('id, name, code, qr_data, description, is_active')
            .eq('is_active', true);
          samePlantModels = fbSib.data;
        }

        const targetFamilyKey = resolveBaseModelFamily({
          name: trimmedName,
          code: trimmedCode,
          qr_data: trimmedQr,
        }).baseKey;

        const eligibleSiblings = (samePlantModels || []).filter(
          (m) =>
            !isRawMaterialModel(m) &&
            resolveModelManufacturingPlant(m, DEFAULT_PLANT_ID) === assignedPlant &&
            extractModelBom(m).length > 0
        );

        const sourceModel = copySourceId
          ? eligibleSiblings.find((m) => m.id === copySourceId)
          : eligibleSiblings.find((m) => resolveBaseModelFamily(m).baseKey === targetFamilyKey);

        if (sourceModel) {
          effectiveBomItems = extractModelBom(sourceModel);
          inheritedBomFrom = sourceModel.code || sourceModel.name;
        }
      } catch (e) {
        // Non-blocking BOM auto-inheritance fallback
      }
    }

    const formattedDesc = formatModelDescription(
      description || '',
      assignedPlant,
      parsedPadsPerSilli,
      effectiveBomItems
    );

    if (!trimmedName) {
      return NextResponse.json(
        { success: false, error: 'Model Name is required.' },
        { status: 400 }
      );
    }

    if (!trimmedCode) {
      return NextResponse.json(
        { success: false, error: 'Model Code is required.' },
        { status: 400 }
      );
    }

    if (!trimmedQr) {
      return NextResponse.json(
        { success: false, error: 'QR Data is required.' },
        { status: 400 }
      );
    }

    // Check code uniqueness
    const { data: existingCode } = await supabase
      .from('cooler_models')
      .select('id, code')
      .ilike('code', trimmedCode)
      .maybeSingle();

    if (existingCode) {
      return NextResponse.json(
        { success: false, error: `Model code "${trimmedCode}" already exists.` },
        { status: 400 }
      );
    }

    // Check QR data uniqueness
    let { data: existingQR } = await supabase
      .from('cooler_models')
      .select('id, qr_data')
      .eq('qr_data', trimmedQr)
      .maybeSingle();

    if (existingQR) {
      // If QR was auto-generated, append random 4-digit number to avoid conflict
      if (!qr_data || !qr_data.trim()) {
        trimmedQr = `${trimmedQr}-${Math.floor(1000 + Math.random() * 9000)}`;
      } else {
        return NextResponse.json(
          { success: false, error: `QR data "${trimmedQr}" is already in use by another model.` },
          { status: 400 }
        );
      }
    }

    // Insert new cooler model (try with manufacturing_plant column, fallback to description tag)
    let newModel = null;
    let insertRes = await supabase
      .from('cooler_models')
      .insert({
        name: trimmedName,
        code: trimmedCode,
        description: formattedDesc,
        qr_data: trimmedQr,
        manufacturing_plant: assignedPlant,
        is_active: true,
      })
      .select()
      .single();

    if (insertRes.error && (insertRes.error.code === 'PGRST204' || insertRes.error.message?.includes('manufacturing_plant'))) {
      const fallbackInsert = await supabase
        .from('cooler_models')
        .insert({
          name: trimmedName,
          code: trimmedCode,
          description: formattedDesc,
          qr_data: trimmedQr,
          is_active: true,
        })
        .select()
        .single();
      if (fallbackInsert.error) throw fallbackInsert.error;
      newModel = fallbackInsert.data;
    } else if (insertRes.error) {
      throw insertRes.error;
    } else {
      newModel = insertRes.data;
    }

    clearModelsCache();

    return NextResponse.json(
      {
        success: true,
        message: inheritedBomFrom
          ? `Model ${trimmedCode} created (${assignedPlant}) & auto-linked BOM from ${inheritedBomFrom}.`
          : `Model ${trimmedCode} created successfully (Assigned to ${assignedPlant}).`,
        inherited_bom_from: inheritedBomFrom,
        model: {
          ...newModel,
          manufacturing_plant: assignedPlant,
          pads_per_silli: extractPadsPerSilli(newModel),
          bom_items: extractModelBom(newModel),
          current_stock: 0,
        },
      },
      { status: 201 }
    );
  } catch (error) {
    console.error('API /api/models POST error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Internal server error while creating model' },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/models
 * Update model status or details
 * Body: { id, is_active, name, description, code, qr_data, manufacturing_plant }
 * Required role: admin or owner
 */
export async function PATCH(request) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['admin', 'owner'] });
    if (auth.error) return auth.error;
    const { supabase } = auth;
    const adminDb = createAdminSupabase() || supabase;

    const body = await request.json();
    const { id, is_active, name, description, code, qr_data, manufacturing_plant, pads_per_silli } = body;

    if (!id) {
      return NextResponse.json(
        { success: false, error: 'Model id is required' },
        { status: 400 }
      );
    }

    const { data: existingModel, error: existingErr } = await adminDb
      .from('cooler_models')
      .select('id, name, code, description, manufacturing_plant')
      .eq('id', id)
      .maybeSingle();

    if (existingErr) throw existingErr;
    if (!existingModel) {
      return NextResponse.json(
        { success: false, error: 'Cooler model not found.' },
        { status: 404 }
      );
    }
    if (isRawMaterialModel(existingModel)) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: F37 Raw Material items must be updated via /api/raw-materials.' },
        { status: 403 }
      );
    }

    const updatePayload = {
      updated_at: new Date().toISOString(),
    };

    if (typeof is_active === 'boolean') {
      updatePayload.is_active = is_active;
    }
    if (typeof name === 'string' && name.trim()) {
      updatePayload.name = name.trim();
    }

    const cleanCode = typeof code === 'string' && code.trim() ? code.trim().toUpperCase() : null;
    const cleanQR = typeof qr_data === 'string' && qr_data.trim() ? qr_data.trim() : null;

    // Parallel case-insensitive uniqueness checks (1 round-trip instead of 2)
    const [codeCheck, qrCheck] = await Promise.all([
      cleanCode
        ? adminDb.from('cooler_models').select('id').ilike('code', cleanCode).neq('id', id).maybeSingle()
        : Promise.resolve({ data: null }),
      cleanQR
        ? adminDb.from('cooler_models').select('id').eq('qr_data', cleanQR).neq('id', id).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

    if (codeCheck.data) {
      return NextResponse.json(
        { success: false, error: `Model code "${cleanCode}" is already in use.` },
        { status: 400 }
      );
    }
    if (qrCheck.data) {
      return NextResponse.json(
        { success: false, error: `QR data "${cleanQR}" is already assigned to another model.` },
        { status: 400 }
      );
    }

    if (cleanCode) updatePayload.code = cleanCode;
    if (cleanQR) updatePayload.qr_data = cleanQR;

    const currentPlant = resolveModelManufacturingPlant(existingModel);
    let assignedPlant = null;
    if (typeof manufacturing_plant === 'string' && manufacturing_plant.trim()) {
      const normalized = normalizePlant(manufacturing_plant);
      assignedPlant = normalized === ALL_PLANTS_ID ? currentPlant : normalized;
      updatePayload.manufacturing_plant = assignedPlant;
    }

    const parsedPadsPerSilli =
      pads_per_silli !== undefined && pads_per_silli !== null && Number(pads_per_silli) > 0
        ? Number(pads_per_silli)
        : null;

    if (typeof description !== 'undefined' || assignedPlant || parsedPadsPerSilli !== null || Array.isArray(body.bom_items)) {
      const baseDesc = typeof description !== 'undefined' ? (description || '') : (existingModel.description || '');
      const plantForTag = assignedPlant || currentPlant;
      const padsForTag = parsedPadsPerSilli !== null ? parsedPadsPerSilli : extractPadsPerSilli(existingModel);
      const nextBom = plantForTag === 'F37' ? [] : (Array.isArray(body.bom_items) ? body.bom_items : undefined);
      updatePayload.description = formatModelDescription(
        baseDesc,
        plantForTag,
        plantForTag === 'F37' || parsedPadsPerSilli !== null ? padsForTag : null,
        nextBom
      );
    }

    let updatedModel = null;
    let updateRes = await adminDb
      .from('cooler_models')
      .update(updatePayload)
      .eq('id', id)
      .select()
      .single();

    if (updateRes.error && (updateRes.error.code === 'PGRST204' || updateRes.error.message?.includes('manufacturing_plant'))) {
      delete updatePayload.manufacturing_plant;
      const fallbackUpdate = await adminDb
        .from('cooler_models')
        .update(updatePayload)
        .eq('id', id)
        .select()
        .single();
      if (fallbackUpdate.error) throw fallbackUpdate.error;
      updatedModel = fallbackUpdate.data;
    } else if (updateRes.error) {
      throw updateRes.error;
    } else {
      updatedModel = updateRes.data;
    }

    clearModelsCache();

    return NextResponse.json({
      success: true,
      model: {
        ...updatedModel,
        manufacturing_plant: resolveModelManufacturingPlant(updatedModel),
        pads_per_silli: extractPadsPerSilli(updatedModel),
        bom_items: extractModelBom(updatedModel),
      },
    });
  } catch (error) {
    console.error('API /api/models PATCH error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to update model' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/models
 * Permanently delete a cooler model
 * Body or query params: { id, force }
 * Required role: admin, owner, or production
 */
export async function DELETE(request) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['admin', 'owner'] });
    if (auth.error) return auth.error;
    const { supabase } = auth;
    const adminDb = createAdminSupabase() || supabase;

    let id = null;
    let force = false;

    try {
      const body = await request.json();
      if (body) {
        id = body.id;
        force = !!body.force;
      }
    } catch {
      // Body empty or not JSON, check URL search params
    }

    if (!id) {
      const { searchParams } = new URL(request.url);
      id = searchParams.get('id');
      force = searchParams.get('force') === 'true' || force;
    }

    if (!id) {
      return NextResponse.json(
        { success: false, error: 'Model id is required' },
        { status: 400 }
      );
    }

    // 1. Fetch model & referencing foreign key counts in parallel (1 round-trip)
    const [modelRes, prodRes, dispRes, stockRes] = await Promise.all([
      adminDb.from('cooler_models').select('id, name, code, manufacturing_plant, description').eq('id', id).maybeSingle(),
      adminDb.from('production_entries').select('id', { count: 'exact', head: true }).eq('model_id', id),
      adminDb.from('dispatch_items').select('id', { count: 'exact', head: true }).eq('model_id', id),
      adminDb.from('stock_transactions').select('id', { count: 'exact', head: true }).eq('model_id', id),
    ]);

    if (modelRes.error) {
      throw modelRes.error;
    }

    const model = modelRes.data;
    if (!model) {
      return NextResponse.json(
        { success: false, error: 'Cooler model not found or already deleted.' },
        { status: 404 }
      );
    }
    if (isRawMaterialModel(model)) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: F37 Raw Material items must be deleted via /api/raw-materials.' },
        { status: 403 }
      );
    }

    const prodCount = prodRes.count || 0;
    const dispCount = dispRes.count || 0;
    const stockCount = stockRes.count || 0;
    const totalRecords = prodCount + dispCount + stockCount;

    if (totalRecords > 0 && !force) {
      return NextResponse.json(
        {
          success: false,
          hasRecords: true,
          error: `Model "${model.code}" has ${totalRecords} linked record(s) (${prodCount} production, ${dispCount} dispatch, ${stockCount} stock ledger). Confirm deletion to permanently remove.`,
          counts: {
            production: prodCount,
            dispatch: dispCount,
            stock: stockCount,
          },
        },
        { status: 409 }
      );
    }

    // 2. If force is true and records exist, delete dependent records in parallel
    if (totalRecords > 0 && force) {
      const delTasks = [];
      if (stockCount > 0) delTasks.push(adminDb.from('stock_transactions').delete().eq('model_id', id));
      if (dispCount > 0) delTasks.push(adminDb.from('dispatch_items').delete().eq('model_id', id));
      if (prodCount > 0) delTasks.push(adminDb.from('production_entries').delete().eq('model_id', id));
      const delResults = await Promise.all(delTasks);
      const firstErr = delResults.find((r) => r.error)?.error;
      if (firstErr) throw firstErr;
    }

    // 3. Delete the cooler model
    const { error: delErr } = await adminDb
      .from('cooler_models')
      .delete()
      .eq('id', id);

    if (delErr) {
      throw delErr;
    }

    clearModelsCache();
    clearStockCache();

    return NextResponse.json({
      success: true,
      message: `Model "${model.code}" (${model.name}) deleted successfully.`,
      deletedId: id,
    });
  } catch (error) {
    console.error('API /api/models DELETE error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to delete cooler model' },
      { status: 500 }
    );
  }
}

