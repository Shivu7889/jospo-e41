import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { getTodayIST } from '@/lib/date';
import { getCached, setCached, invalidateCache, isFeatureDisabled, markFeatureDisabled, isMissingSchemaError } from '@/lib/serverCache';
import { fetchAggregatedStockByPlant } from '@/lib/stockQuery';
import {
  normalizePlant,
  isOwnerUser,
  resolveModelManufacturingPlant,
  isModelVisibleInPlantStock,
  normalizeBrandQrData,
  ALL_PLANTS_ID,
} from '@/lib/plants';

export const dynamic = 'force-dynamic';

// Server-side in-memory cache for stock (TTL: 20s, invalidated immediately on writes)
const STOCK_CACHE_TTL = 20 * 1000;

export function clearStockCache() {
  invalidateCache('stock_', 'dashboard_', 'reports_', 'ledger_', 'agg_stock_', 'models_');
}

/**
 * GET /api/stock
 * Returns stock scoped to plant or consolidated multi-plant matrix
 * Special Business Topology:
 * - E41 G2: Only E41 G2 manufactured models are visible in stock.
 * - C116: Only C116 manufactured models are visible in stock.
 * - D4: ALL models (E41 G2, C116, and D4) are visible in stock, because D4 is the
 *   central hub / storage where transferred goods from E41 G2 and C116 accumulate.
 * - ALL: Owner consolidated view across all 3 facilities.
 */
