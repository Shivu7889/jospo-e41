import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { getCached, setCached, isFeatureDisabled, markFeatureDisabled, isMissingSchemaError } from '@/lib/serverCache';
import { normalizePlant, isOwnerUser, ALL_PLANTS_ID, resolveTransactionPlant } from '@/lib/plants';

export const dynamic = 'force-dynamic';

const LEDGER_CACHE_TTL = 15 * 1000;

/**
 * GET /api/stock/ledger
 * Cached, adminDb-backed endpoint for stock transaction ledger & adjustments
 * Eliminates slow direct browser queries against stock_ledger view under RLS.
 */
export async function GET(request) {
  try {
    const auth = await authenticateRequest();
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;

    const { searchParams } = new URL(request.url);
    const plantParam = searchParams.get('plant');
    const modelCode = searchParams.get('model_code') || '';
    const txType = searchParams.get('type') || '';
    const startDate = searchParams.get('start_date') || '';
    const endDate = searchParams.get('end_date') || '';
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(searchParams.get('page_size') || '50', 10) || 50));
    const forceRefresh = searchParams.get('refresh') === 'true';

    const isOwner = isOwnerUser(employee);
    const targetPlant = isOwner
      ? (plantParam ? (plantParam === ALL_PLANTS_ID ? ALL_PLANTS_ID : normalizePlant(plantParam)) : ALL_PLANTS_ID)
      : normalizePlant(employee?.plant || 'E41 G2');

    const cacheKey = `ledger_${targetPlant}_${modelCode}_${txType}_${startDate}_${endDate}_${page}_${pageSize}`;
    if (!forceRefresh) {
      const cached = getCached(cacheKey);
      if (cached) {
        return NextResponse.json(cached, { headers: { 'X-Cache': 'HIT' } });
      }
    }

    const fromIndex = (page - 1) * pageSize;
    const toIndex = fromIndex + pageSize - 1;

    let entries = [];
    let resolvedTotal = 0;
    let useView = !isFeatureDisabled('stock_ledger_view_plant');

    if (useView) {
      let query = supabase
        .from('stock_ledger')
        .select('*', { count: 'estimated' })
        .order('created_at', { ascending: false });

      if (targetPlant && targetPlant !== ALL_PLANTS_ID) {
        query = query.eq('plant', targetPlant);
      } else {
        query = query.neq('plant', 'F37');
      }
      query = query.not('plant', 'ilike', '%_RM').not('plant', 'ilike', '%_REPAIR').not('plant', 'ilike', '%_DAMAGED');
      if (modelCode) query = query.eq('model_code', modelCode);
      if (txType) query = query.eq('transaction_type', txType);
      if (startDate) query = query.gte('created_at', `${startDate}T00:00:00+05:30`);
      if (endDate) query = query.lte('created_at', `${endDate}T23:59:59.999+05:30`);

      const { data, count, error } = await query.range(fromIndex, toIndex);
      if (!error) {
        entries = data || [];
        resolvedTotal = page === 1 && entries.length < pageSize ? entries.length : (count || entries.length);
      } else {
        if (isMissingSchemaError(error)) {
          markFeatureDisabled('stock_ledger_view_plant', 10 * 60 * 1000);
        }
        useView = false;
      }
    }

    if (!useView) {
      // Fallback to stock_transactions table cleanly
      const selectStr = modelCode
        ? `
          id,
          created_at,
          transaction_type,
          quantity,
          plant,
          notes,
          reference_id,
          cooler_models!inner (name, code),
          employees (name)
        `
        : `
          id,
          created_at,
          transaction_type,
          quantity,
          plant,
          notes,
          reference_id,
          cooler_models (name, code),
          employees (name)
        `;

      let fbQuery = supabase
        .from('stock_transactions')
        .select(selectStr, { count: 'estimated' })
        .order('created_at', { ascending: false });

      if (targetPlant && targetPlant !== ALL_PLANTS_ID) {
        fbQuery = fbQuery.eq('plant', targetPlant);
      } else {
        fbQuery = fbQuery.or('plant.is.null,plant.neq.F37');
      }
      fbQuery = fbQuery.not('plant', 'ilike', '%_RM').not('plant', 'ilike', '%_REPAIR').not('plant', 'ilike', '%_DAMAGED');
      if (modelCode) {
        fbQuery = fbQuery.eq('cooler_models.code', modelCode);
      }
      if (txType) {
        fbQuery = fbQuery.eq('transaction_type', txType);
      }
      if (startDate) {
        fbQuery = fbQuery.gte('created_at', `${startDate}T00:00:00+05:30`);
      }
      if (endDate) {
        fbQuery = fbQuery.lte('created_at', `${endDate}T23:59:59.999+05:30`);
      }

      const { data: rawTx, count: rawCount, error: fbErr } = await fbQuery.range(fromIndex, toIndex);
      if (fbErr) throw fbErr;

      entries = (rawTx || [])
        .filter((tx) => !/\[(?:F37|E41 G2|D4|C116)_(?:RM|REPAIR|DAMAGED)\]|\[RM_(?:IN|USE|BOM)\]|\[RMA_(?:REPAIR|DAMAGED)\]/i.test(tx.notes || ''))
        .map((tx) => ({
        id: tx.id,
        created_at: tx.created_at,
        model_name: tx.cooler_models?.name || 'Unknown',
        model_code: tx.cooler_models?.code || '—',
        cooler_models: tx.cooler_models || null,
        employees: tx.employees || null,
        transaction_type: tx.transaction_type,
        quantity: tx.quantity,
        plant: resolveTransactionPlant(tx),
        notes: tx.notes,
        employee_name: tx.employees?.name || 'Employee',
        reference_id: tx.reference_id,
      }));

      resolvedTotal = page === 1 && entries.length < pageSize ? entries.length : (rawCount || entries.length);
    }

    const payload = {
      success: true,
      entries,
      total: resolvedTotal,
      page,
      pageSize,
    };

    setCached(cacheKey, payload, LEDGER_CACHE_TTL);

    return NextResponse.json(payload, { status: 200 });
  } catch (err) {
    console.error('API /api/stock/ledger GET error:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Internal Server Error' },
      { status: 500 }
    );
  }
}
