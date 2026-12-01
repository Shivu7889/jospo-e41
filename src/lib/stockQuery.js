import { normalizePlant } from './plants';

const PAGE_SIZE = 1000;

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
 * Prefers `get_plant_stock_summary` PostgreSQL RPC when deployed, and falls back
 * to paginated `stock_transactions` fetching cleanly.
 */
export async function fetchAggregatedStockByPlant(supabase) {
  const stockMapByPlant = { 'E41 G2': {}, 'D4': {}, 'C116': {}, total: {} };

  // 1. Fast path: PostgreSQL GROUP BY RPC (returns ~30-90 summary rows instead of all ledger rows)
  try {
    const { data: rpcRows, error: rpcErr } = await supabase.rpc('get_plant_stock_summary');
    if (!rpcErr && Array.isArray(rpcRows)) {
      rpcRows.forEach((row) => {
        const mid = row.model_id;
        const p = normalizePlant(row.plant);
        const qty = Number(row.net_quantity ?? row.current_stock ?? 0);
        if (!stockMapByPlant[p]) stockMapByPlant[p] = {};
        stockMapByPlant[p][mid] = (stockMapByPlant[p][mid] || 0) + qty;
        stockMapByPlant.total[mid] = (stockMapByPlant.total[mid] || 0) + qty;
      });
      return stockMapByPlant;
    }
  } catch {
    // RPC not created yet — fall back to paginated fetch
  }

  // 2. Paginated fallback: fetches ALL stock_transactions in 1,000-row pages
  let res = await fetchAllPaginated(() =>
    supabase.from('stock_transactions').select('model_id, quantity, plant, notes')
  );

  if (res.error && (res.error.message?.includes('plant') || res.error.code === 'PGRST204')) {
    res = await fetchAllPaginated(() =>
      supabase.from('stock_transactions').select('model_id, quantity, notes')
    );
  }

  if (res.error) throw res.error;

  (res.data || []).forEach((tx) => {
    const mid = tx.model_id;
    const qty = Number(tx.quantity) || 0;
    let p = normalizePlant(tx.plant);
    if (!tx.plant && tx.notes) {
      const match = tx.notes.match(/\[Plant:\s*([^\]]+)\]/i);
      if (match && match[1]) p = normalizePlant(match[1]);
    }
    if (!stockMapByPlant[p]) stockMapByPlant[p] = {};
    stockMapByPlant[p][mid] = (stockMapByPlant[p][mid] || 0) + qty;
    stockMapByPlant.total[mid] = (stockMapByPlant.total[mid] || 0) + qty;
  });

  return stockMapByPlant;
}
