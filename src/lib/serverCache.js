/**
 * Lightweight Server-Side In-Memory TTL Cache with Prefix Invalidation.
 * Eliminates repeated Supabase round-trips across dashboard, stock, production,
 * dispatch, planning, models, and reports API routes.
 */

const cacheStore = new Map();
const MAX_CACHE_ENTRIES = 250;

export function getCached(key) {
  const entry = cacheStore.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cacheStore.delete(key);
    return null;
  }
  try {
    return typeof structuredClone === 'function' ? structuredClone(entry.data) : entry.data;
  } catch {
    return entry.data;
  }
}

export function setCached(key, data, ttlMs = 15000) {
  if (cacheStore.size >= MAX_CACHE_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of cacheStore.entries()) {
      if (v.expiresAt <= now) cacheStore.delete(k);
    }
    // Evict oldest 50 FIFO entries instead of wiping entire store
    let evicted = 0;
    while (cacheStore.size >= MAX_CACHE_ENTRIES && evicted < 50) {
      const oldestKey = cacheStore.keys().next().value;
      if (!oldestKey) break;
      cacheStore.delete(oldestKey);
      evicted++;
    }
  }
  cacheStore.set(key, {
    data,
    expiresAt: Date.now() + ttlMs,
  });
}

export function invalidateCache(...prefixes) {
  if (!prefixes || prefixes.length === 0) {
    cacheStore.clear();
    return;
  }
  for (const key of cacheStore.keys()) {
    if (prefixes.some((p) => key.startsWith(p))) {
      cacheStore.delete(key);
    }
  }
}

const disabledFeatures = new Map();

/**
 * Remember missing optional DB columns/tables/RPCs for 5 minutes so serverless
 * requests skip failing queries and avoid wasted double round-trips.
 */
export function isFeatureDisabled(featureKey) {
  const until = disabledFeatures.get(featureKey);
  if (!until) return false;
  if (Date.now() >= until) {
    disabledFeatures.delete(featureKey);
    return false;
  }
  return true;
}

export function markFeatureDisabled(featureKey, ttlMs = 60 * 1000) {
  disabledFeatures.set(featureKey, Date.now() + ttlMs);
}

export function isMissingSchemaError(error) {
  if (!error) return false;
  const code = error.code;
  const msg = String(error.message || '');
  return (
    code === 'PGRST205' ||
    code === 'PGRST204' ||
    code === 'PGRST202' ||
    code === 'PGRST200' ||
    code === '42P01' ||
    code === '42703' ||
    code === '42883' ||
    msg.includes('does not exist') ||
    msg.includes('schema cache') ||
    msg.includes('Could not find the function')
  );
}
