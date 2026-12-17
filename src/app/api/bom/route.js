import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { createAdminSupabase } from '@/lib/supabase-server';
import { invalidateCache } from '@/lib/serverCache';
import { fetchAllPaginated } from '@/lib/stockQuery';
import {
  ALL_PLANTS_ID,
  DEFAULT_PLANT_ID,
  isOwnerUser,
  normalizePlant,
  resolveModelManufacturingPlant,
  resolveRawMaterialPlant,
  isRawMaterialModel,
  extractModelBom,
  extractPadsPerSilli,
  extractRawMaterialUnit,
  extractRawMaterialCategory,
  formatModelDescription,
} from '@/lib/plants';

export const dynamic = 'force-dynamic';

/**
 * GET /api/bom?plant=...
 * Fetch plant-scoped finished models with their configured BOM recipes and active raw materials.
 */
export async function GET(request) {
  try {
    const auth = await authenticateRequest({
      allowedRoles: ['owner', 'admin', 'production'],
    });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;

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

    let { data: allModels, error: modelErr } = await adminDb
      .from('cooler_models')
      .select('id, name, code, description, is_active, manufacturing_plant')
      .eq('is_active', true)
      .order('name', { ascending: true });

    if (modelErr && (modelErr.code === 'PGRST204' || modelErr.message?.includes('manufacturing_plant'))) {
      const fb = await adminDb
        .from('cooler_models')
        .select('id, name, code, description, is_active')
        .eq('is_active', true)
        .order('name', { ascending: true });
      if (fb.error) throw fb.error;
      allModels = fb.data;
    } else if (modelErr) {
      throw modelErr;
    }

    const rawMaterialsAll = (allModels || []).filter((m) => isRawMaterialModel(m));
    const finishedAll = (allModels || []).filter((m) => !isRawMaterialModel(m));

    const scopedMaterials = rawMaterialsAll.filter((m) => {
      const matPlant = resolveRawMaterialPlant(m);
      if (targetPlant === ALL_PLANTS_ID) return matPlant !== 'F37';
      return matPlant === targetPlant;
    });

    const scopedModels = finishedAll.filter((m) => {
      const mPlant = resolveModelManufacturingPlant(m);
      if (targetPlant === ALL_PLANTS_ID) return mPlant !== 'F37';
      return mPlant === targetPlant;
    });

    // Fetch current stock for scoped materials so BOM views show stock availability
    const stockByMatId = {};
    if (scopedMaterials.length > 0) {
      const rmIds = scopedMaterials.map((m) => m.id);
      const txRes = await fetchAllPaginated(() =>
        adminDb.from('stock_transactions').select('id, model_id, quantity').in('model_id', rmIds).order('id', { ascending: true })
      );
      if (!txRes.error && txRes.data) {
        txRes.data.forEach((tx) => {
          stockByMatId[tx.model_id] = (stockByMatId[tx.model_id] || 0) + (Number(tx.quantity) || 0);
        });
      }
    }

    const matMap = new Map();
    const materials = scopedMaterials.map((m) => {
      const enriched = {
        id: m.id,
        name: m.name,
        code: m.code,
        plant: resolveRawMaterialPlant(m),
        unit: extractRawMaterialUnit(m),
        category: extractRawMaterialCategory(m),
        current_stock: stockByMatId[m.id] || 0,
      };
      matMap.set(m.id, enriched);
      return enriched;
    });

    const models = scopedModels.map((m) => {
      const bom = extractModelBom(m).map((b) => {
        const mat = matMap.get(b.material_id);
        return {
          material_id: b.material_id,
          qty_per_unit: b.qty_per_unit,
          material_name: mat?.name || 'Removed/Archived Material',
          material_code: mat?.code || '',
          unit: mat?.unit || 'pcs',
          current_stock: mat?.current_stock ?? 0,
          missing: !mat,
        };
      });
      return {
        id: m.id,
        name: m.name,
        code: m.code,
        manufacturing_plant: resolveModelManufacturingPlant(m),
        bom_items: bom,
      };
    });

    return NextResponse.json({
      success: true,
      plant: targetPlant,
      models,
      materials,
    });
  } catch (error) {
    console.error('API /api/bom GET error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to load BOM data' },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/bom
 * Save Bill of Materials (BOM) items for a finished cooler / honeycomb model.
 */
export async function PUT(request) {
  try {
    const auth = await authenticateRequest({
      allowedRoles: ['owner', 'admin', 'production'],
      fresh: true,
    });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;

    const body = await request.json();
    const { model_id, bom_items = [] } = body;

    if (!model_id) {
      return NextResponse.json({ success: false, error: 'Model ID is required.' }, { status: 400 });
    }
    if (!Array.isArray(bom_items)) {
      return NextResponse.json({ success: false, error: 'bom_items must be an array.' }, { status: 400 });
    }

    let { data: targetModel, error: modelErr } = await adminDb
      .from('cooler_models')
      .select('id, name, code, description, is_active, manufacturing_plant')
      .eq('id', model_id)
      .maybeSingle();

    if (modelErr && (modelErr.code === 'PGRST204' || modelErr.message?.includes('manufacturing_plant'))) {
      const fb = await adminDb
        .from('cooler_models')
        .select('id, name, code, description, is_active')
        .eq('id', model_id)
        .maybeSingle();
      if (fb.error) throw fb.error;
      targetModel = fb.data;
    } else if (modelErr) {
      throw modelErr;
    }

    if (!targetModel || isRawMaterialModel(targetModel)) {
      return NextResponse.json(
        { success: false, error: 'Finished production model not found.' },
        { status: 404 }
      );
    }

    const modelPlant = resolveModelManufacturingPlant(targetModel, DEFAULT_PLANT_ID);
    const isOwner = isOwnerUser(employee);
    const empPlant =
      employee?.plant && employee.plant !== ALL_PLANTS_ID ? normalizePlant(employee.plant) : null;

    if (!isOwner && empPlant && empPlant !== modelPlant) {
      return NextResponse.json(
        { success: false, error: `Unauthorized: You can only edit BOMs for ${empPlant} plant models.` },
        { status: 403 }
      );
    }

    // Deduplicate and validate BOM lines
    const mergedMap = new Map();
    for (const row of bom_items) {
      const matId = String(row?.material_id || row?.m || '').trim();
      if (!matId) continue;
      const qty = Number(row?.qty_per_unit ?? row?.q);
      if (Number.isNaN(qty) || qty <= 0 || qty > 10000) {
        return NextResponse.json(
          { success: false, error: 'Each BOM component must have a valid quantity between 0.001 and 10,000.' },
          { status: 400 }
        );
      }
      mergedMap.set(matId, Number(((mergedMap.get(matId) || 0) + qty).toFixed(4)));
    }

    const cleanBom = Array.from(mergedMap.entries()).map(([material_id, qty_per_unit]) => ({
      material_id,
      qty_per_unit,
    }));

    if (cleanBom.length > 0) {
      const matIds = cleanBom.map((b) => b.material_id);
      let { data: matRows, error: matErr } = await adminDb
        .from('cooler_models')
        .select('id, name, is_active, manufacturing_plant, description')
        .in('id', matIds);

      if (matErr && (matErr.code === 'PGRST204' || matErr.message?.includes('manufacturing_plant'))) {
        const fbMat = await adminDb
          .from('cooler_models')
          .select('id, name, is_active, description')
          .in('id', matIds);
        if (fbMat.error) throw fbMat.error;
        matRows = fbMat.data;
      } else if (matErr) {
        throw matErr;
      }

      const matMap = new Map((matRows || []).map((m) => [m.id, m]));
      for (const b of cleanBom) {
        const rm = matMap.get(b.material_id);
        if (!rm || !isRawMaterialModel(rm) || rm.is_active === false) {
          return NextResponse.json(
            { success: false, error: 'One or more selected BOM materials are inactive or invalid.' },
            { status: 400 }
          );
        }
        const rmPlant = resolveRawMaterialPlant(rm);
        if (rmPlant !== modelPlant) {
          return NextResponse.json(
            {
              success: false,
              error: `Material "${rm.name}" belongs to ${rmPlant} plant and cannot be linked to a ${modelPlant} model BOM.`,
            },
            { status: 400 }
          );
        }
      }
    }

    const updatedDesc = formatModelDescription(
      targetModel.description || '',
      modelPlant,
      modelPlant === 'F37' ? extractPadsPerSilli(targetModel) : null,
      cleanBom
    );

    const { error: updErr } = await adminDb
      .from('cooler_models')
      .update({
        description: updatedDesc,
        updated_at: new Date().toISOString(),
      })
      .eq('id', model_id);

    if (updErr) throw updErr;

    invalidateCache('models_', 'bom_', 'raw_materials_', 'prod_', 'stock_');

    return NextResponse.json({
      success: true,
      message:
        cleanBom.length === 0
          ? `Cleared BOM for ${targetModel.name} (${targetModel.code}).`
          : `Saved ${cleanBom.length} BOM component(s) for ${targetModel.name} (${targetModel.code}).`,
      model_id,
      bom_items: cleanBom,
    });
  } catch (error) {
    console.error('API /api/bom PUT error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to save BOM' },
      { status: 500 }
    );
  }
}