export async function GET(request) {
  try {
    const auth = await authenticateRequest();
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const { searchParams } = new URL(request.url);
    const modelIdFilter = searchParams.get('model_id');
    const plantParam = searchParams.get('plant');
    const forceRefresh = searchParams.get('refresh') === 'true';

    const isOwner = isOwnerUser(employee);
    const canViewAllPlants = isOwner || employee.role === 'admin';
    const isOwnerOrAdminOrDispatch = canViewAllPlants || employee.role === 'dispatch';
    // Only owner and admin can view ALL plants consolidated stock; dispatch/production are restricted to specific plants
    let targetPlant = isOwnerOrAdminOrDispatch
      ? (plantParam ? (plantParam === ALL_PLANTS_ID ? ALL_PLANTS_ID : normalizePlant(plantParam)) : (normalizePlant(employee?.plant) || ALL_PLANTS_ID))
      : normalizePlant(employee?.plant);
    if (targetPlant === ALL_PLANTS_ID && !canViewAllPlants) {
      targetPlant = normalizePlant(employee?.plant);
    }

    const cacheKey = `stock_${targetPlant}_${modelIdFilter || 'all'}`;
    if (!forceRefresh) {
      const cached = getCached(cacheKey);
      if (cached) {
        return NextResponse.json(cached, {
          headers: { 'X-Cache': 'HIT' },
        });
      }
    }

    const todayStr = getTodayIST();

    // 1. Fetch active cooler models (skip manufacturing_plant if previously detected missing)
    const skipMfgPlant = isFeatureDisabled('models_mfg_plant');
    let cmQuery = supabase
      .from('cooler_models')
      .select(skipMfgPlant ? 'id, name, code, qr_data, description, is_active' : 'id, name, code, qr_data, description, is_active, manufacturing_plant')
      .eq('is_active', true)
      .order('code', { ascending: true });

    if (modelIdFilter) {
      cmQuery = cmQuery.eq('id', modelIdFilter);
    }

    let prodQuery = supabase
      .from('production_entries')
      .select(isFeatureDisabled('prod_plant') ? 'quantity, remarks' : 'quantity, plant, remarks')
      .eq('production_date', todayStr);

    let dispQuery = supabase
      .from('dispatches')
      .select('id, from_location, remarks, dispatch_items(quantity, loaded_plant)')
      .eq('dispatch_date', todayStr)
      .eq('status', 'confirmed');

    // Execute all queries in parallel (uses RPC/paginated stock aggregation to avoid 1000-row cap)
    const [modelsResult, stockMapByPlant, prodResult, dispResult] = await Promise.all([
      cmQuery,
      fetchAggregatedStockByPlant(supabase, forceRefresh),
      prodQuery,
      dispQuery,
    ]);

    let rawModels = modelsResult.data;
    if (modelsResult.error && isMissingSchemaError(modelsResult.error)) {
      markFeatureDisabled('models_mfg_plant');
      let fbQuery = supabase
        .from('cooler_models')
        .select('id, name, code, qr_data, description, is_active')
        .eq('is_active', true)
        .order('code', { ascending: true });
      if (modelIdFilter) fbQuery = fbQuery.eq('id', modelIdFilter);
      const fbResult = await fbQuery;
      if (fbResult.error) throw fbResult.error;
      rawModels = fbResult.data;
    } else if (modelsResult.error) {
      throw modelsResult.error;
    }

    const todayProdData = prodResult.data || [];
    let todayDispatchData = dispResult.data || [];
    if (dispResult.error && isMissingSchemaError(dispResult.error)) {
      const fbDisp = await supabase
        .from('dispatches')
        .select('id, from_location, remarks, dispatch_items(quantity)')
        .eq('dispatch_date', todayStr)
        .eq('status', 'confirmed');
      todayDispatchData = fbDisp.data || [];
    }

    // Filter models visible in stock for this plant
    // Shows models manufactured at targetPlant or models with physical stock (>0)
    const visibleModels = (rawModels || []).filter((m) => {
      const plantQty = stockMapByPlant[targetPlant]?.[m.id] || 0;
      return isModelVisibleInPlantStock(m, targetPlant, plantQty);
    });

    // Format currentStock array based on targetPlant
    const currentStock = visibleModels.map((m) => {
      const e41Qty = stockMapByPlant['E41 G2'][m.id] || 0;
      const d4Qty = stockMapByPlant['D4'][m.id] || 0;
      const c116Qty = stockMapByPlant['C116'][m.id] || 0;
      const f37Qty = stockMapByPlant['F37']?.[m.id] || 0;
      const coolerTotalQty = e41Qty + d4Qty + c116Qty;
      const mfgPlant = resolveModelManufacturingPlant(m);

      let effectiveStock = coolerTotalQty;
      if (targetPlant === 'E41 G2') effectiveStock = e41Qty;
      else if (targetPlant === 'D4') effectiveStock = d4Qty;
      else if (targetPlant === 'C116') effectiveStock = c116Qty;
      else if (targetPlant === 'F37') effectiveStock = f37Qty;

      return {
        model_id: m.id,
        model_name: m.name,
        model_code: m.code,
        qr_data: normalizeBrandQrData(m) || null,
        is_active: m.is_active !== false,
        manufacturing_plant: mfgPlant,
        // In D4, indicate if model is locally transferred from E41 G2 / C116 or manufactured at D4
        is_transferred_to_hub: targetPlant === 'D4' && mfgPlant !== 'D4',
        current_stock: effectiveStock,
        plant_breakdown: {
          'E41 G2': e41Qty,
          'D4': d4Qty,
          'C116': c116Qty,
          'F37': f37Qty,
          total: targetPlant === 'F37' ? f37Qty : coolerTotalQty,
        },
      };
    });

    // Summary statistics scoped to targetPlant
    let totalStock = currentStock.reduce((acc, row) => acc + (row.current_stock || 0), 0);

    // Today's Production
    let todayProduction = 0;
    (todayProdData || []).forEach((row) => {
      let p = normalizePlant(row.plant);
      if (!row.plant && row.remarks) {
        const match = row.remarks.match(/\[Plant:\s*([^\]]+)\]/i);
        if (match && match[1]) p = normalizePlant(match[1]);
      }
      if (targetPlant === ALL_PLANTS_ID ? p !== 'F37' : p === targetPlant) {
        todayProduction += row.quantity || 0;
      }
    });

    let todayDispatch = 0;
    (todayDispatchData || []).forEach((d) => {
      let originP = normalizePlant(d.from_location);
      if (!d.from_location && d.remarks) {
        const match = d.remarks.match(/\[Plant:\s*([^\]]+)\]/i);
        if (match && match[1]) originP = normalizePlant(match[1]);
      }
      (d.dispatch_items || []).forEach((item) => {
        const itemPlant = item.loaded_plant ? normalizePlant(item.loaded_plant) : originP;
        if (targetPlant === ALL_PLANTS_ID ? itemPlant !== 'F37' : itemPlant === targetPlant) {
          todayDispatch += Number(item.quantity) || 0;
        }
      });
    });

    const resultPayload = {
      success: true,
      target_plant: targetPlant,
      currentStock,
      stats: {
        totalStock,
        todayProduction,
        todayDispatch,
        activeModelsCount: visibleModels.length,
      },
      timestamp: new Date().toISOString(),
    };

    setCached(cacheKey, resultPayload, STOCK_CACHE_TTL);

    return NextResponse.json(resultPayload, { status: 200 });
  } catch (err) {
    console.error('API /api/stock GET error:', err);
    return NextResponse.json({ success: false, error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}
