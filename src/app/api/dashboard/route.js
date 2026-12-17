import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { getTodayIST } from '@/lib/date';
import { getCached, setCached, isFeatureDisabled, markFeatureDisabled, isMissingSchemaError } from '@/lib/serverCache';
import { fetchAggregatedStockByPlant } from '@/lib/stockQuery';
import { isVehicleInward } from '@/lib/dispatch';
import {
  normalizePlant,
  isOwnerUser,
  isModelVisibleInPlantStock,
  resolveModelManufacturingPlant,
  extractPadsPerSilli,
  isRawMaterialModel,
  ALL_PLANTS_ID,
} from '@/lib/plants';

export const dynamic = 'force-dynamic';

const DASHBOARD_CACHE_TTL = 15 * 1000;

export async function GET(request) {
  try {
    const auth = await authenticateRequest();
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;

    const { searchParams } = new URL(request.url);
    const plantParam = searchParams.get('plant');
    const forceRefresh = searchParams.get('refresh') === 'true';

    const isOwner = isOwnerUser(employee);
    const targetPlant = isOwner
      ? (plantParam ? (plantParam === ALL_PLANTS_ID ? ALL_PLANTS_ID : normalizePlant(plantParam)) : ALL_PLANTS_ID)
      : normalizePlant(employee?.plant || 'E41 G2');

    const cacheKey = `dashboard_${targetPlant}`;
    if (!forceRefresh) {
      const cached = getCached(cacheKey);
      if (cached) {
        return NextResponse.json(cached, {
          headers: { 'X-Cache': 'HIT' },
        });
      }
    }

    const todayStr = getTodayIST();

    // Prepare all 6 queries to execute in ONE parallel batch (skipping previously missing optional columns)
    const skipMfgPlant = isFeatureDisabled('models_mfg_plant');
    const skipProdPlant = isFeatureDisabled('prod_plant');
    const skipDispDestPlant = isFeatureDisabled('disp_dest_plant');

    const modelsPromise = supabase
      .from('cooler_models')
      .select(skipMfgPlant ? 'id, name, code, description, is_active' : 'id, name, code, description, is_active, manufacturing_plant')
      .eq('is_active', true);

    const prodTodayPromise = supabase
      .from('production_entries')
      .select(skipProdPlant ? 'quantity, remarks, model_id, cooler_models(name, code)' : 'quantity, plant, remarks, model_id, cooler_models(name, code)')
      .eq('production_date', todayStr);

    const dispTodayPromise = supabase
      .from('dispatches')
      .select('id, from_location, remarks, dispatch_items(quantity, loaded_plant)')
      .eq('dispatch_date', todayStr)
      .eq('status', 'confirmed');

    let pendingQuery = supabase
      .from('dispatches')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'draft');
    if (targetPlant !== ALL_PLANTS_ID) {
      pendingQuery = pendingQuery.eq('from_location', targetPlant);
    } else {
      pendingQuery = pendingQuery.neq('from_location', 'F37');
    }

    let recentQuery = supabase
      .from('dispatches')
      .select(
        skipDispDestPlant
          ? `
        id,
        vehicle_number,
        from_location,
        destination,
        dispatch_date,
        status,
        remarks,
        created_at,
        dispatch_items (
          quantity,
          cooler_models (name, code)
        )
      `
          : `
        id,
        vehicle_number,
        from_location,
        destination,
        destination_plant,
        transfer_status,
        dispatch_date,
        status,
        remarks,
        created_at,
        dispatch_items (
          quantity,
          cooler_models (name, code)
        )
      `
      )
      .order('created_at', { ascending: false })
      .limit(15);
    if (targetPlant !== ALL_PLANTS_ID) {
      recentQuery = recentQuery.eq('from_location', targetPlant);
    } else {
      recentQuery = recentQuery.neq('from_location', 'F37');
    }

    const [modelsRes, stockMapByPlant, prodTodayRes, dispTodayRes, pendingRes, recentRes] = await Promise.all([
      modelsPromise,
      fetchAggregatedStockByPlant(supabase, forceRefresh),
      prodTodayPromise,
      dispTodayPromise,
      pendingQuery,
      recentQuery,
    ]);

    // Graceful fallbacks if optional columns (manufacturing_plant / plant / destination_plant) don't exist yet
    let rawModels = modelsRes.data;
    if (modelsRes.error && isMissingSchemaError(modelsRes.error)) {
      markFeatureDisabled('models_mfg_plant');
      const fb = await supabase
        .from('cooler_models')
        .select('id, name, code, description, is_active')
        .eq('is_active', true);
      rawModels = fb.data || [];
    }

    let prodEntries = prodTodayRes.data;
    if (prodTodayRes.error && isMissingSchemaError(prodTodayRes.error)) {
      markFeatureDisabled('prod_plant');
      const fb = await supabase
        .from('production_entries')
        .select('quantity, remarks, model_id, cooler_models(name, code)')
        .eq('production_date', todayStr);
      prodEntries = fb.data || [];
    }

    let dispTodayRows = dispTodayRes.data;
    if (dispTodayRes.error && isMissingSchemaError(dispTodayRes.error)) {
      const fbDisp = await supabase
        .from('dispatches')
        .select('id, from_location, remarks, dispatch_items(quantity)')
        .eq('dispatch_date', todayStr)
        .eq('status', 'confirmed');
      dispTodayRows = fbDisp.data || [];
    }

    let recentData = recentRes.data;
    if (recentRes.error && isMissingSchemaError(recentRes.error)) {
      markFeatureDisabled('disp_dest_plant');
      let fbRecent = supabase
        .from('dispatches')
        .select(`
          id,
          vehicle_number,
          from_location,
          destination,
          dispatch_date,
          status,
          remarks,
          created_at,
          dispatch_items (
            quantity,
            cooler_models (name, code)
          )
        `)
        .order('created_at', { ascending: false })
        .limit(15);
      if (targetPlant !== ALL_PLANTS_ID) {
        fbRecent = fbRecent.eq('from_location', targetPlant);
      } else {
        fbRecent = fbRecent.neq('from_location', 'F37');
      }
      const fb = await fbRecent;
      recentData = fb.data || [];
    }

    const visibleModels = (rawModels || []).filter((m) => {
      const plantQty = stockMapByPlant[targetPlant]?.[m.id] || 0;
      return isModelVisibleInPlantStock(m, targetPlant, plantQty);
    });

    let totalStock = 0;
    const plantBreakdown = targetPlant === ALL_PLANTS_ID ? { 'E41 G2': 0, 'D4': 0, 'C116': 0, 'F37': 0 } : null;
    const negativeStockModels = [];

    visibleModels.forEach((m) => {
      const e41Qty = stockMapByPlant['E41 G2'][m.id] || 0;
      const d4Qty = stockMapByPlant['D4'][m.id] || 0;
      const c116Qty = stockMapByPlant['C116'][m.id] || 0;
      const f37Qty = stockMapByPlant['F37']?.[m.id] || 0;
      const coolerTotalQty = e41Qty + d4Qty + c116Qty;

      let effectiveQty = coolerTotalQty;
      if (targetPlant === 'E41 G2') effectiveQty = e41Qty;
      else if (targetPlant === 'D4') effectiveQty = d4Qty;
      else if (targetPlant === 'C116') effectiveQty = c116Qty;
      else if (targetPlant === 'F37') effectiveQty = f37Qty;

      totalStock += effectiveQty;
      if (effectiveQty < 0) {
        negativeStockModels.push({
          model_id: m.id,
          model_code: m.code,
          model_name: m.name,
          current_stock: effectiveQty,
        });
      }

      if (plantBreakdown) {
        plantBreakdown['E41 G2'] += e41Qty;
        plantBreakdown['D4'] += d4Qty;
        plantBreakdown['C116'] += c116Qty;
      }
    });

    // F37 is completely independent: show its total stock in plantBreakdown['F37'] without adding it to totalStock
    if (plantBreakdown) {
      (rawModels || []).forEach((m) => {
        if (!isRawMaterialModel(m) && resolveModelManufacturingPlant(m) === 'F37') {
          plantBreakdown['F37'] += stockMapByPlant['F37']?.[m.id] || 0;
        }
      });
    }

    // 2. Calculate Today's Production & Grouped Table
    const modelById = {};
    (rawModels || []).forEach((m) => {
      modelById[m.id] = m;
    });

    let totalProductionToday = 0;
    let totalSilliToday = 0;
    const prodGrouped = {};
    (prodEntries || []).forEach((row) => {
      let p = normalizePlant(row.plant);
      if (!row.plant && row.remarks) {
        const match = row.remarks.match(/\[Plant:\s*([^\]]+)\]/i);
        if (match && match[1]) p = normalizePlant(match[1]);
      }
      if (targetPlant === ALL_PLANTS_ID ? p !== 'F37' : p === targetPlant) {
        const qty = Number(row.quantity) || 0;
        totalProductionToday += qty;
        const modelMeta = modelById[row.model_id];
        const padsPerSilli = p === 'F37' ? extractPadsPerSilli(modelMeta) : 1;
        const silliQty = p === 'F37' ? Number((qty / padsPerSilli).toFixed(2)) : 0;
        totalSilliToday += silliQty;

        const code = row.cooler_models?.code || 'Unknown';
        if (!prodGrouped[code]) {
          prodGrouped[code] = {
            model_name: row.cooler_models?.name || code,
            model_code: code,
            total_quantity: 0,
            total_silli: 0,
            pads_per_silli: padsPerSilli,
            entry_count: 0,
          };
        }
        prodGrouped[code].total_quantity += qty;
        prodGrouped[code].total_silli = Number(((prodGrouped[code].total_silli || 0) + silliQty).toFixed(2));
        prodGrouped[code].entry_count += 1;
      }
    });

    // 3. Calculate Today's Dispatch (attributed by each item's loaded_plant when co-loaded, excluding inward receipts)
    let totalDispatchToday = 0;
    (dispTodayRows || []).forEach((d) => {
      if (isVehicleInward(d)) return;
      let originP = normalizePlant(d.from_location);
      if (!d.from_location && d.remarks) {
        const match = d.remarks.match(/\[Plant:\s*([^\]]+)\]/i);
        if (match && match[1]) originP = normalizePlant(match[1]);
      }
      (d.dispatch_items || []).forEach((item) => {
        const itemPlant = item.loaded_plant ? normalizePlant(item.loaded_plant) : originP;
        if (targetPlant === ALL_PLANTS_ID ? itemPlant !== 'F37' : itemPlant === targetPlant) {
          totalDispatchToday += Number(item.quantity) || 0;
        }
      });
    });

    // 4. Format Recent Dispatches (excluding Vehicle Inward entries)
    const recentDispatches = (recentData || [])
      .filter((d) => !isVehicleInward(d))
      .slice(0, 5)
      .map((d) => ({
        ...d,
        total_quantity: (d.dispatch_items || []).reduce((sum, item) => sum + (item.quantity || 0), 0),
      }));

    const payload = {
      success: true,
      target_plant: targetPlant,
      stats: {
        total_production_today: totalProductionToday,
        total_silli_today: Number(totalSilliToday.toFixed(2)),
        total_dispatch_today: totalDispatchToday,
        total_stock: totalStock,
        pending_dispatches: pendingRes.count || 0,
        total_models: visibleModels.length,
      },
      plantBreakdown,
      negativeStockModels: negativeStockModels.sort((a, b) => a.current_stock - b.current_stock),
      todayProduction: Object.values(prodGrouped).sort((a, b) => (b.total_quantity || 0) - (a.total_quantity || 0)),
      recentDispatches,
      timestamp: new Date().toISOString(),
    };

    setCached(cacheKey, payload, DASHBOARD_CACHE_TTL);

    return NextResponse.json(payload);
  } catch (error) {
    console.error('API /api/dashboard error:', error);
    return NextResponse.json(
      {
        success: false,
        error: error.message || 'Internal server error',
      },
      { status: 500 }
    );
  }
}
