import { normalizePlant, resolveTransactionPlant, isAuxiliaryStockPlant } from './plants';
import { getCached, setCached, isFeatureDisabled, markFeatureDisabled, isMissingSchemaError } from './serverCache';

const PAGE_SIZE = 1000;
const AGG_STOCK_CACHE_KEY = 'agg_stock_by_plant';
const AGG_STOCK_TTL = 15 * 1000;
let rpcUnavailableUntil = 0;

/**
 * Fetch all rows from a table without hitting Supabase PostgREST's 1,000-row default limit.
 */
export async function fetchAllPaginated(buildQuery) {
  const allRows = [];
  let offset = 0;

  while (true) {
    const query = buildQuery().range(offset, offset + PAGE_SIZE - 1);
    const { data, error } = await query;
    if (error) return { data: null, error };
    if (!data || data.length === 0) break;
    allRows.push(...data);
    if (data.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  return { data: allRows, error: null };
}

/**
 * Aggregate stock per model and plant without any 1,000-row truncation.
 * Prefers `get_plant_stock_summary` PostgreSQL RPC when deployed, and shares a
 * 15s serverCache entry (invalidated immediately on every stock/dispatch/production write).
 */
export async function fetchAggregatedStockByPlant(supabase, forceRefresh = false) {
  if (!forceRefresh) {
    const cached = getCached(AGG_STOCK_CACHE_KEY);
    if (cached) return cached;
  }

  const stockMapByPlant = { 'E41 G2': {}, 'D4': {}, 'C116': {}, 'F37': {}, total: {} };

  // 1. Fast path: PostgreSQL GROUP BY RPC (returns ~30-90 summary rows instead of all ledger rows)
  if (Date.now() > rpcUnavailableUntil) {
    try {
      const { data: rpcRows, error: rpcErr } = await supabase.rpc('get_plant_stock_summary');
      if (!rpcErr && Array.isArray(rpcRows)) {
        rpcRows.forEach((row) => {
          if (isAuxiliaryStockPlant(row.plant)) return;
          const mid = row.model_id;
          const p = normalizePlant(row.plant);
          const qty = Number(row.net_quantity ?? row.current_stock ?? 0);
          if (!stockMapByPlant[p]) stockMapByPlant[p] = {};
          stockMapByPlant[p][mid] = (stockMapByPlant[p][mid] || 0) + qty;
          stockMapByPlant.total[mid] = (stockMapByPlant.total[mid] || 0) + qty;
        });
        setCached(AGG_STOCK_CACHE_KEY, stockMapByPlant, AGG_STOCK_TTL);
        return stockMapByPlant;
      }
      if (rpcErr) {
        rpcUnavailableUntil = Date.now() + (isMissingSchemaError(rpcErr) ? 60 * 1000 : 15 * 1000);
      }
    } catch {
      rpcUnavailableUntil = Date.now() + 15 * 1000;
    }
  }

  // 2. Paginated fallback with deterministic id ordering
  const skipPlantCol = isFeatureDisabled('stock_tx_plant');
  let res = await fetchAllPaginated(() =>
    supabase
      .from('stock_transactions')
      .select(skipPlantCol ? 'id, model_id, quantity, notes' : 'id, model_id, quantity, plant, notes')
      .order('id', { ascending: true })
  );

  if (res.error && isMissingSchemaError(res.error)) {
    markFeatureDisabled('stock_tx_plant');
    res = await fetchAllPaginated(() =>
      supabase
        .from('stock_transactions')
        .select('id, model_id, quantity, notes')
        .order('id', { ascending: true })
    );
  }

  if (res.error) throw res.error;

  (res.data || []).forEach((tx) => {
    const resolvedPlant = resolveTransactionPlant(tx);
    if (isAuxiliaryStockPlant(tx.plant) || isAuxiliaryStockPlant(resolvedPlant)) return;
    if (tx.notes && /\[(?:F37|E41 G2|D4|C116)_(?:RM|REPAIR|DAMAGED)\]|\[RM_(?:IN|USE|BOM)\]|\[RMA_(?:REPAIR|DAMAGED)\]/i.test(tx.notes)) return;
    const mid = tx.model_id;
    const qty = Number(tx.quantity) || 0;
    const p = resolvedPlant;
    if (!stockMapByPlant[p]) stockMapByPlant[p] = {};
    stockMapByPlant[p][mid] = (stockMapByPlant[p][mid] || 0) + qty;
    stockMapByPlant.total[mid] = (stockMapByPlant.total[mid] || 0) + qty;
  });

  setCached(AGG_STOCK_CACHE_KEY, stockMapByPlant, AGG_STOCK_TTL);
  return stockMapByPlant;
}
