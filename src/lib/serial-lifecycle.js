import {
  ALL_PLANTS_ID,
  DEFAULT_PLANT_ID,
  getRmaBucketStoragePlant,
  isRawMaterialModel,
  matchExplicitPlant,
  normalizePlant,
  resolveModelManufacturingPlant,
} from '@/lib/plants';
import { getTodayIST } from '@/lib/date';
import { getCached, setCached, invalidateCache, isFeatureDisabled, markFeatureDisabled, isMissingSchemaError } from '@/lib/serverCache';
import { buildUnitUniquenessKeys, formatQrSerialUniqueKey, resolveDispatchChallanNumber, resolveDispatchSerialsList, isVehicleInward } from '@/lib/dispatch';
import { fetchAllPaginated } from '@/lib/stockQuery';
import { sanitizePostgrestSearch } from '@/lib/dispatch-server';
import { parseScannedQr } from '@/lib/qrParser';

export const LIFECYCLE_BUCKET = 'serial-lifecycle';
export const DEFAULT_WARRANTY_MONTHS = 12;

let bucketReadyPromise = null;

export async function ensureLifecycleBucket(adminDb) {
  if (!adminDb?.storage) {
    throw new Error('Storage admin client unavailable');
  }
  if (!bucketReadyPromise) {
    bucketReadyPromise = (async () => {
      const { error: getErr } = await adminDb.storage.getBucket(LIFECYCLE_BUCKET);
      if (!getErr) return true;
      const { error: createErr } = await adminDb.storage.createBucket(LIFECYCLE_BUCKET, {
        public: false,
        fileSizeLimit: 10 * 1024 * 1024,
        allowedMimeTypes: ['application/json'],
      });
      if (createErr && !/already exists/i.test(createErr.message || '')) {
        throw createErr;
      }
      return true;
    })().catch((err) => {
      bucketReadyPromise = null;
      throw err;
    });
  }
  return bucketReadyPromise;
}

async function readStorageJson(adminDb, path, fallbackValue) {
  try {
    await ensureLifecycleBucket(adminDb);
    const { data, error } = await adminDb.storage.from(LIFECYCLE_BUCKET).download(path);
    if (error || !data) return fallbackValue;
    const text = await data.text();
    const parsed = JSON.parse(text);
    return parsed ?? fallbackValue;
  } catch {
    return fallbackValue;
  }
}

async function writeStorageJson(adminDb, path, payload) {
  await ensureLifecycleBucket(adminDb);
  const body = JSON.stringify(payload);
  const { error } = await adminDb.storage
    .from(LIFECYCLE_BUCKET)
    .upload(path, body, {
      contentType: 'application/json',
      upsert: true,
    });
  if (error) throw error;
}

export function addMonthsToDateStr(dateStr, months = DEFAULT_WARRANTY_MONTHS) {
  if (!dateStr) return null;
  const d = new Date(`${String(dateStr).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCMonth(d.getUTCMonth() + Number(months || DEFAULT_WARRANTY_MONTHS));
  return d.toISOString().slice(0, 10);
}

export function evaluateWarrantyCoverage(dispatchDateStr, warrantyMonths = DEFAULT_WARRANTY_MONTHS) {
  if (!dispatchDateStr) {
    return {
      status: 'factory_stock',
      start_date: null,
      end_date: null,
      days_remaining: null,
      months: warrantyMonths,
    };
  }
  const start = String(dispatchDateStr).slice(0, 10);
  const end = addMonthsToDateStr(start, warrantyMonths);
  const today = getTodayIST();
  const endMs = end ? new Date(`${end}T00:00:00Z`).getTime() : 0;
  const todayMs = new Date(`${today}T00:00:00Z`).getTime();
  const daysRemaining = endMs ? Math.ceil((endMs - todayMs) / (1000 * 60 * 60 * 24)) : null;

  return {
    status: daysRemaining !== null && daysRemaining >= 0 ? 'in_warranty' : 'out_of_warranty',
    start_date: start,
    end_date: end,
    days_remaining: daysRemaining,
    months: warrantyMonths,
  };
}

export function cleanSerialInput(rawInput = '') {
  let clean = String(rawInput || '').replace(/^[-+]/, '').trim();
  let serialToken = clean;
  if (clean.includes('|')) {
    const parts = clean.split('|').map((s) => s.trim()).filter(Boolean);
    serialToken = parts[parts.length - 1] || clean;
  } else if (clean.includes('#')) {
    const parts = clean.split('#');
    serialToken = (parts[parts.length - 1] || clean).trim();
  }
  serialToken = serialToken.replace(/^[#\-_\s]+/, '').toUpperCase();
  return { rawInput: clean, serialToken };
}

function buildGeneratedBatchSerial({ batchToken = '', seqNum = 1, mode = 'batch', modelBaseQr = '', payloadTag = 'JSP' }) {
  if (mode === 'single') {
    const serialNumber = String(seqNum).padStart(6, '0');
    const cleanBase = String(modelBaseQr || '').trim();
    const rawQr = cleanBase ? `${cleanBase}-${serialNumber}` : `${payloadTag}|${serialNumber}`;
    return { serialNumber, rawQr };
  }
  const padded = String(seqNum).padStart(3, '0');
  const cleanBatch = String(batchToken || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  const serialNumber = cleanBatch ? `${cleanBatch}-${padded}` : padded;
  const rawQr = `${payloadTag}|${modelBaseQr}|${serialNumber}`;
  return { serialNumber, rawQr };
}

async function trySqlInsertSerials(adminDb, rows) {
  if (isFeatureDisabled('serial_registry_table') || rows.length === 0) return false;
  try {
    const { error } = await adminDb
      .from('cooler_serial_registry')
      .upsert(rows, { onConflict: 'unique_key', ignoreDuplicates: false });
    if (!error) return true;
    if (isMissingSchemaError(error)) {
      markFeatureDisabled('serial_registry_table', 5 * 60 * 1000);
      return false;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Registers an allocated QR serial batch/range cleanly in DB + Storage fallback.
 */
export async function registerPrintedSerialBatch(
  adminDb,
  {
    model,
    plant,
    startSeq,
    endSeq,
    batchToken = '',
    brandHeader = '',
    payloadTag = 'JSP',
    modelBaseQr = '',
    employee,
    mode = 'batch',
  }
) {
  const nowIso = new Date().toISOString();
  const count = Math.max(1, endSeq - startSeq + 1);
  const resolvedPlant = normalizePlant(plant || resolveModelManufacturingPlant(model, DEFAULT_PLANT_ID));
  const resolvedModelQr = String(modelBaseQr || model?.qr_data || model?.code || '').trim();
  const batchRecord = {
    id: `batch_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    batch_token: batchToken || `${getTodayIST().replace(/-/g, '').slice(2)}-SN`,
    mode,
    model_id: model.id,
    model_code: model.code,
    model_name: model.name || model.code,
    qr_data: resolvedModelQr,
    plant: resolvedPlant,
    brand_header: brandHeader || 'JOSPO AIR COOLERS',
    start_seq: startSeq,
    end_seq: endSeq,
    count,
    printed_at: nowIso,
    printed_by: employee?.id || null,
    printed_by_name: employee?.name || 'Staff',
  };

  const rowsToRegister = [];
  for (let seq = startSeq; seq <= endSeq; seq += 1) {
    const { serialNumber, rawQr } = buildGeneratedBatchSerial({
      batchToken: batchRecord.batch_token,
      seqNum: seq,
      mode,
      modelBaseQr: resolvedModelQr,
      payloadTag,
    });
    const uniqueKey = formatQrSerialUniqueKey(resolvedModelQr, model.code, serialNumber);
    rowsToRegister.push({
      serial_number: serialNumber,
      unique_key: uniqueKey || `${model.code}::${serialNumber}`,
      raw_qr: rawQr,
      model_id: model.id,
      model_code: model.code,
      qr_data: resolvedModelQr,
      plant: resolvedPlant,
      batch_token: batchRecord.batch_token,
      brand_header: batchRecord.brand_header,
      status: 'printed',
      printed_at: nowIso,
      printed_by: employee?.id || null,
      printed_by_name: employee?.name || 'Staff',
      warranty_months: DEFAULT_WARRANTY_MONTHS,
      updated_at: nowIso,
    });
  }

  // 1. Store printed batch index in Storage (fast chronological batch log even without extra SQL tables)
  try {
    const batches = await readStorageJson(adminDb, 'batches/index.json', []);
    const nextBatches = [batchRecord, ...(Array.isArray(batches) ? batches : [])].slice(0, 600);
    await writeStorageJson(adminDb, 'batches/index.json', nextBatches);
  } catch (e) {
    console.warn('Serial batch index write note:', e?.message);
  }

  // 2. Try relational DB table first
  const sqlSaved = await trySqlInsertSerials(
    adminDb,
    rowsToRegister.map(({ printed_by_name, ...dbRow }) => dbRow)
  );

  // 3. Always sync per-model storage registry if SQL table is absent
  if (!sqlSaved) {
    try {
      const modelPath = `serials/by-model/${model.id}.json`;
      const existingMap = await readStorageJson(adminDb, modelPath, {});
      const mapObj = existingMap && typeof existingMap === 'object' && !Array.isArray(existingMap) ? existingMap : {};
      for (const r of rowsToRegister) {
        mapObj[r.serial_number] = {
          ...(mapObj[r.serial_number] || {}),
          ...r,
        };
      }
      await writeStorageJson(adminDb, modelPath, mapObj);
    } catch (e) {
      console.warn('Serial storage registry write note:', e?.message);
    }
  }

  invalidateCache('warranty_', 'serial_batches_');
  return {
    batch: batchRecord,
    serials: rowsToRegister.map((r) => ({
      serial_number: r.serial_number,
      raw_qr: r.raw_qr,
      unique_key: r.unique_key,
    })),
  };
}

/**
 * Tag production attribution (production_entry_id, contractor_name, produced_date) on printed serials.
 */
export async function tagProductionSerials(
  adminDb,
  {
    entryId,
    model,
    plant,
    contractorName = '',
    producedDate = getTodayIST(),
    batchToken = '',
    startSeq = null,
    endSeq = null,
    serialNumbers = [],
  }
) {
  if (!model?.id) return { tagged: 0 };
  const resolvedPlant = normalizePlant(plant || resolveModelManufacturingPlant(model, DEFAULT_PLANT_ID));
  const nowIso = new Date().toISOString();
  const targetSerials = new Set(
    (Array.isArray(serialNumbers) ? serialNumbers : [])
      .map((s) => String(s || '').replace(/^[#\-_\s]+/, '').trim().toUpperCase())
      .filter(Boolean)
  );

  if (batchToken && startSeq && endSeq && Number(endSeq) >= Number(startSeq)) {
    const cleanBatch = String(batchToken).trim().toUpperCase();
    for (let seq = Number(startSeq); seq <= Math.min(Number(endSeq), Number(startSeq) + 499); seq += 1) {
      targetSerials.add(`${cleanBatch}-${String(seq).padStart(3, '0')}`);
    }
  }

  if (targetSerials.size === 0) return { tagged: 0 };

  const serialList = Array.from(targetSerials);
  const patchMeta = {
    status: 'produced',
    production_entry_id: entryId,
    contractor_name: contractorName || null,
    produced_date: producedDate,
    qc_status: 'pass',
    plant: resolvedPlant,
    updated_at: nowIso,
  };

  let sqlUpdated = false;
  if (!isFeatureDisabled('serial_registry_table')) {
    try {
      const upsertRows = serialList.map((sn) => ({
        serial_number: sn,
        unique_key: formatQrSerialUniqueKey(model.qr_data, model.code, sn) || `${model.code}::${sn}`,
        model_id: model.id,
        model_code: model.code,
        qr_data: model.qr_data || model.code,
        ...patchMeta,
      }));
      const { error } = await adminDb
        .from('cooler_serial_registry')
        .upsert(upsertRows, { onConflict: 'unique_key', ignoreDuplicates: false });
      if (!error) sqlUpdated = true;
      else if (isMissingSchemaError(error)) markFeatureDisabled('serial_registry_table', 5 * 60 * 1000);
    } catch {}
  }

  if (!sqlUpdated) {
    try {
      const modelPath = `serials/by-model/${model.id}.json`;
      const mapObj = await readStorageJson(adminDb, modelPath, {});
      for (const sn of serialList) {
        const prev = mapObj[sn] || {
          serial_number: sn,
          unique_key: formatQrSerialUniqueKey(model.qr_data, model.code, sn) || `${model.code}::${sn}`,
          model_id: model.id,
          model_code: model.code,
          qr_data: model.qr_data || model.code,
        };
        mapObj[sn] = { ...prev, ...patchMeta };
      }
      await writeStorageJson(adminDb, modelPath, mapObj);
    } catch (e) {
      console.warn('tagProductionSerials storage note:', e?.message);
    }
  }

  invalidateCache('warranty_');
  return { tagged: serialList.length, serials: serialList };
}

/**
 * Sync dispatch status ('dispatched' or revert to 'in_stock') onto serial registry without failing dispatch flow.
 */
export async function syncDispatchSerialLifecycle(
  adminDb,
  { dispatch, serialEntries = [], action = 'dispatch' }
) {
  if (!dispatch?.id || !Array.isArray(serialEntries) || serialEntries.length === 0) return;

  const isRevert = action === 'revert';
  const nowIso = new Date().toISOString();
  const dispatchDate = dispatch.dispatch_date || getTodayIST();
  const warrantyEnd = addMonthsToDateStr(dispatchDate, DEFAULT_WARRANTY_MONTHS);

  const byModel = new Map();
  for (const s of serialEntries) {
    if (!s?.model_id || !s?.serial_number) continue;
    if (!byModel.has(s.model_id)) byModel.set(s.model_id, []);
    byModel.get(s.model_id).push(s);
  }

  if (!isFeatureDisabled('serial_registry_table')) {
    try {
      if (isRevert) {
        await adminDb
          .from('cooler_serial_registry')
          .update({
            status: 'in_stock',
            dispatch_id: null,
            party_name: null,
            dispatched_at: null,
            warranty_start_date: null,
            warranty_end_date: null,
            updated_at: nowIso,
          })
          .eq('dispatch_id', dispatch.id);
      } else {
        const rows = serialEntries
          .filter((s) => s?.model_id && s?.serial_number)
          .map((s) => ({
            serial_number: s.serial_number,
            unique_key: s.unique_key || formatQrSerialUniqueKey(s.qr_data, s.model_code, s.serial_number),
            raw_qr: s.raw_qr || null,
            model_id: s.model_id,
            model_code: s.model_code || 'COOLER',
            qr_data: s.qr_data || null,
            plant: normalizePlant(s.loaded_plant || dispatch.from_location || DEFAULT_PLANT_ID),
            status: 'dispatched',
            dispatch_id: dispatch.id,
            party_name: dispatch.destination || null,
            dispatched_at: dispatch.confirmed_at || nowIso,
            warranty_months: DEFAULT_WARRANTY_MONTHS,
            warranty_start_date: dispatchDate,
            warranty_end_date: warrantyEnd,
            updated_at: nowIso,
          }));
        if (rows.length > 0) {
          const { error } = await adminDb
            .from('cooler_serial_registry')
            .upsert(rows, { onConflict: 'unique_key', ignoreDuplicates: false });
          if (!error) return;
          if (isMissingSchemaError(error)) markFeatureDisabled('serial_registry_table', 5 * 60 * 1000);
        }
      }
    } catch {}
  }

  // Fallback Storage Registry update
  for (const [modelId, list] of byModel.entries()) {
    try {
      const modelPath = `serials/by-model/${modelId}.json`;
      const mapObj = await readStorageJson(adminDb, modelPath, {});
      for (const s of list) {
        const sn = String(s.serial_number).toUpperCase();
        const prev = mapObj[sn] || {
          serial_number: sn,
          unique_key: s.unique_key || formatQrSerialUniqueKey(s.qr_data, s.model_code, sn),
          raw_qr: s.raw_qr || '',
          model_id: modelId,
          model_code: s.model_code || '',
          qr_data: s.qr_data || '',
        };
        if (isRevert) {
          if (prev.dispatch_id === dispatch.id) {
            mapObj[sn] = {
              ...prev,
              status: prev.produced_date ? 'produced' : 'in_stock',
              dispatch_id: null,
              party_name: null,
              dispatched_at: null,
              warranty_start_date: null,
              warranty_end_date: null,
              updated_at: nowIso,
            };
          }
        } else {
          mapObj[sn] = {
            ...prev,
            plant: prev.plant || normalizePlant(s.loaded_plant || dispatch.from_location || DEFAULT_PLANT_ID),
            status: 'dispatched',
            dispatch_id: dispatch.id,
            party_name: dispatch.destination || '',
            dispatched_at: dispatch.confirmed_at || nowIso,
            warranty_months: DEFAULT_WARRANTY_MONTHS,
            warranty_start_date: dispatchDate,
            warranty_end_date: warrantyEnd,
            updated_at: nowIso,
          };
        }
      }
      await writeStorageJson(adminDb, modelPath, mapObj);
    } catch {}
  }
  invalidateCache('warranty_');
}

async function loadRmaClaimsList(adminDb) {
  if (!isFeatureDisabled('warranty_rma_table')) {
    try {
      const { data, error } = await adminDb
        .from('warranty_rma_claims')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(300);
      if (!error && Array.isArray(data)) {
        return { source: 'sql', claims: data };
      }
      if (error && isMissingSchemaError(error)) {
        markFeatureDisabled('warranty_rma_table', 5 * 60 * 1000);
      }
    } catch {}
  }
  const stored = await readStorageJson(adminDb, 'rma/claims.json', []);
  return { source: 'storage', claims: Array.isArray(stored) ? stored : [] };
}

async function saveRmaClaimRecord(adminDb, claimRow, isUpdate = false) {
  if (!isFeatureDisabled('warranty_rma_table')) {
    try {
      const res = isUpdate
        ? await adminDb.from('warranty_rma_claims').update(claimRow).eq('id', claimRow.id).select().single()
        : await adminDb.from('warranty_rma_claims').insert(claimRow).select().single();
      if (!res.error && res.data) return res.data;
      if (res.error && isMissingSchemaError(res.error)) {
        markFeatureDisabled('warranty_rma_table', 5 * 60 * 1000);
      }
    } catch {}
  }
  const existing = await readStorageJson(adminDb, 'rma/claims.json', []);
  const list = Array.isArray(existing) ? existing : [];
  let next;
  if (isUpdate) {
    next = list.map((c) => (c.id === claimRow.id ? { ...c, ...claimRow } : c));
  } else {
    next = [claimRow, ...list];
  }
  await writeStorageJson(adminDb, 'rma/claims.json', next.slice(0, 1000));
  return claimRow;
}

/**
 * Full 5-stage Factory-to-Customer Serial & Warranty Lifecycle Lookup.
 */
export async function lookupSerialFullLifecycle(adminDb, rawInput, { plantScope = null } = {}) {
  const { rawInput: cleanRaw, serialToken } = cleanSerialInput(rawInput);
  if (!serialToken && !cleanRaw) return [];

  // Load active models once to help parse QR payloads cleanly and map manufacturing plants
  let { data: catalogModels } = await adminDb
    .from('cooler_models')
    .select('id, name, code, qr_data, description, manufacturing_plant, is_active');
  if (!catalogModels) {
    const fbModels = await adminDb
      .from('cooler_models')
      .select('id, name, code, qr_data, description, is_active');
    catalogModels = fbModels.data || [];
  }
  const activeCoolerModels = (catalogModels || []).filter((m) => !isRawMaterialModel(m));
  const modelById = new Map(activeCoolerModels.map((m) => [m.id, m]));
  const qrParsed = parseScannedQr(cleanRaw, activeCoolerModels);
  const effectiveSerial = (qrParsed?.serialNumber || serialToken || '').toUpperCase();
  const safeQ = sanitizePostgrestSearch(effectiveSerial);

  const combinedResults = [];
  const dedupeKey = new Set();

  // 1. Check printed batches & storage/SQL registry
  const batches = await readStorageJson(adminDb, 'batches/index.json', []);
  const matchedBatches = [];
  for (const b of Array.isArray(batches) ? batches : []) {
    if (plantScope && plantScope !== ALL_PLANTS_ID && normalizePlant(b.plant) !== plantScope) continue;
    const prefix = String(b.batch_token || '').toUpperCase();
    if (
      (prefix && effectiveSerial.startsWith(`${prefix}-`)) ||
      String(b.model_code || '').toUpperCase() === effectiveSerial ||
      String(b.batch_token || '').toUpperCase() === effectiveSerial
    ) {
      matchedBatches.push(b);
    }
  }

  // Try SQL serial registry
  let registryMatches = [];
  if (!isFeatureDisabled('serial_registry_table') && safeQ) {
    try {
      const { data: sqlRegs, error: sqlRegErr } = await adminDb
        .from('cooler_serial_registry')
        .select('*')
        .or(`serial_number.ilike.%${safeQ}%,unique_key.ilike.%${safeQ}%,raw_qr.ilike.%${safeQ}%,model_code.ilike.%${safeQ}%`)
        .order('updated_at', { ascending: false })
        .limit(40);
      if (!sqlRegErr && Array.isArray(sqlRegs)) {
        registryMatches = sqlRegs;
      } else if (sqlRegErr && isMissingSchemaError(sqlRegErr)) {
        markFeatureDisabled('serial_registry_table', 5 * 60 * 1000);
      }
    } catch {}
  }

  // If SQL missing or empty, check Storage model registries (matched model first, plus any matching batches)
  if (registryMatches.length === 0) {
    const candidateModelIds = new Set();
    if (qrParsed?.matchedModel?.id) candidateModelIds.add(qrParsed.matchedModel.id);
    for (const b of matchedBatches) {
      if (b.model_id) candidateModelIds.add(b.model_id);
    }
    for (const mid of candidateModelIds) {
      const mapObj = await readStorageJson(adminDb, `serials/by-model/${mid}.json`, {});
      for (const rec of Object.values(mapObj || {})) {
        if (!rec) continue;
        const matchStr = `${rec.serial_number || ''} ${rec.unique_key || ''} ${rec.raw_qr || ''} ${rec.model_code || ''}`.toUpperCase();
        if (matchStr.includes(effectiveSerial)) {
          registryMatches.push(rec);
        }
      }
    }
  }

  // 2. Query dispatch_serials + dispatches remarks history
  const dispatchHits = [];
  if (safeQ) {
    let { data: dbSerials, error: dsErr } = await adminDb
      .from('dispatch_serials')
      .select(`
        id, dispatch_id, model_id, model_code, qr_data, raw_qr, serial_number, unique_key, loaded_plant, is_active, created_at,
        dispatches(id, vehicle_number, destination, from_location, dispatch_date, status, challan_number, driver_name, lr_number, invoice_number, remarks)
      `)
      .or(`serial_number.ilike.%${safeQ}%,unique_key.ilike.%${safeQ}%,raw_qr.ilike.%${safeQ}%,model_code.ilike.%${safeQ}%`)
      .order('created_at', { ascending: false })
      .limit(40);

    if (dsErr && (dsErr.code === 'PGRST204' || dsErr.code === '42703' || dsErr.message?.includes('qr_data') || dsErr.message?.includes('raw_qr'))) {
      const fbDs = await adminDb
        .from('dispatch_serials')
        .select(`
          id, dispatch_id, model_id, model_code, serial_number, unique_key, loaded_plant, is_active, created_at,
          dispatches(id, vehicle_number, destination, from_location, dispatch_date, status, challan_number, driver_name, lr_number, remarks)
        `)
        .or(`serial_number.ilike.%${safeQ}%,unique_key.ilike.%${safeQ}%,model_code.ilike.%${safeQ}%`)
        .order('created_at', { ascending: false })
        .limit(40);
      dbSerials = fbDs.data;
      dsErr = fbDs.error;
    }

    if (!dsErr && Array.isArray(dbSerials)) {
      for (const row of dbSerials) {
        dispatchHits.push({
          model_id: row.model_id,
          model_code: row.model_code,
          qr_data: row.qr_data,
          raw_qr: row.raw_qr,
          serial_number: row.serial_number,
          unique_key: row.unique_key,
          loaded_plant: row.loaded_plant || row.dispatches?.from_location || '',
          is_active: row.is_active !== false,
          dispatch: row.dispatches || {},
        });
      }
    }

    if (dispatchHits.length === 0) {
      const { data: remarkDispatches } = await adminDb
        .from('dispatches')
        .select('id, vehicle_number, destination, from_location, dispatch_date, status, remarks, challan_number, lr_number')
        .ilike('remarks', `%${effectiveSerial}%`)
        .order('created_at', { ascending: false })
        .limit(40);
      for (const d of remarkDispatches || []) {
        const list = resolveDispatchSerialsList(d);
        for (const item of list) {
          if (
            `${item.serial_number || ''} ${item.unique_key || ''} ${item.raw_qr || ''} ${item.model_code || ''}`
              .toUpperCase()
              .includes(effectiveSerial)
          ) {
            dispatchHits.push({
              model_id: item.model_id || null,
              model_code: item.model_code,
              qr_data: item.qr_data,
              raw_qr: item.raw_qr,
              serial_number: item.serial_number,
              unique_key: item.unique_key,
              loaded_plant: item.loaded_plant || d.from_location || '',
              is_active: d.status !== 'cancelled',
              dispatch: d,
            });
          }
        }
      }
    }
  }

  // 3. Load RMA claims matching serial
  const { claims: allRmaClaims } = await loadRmaClaimsList(adminDb);
  const matchingClaims = allRmaClaims.filter((c) => {
    const s = `${c.serial_number || ''} ${c.unique_key || ''} ${c.model_code || ''}`.toUpperCase();
    return s.includes(effectiveSerial);
  });

  // Index registry & dispatch hits into unified keys
  const regByKey = new Map();
  for (const r of registryMatches) {
    const k = `${r.model_code || ''}::${r.serial_number}`.toUpperCase();
    regByKey.set(k, r);
  }

  const pushLifecycleEntry = async ({ reg = null, dHit = null }) => {
    const d = dHit?.dispatch || {};
    const mId = reg?.model_id || dHit?.model_id || null;
    const modelMeta = mId ? modelById.get(mId) : activeCoolerModels.find((m) => m.code === (reg?.model_code || dHit?.model_code));
    const serialNumber = (dHit?.serial_number || reg?.serial_number || '').toUpperCase();
    const modelCode = dHit?.model_code || reg?.model_code || modelMeta?.code || '';
    const uniqueKey = dHit?.unique_key || reg?.unique_key || formatQrSerialUniqueKey(modelMeta?.qr_data, modelCode, serialNumber);
    const entryPlant = normalizePlant(
      reg?.plant ||
        dHit?.loaded_plant ||
        d.from_location ||
        (modelMeta ? resolveModelManufacturingPlant(modelMeta) : DEFAULT_PLANT_ID)
    );

    if (plantScope && plantScope !== ALL_PLANTS_ID && entryPlant !== plantScope) {
      return;
    }

    const dedupeToken = `${d.id || 'NO_DISPATCH'}::${uniqueKey || serialNumber}`;
    if (dedupeKey.has(dedupeToken)) return;
    dedupeKey.add(dedupeToken);

    const mfgPlant = modelMeta ? resolveModelManufacturingPlant(modelMeta) : entryPlant;

    // Resolve production attribution: exact production_entry_id first, otherwise recent production rows for that model+plant
    let exactProd = null;
    let candidateThekedars = [];
    if (reg?.production_entry_id) {
      const { data: pRow } = await adminDb
        .from('production_entries')
        .select('id, production_date, contractor_name, manpower, plant, remarks')
        .eq('id', reg.production_entry_id)
        .maybeSingle();
      if (pRow) exactProd = pRow;
    }
    if (!exactProd && modelMeta?.id) {
      let prodQ = adminDb
        .from('production_entries')
        .select('id, production_date, contractor_name, manpower, plant, remarks')
        .eq('model_id', modelMeta.id)
        .order('production_date', { ascending: false })
        .limit(5);
      if (d.dispatch_date) prodQ = prodQ.lte('production_date', d.dispatch_date);
      const { data: pList } = await prodQ;
      candidateThekedars = (pList || [])
        .filter((p) => !p.plant || normalizePlant(p.plant) === mfgPlant)
        .map((p) => ({
          production_date: p.production_date,
          contractor_name:
            p.contractor_name ||
            p.remarks?.match(/\[(?:Thekedar|Contractor):\s*([^\]]+)\]/i)?.[1] ||
            'General Assembly',
          manpower: p.manpower || null,
        }));
    }

    const unitClaims = matchingClaims.filter(
      (c) =>
        String(c.serial_number || '').toUpperCase() === serialNumber &&
        (!c.model_code || c.model_code === modelCode)
    );
    const latestClaim = unitClaims[0] || null;
    const isCancelledDispatch = d.status === 'cancelled';
    const warranty = evaluateWarrantyCoverage(
      !isCancelledDispatch && d.dispatch_date ? d.dispatch_date : reg?.warranty_start_date || null,
      reg?.warranty_months || DEFAULT_WARRANTY_MONTHS
    );

    let lifecycleStage = reg?.status || 'in_stock';
    if (latestClaim) {
      lifecycleStage =
        latestClaim.resolution_bucket === 'repair'
          ? 'returned_repair'
          : latestClaim.resolution_bucket === 'damaged'
          ? 'returned_damaged'
          : latestClaim.resolution_bucket === 'scrapped'
          ? 'scrapped'
          : 'returned_resellable';
    } else if (d.id && !isCancelledDispatch) {
      lifecycleStage = isVehicleInward(d) ? 'in_stock' : 'dispatched';
    }

    combinedResults.push({
      id: dedupeToken,
      serial_number: serialNumber,
      unique_key: uniqueKey,
      raw_qr: dHit?.raw_qr || reg?.raw_qr || '',
      model_id: modelMeta?.id || mId || null,
      model_code: modelCode,
      model_name: modelMeta?.name || modelCode || 'Cooler',
      qr_data: dHit?.qr_data || reg?.qr_data || modelMeta?.qr_data || '',
      manufactured_plant: mfgPlant,
      loaded_plant: entryPlant,
      lifecycle_stage: lifecycleStage,
      is_legacy_static: String(serialNumber).startsWith('SCAN-'),
      // Print Stage
      batch_token: reg?.batch_token || null,
      brand_header: reg?.brand_header || null,
      printed_at: reg?.printed_at || null,
      printed_by_name: reg?.printed_by_name || null,
      // Production Stage
      contractor_name: exactProd?.contractor_name || reg?.contractor_name || candidateThekedars[0]?.contractor_name || null,
      contractor_attribution_type: exactProd || reg?.contractor_name ? 'exact_tagged' : candidateThekedars.length > 0 ? 'recent_model_production' : 'unassigned',
      produced_date: exactProd?.production_date || reg?.produced_date || candidateThekedars[0]?.production_date || null,
      recent_thekedars: candidateThekedars,
      qc_status: exactProd || reg?.qc_status === 'pass' ? 'pass' : 'pending',
      // Dispatch Stage
      dispatch_id: !isCancelledDispatch ? d.id || null : null,
      vehicle_number: !isCancelledDispatch ? d.vehicle_number || '' : '',
      destination: !isCancelledDispatch ? d.destination || '' : '',
      dispatch_date: !isCancelledDispatch ? d.dispatch_date || '' : '',
      status: d.status || (reg ? reg.status : ''),
      challan_number: d.id ? resolveDispatchChallanNumber(d) : '',
      driver_name: d.driver_name || '',
      lr_number: d.lr_number || '',
      invoice_number: d.invoice_number || '',
      is_active: d.id ? dHit.is_active && !isCancelledDispatch : true,
      // Warranty & Return Stage
      warranty,
      rma_claims: unitClaims,
      latest_rma: latestClaim,
    });
  };

  for (const hit of dispatchHits) {
    const k = `${hit.model_code || ''}::${hit.serial_number}`.toUpperCase();
    await pushLifecycleEntry({ reg: regByKey.get(k) || null, dHit: hit });
    regByKey.delete(k);
  }
  for (const reg of regByKey.values()) {
    await pushLifecycleEntry({ reg, dHit: null });
  }

  return combinedResults;
}

/**
 * Create a Customer Return / Warranty RMA claim & route unit to separate Stock Bucket:
 * - 'resellable': adds +1 back to sellable good stock + releases outward dispatch_serials lock
 * - 'repair': adds +1 to `${plant}_REPAIR` holding bucket (isolated from sellable stock)
 * - 'damaged': adds +1 to `${plant}_DAMAGED` holding bucket (isolated from sellable stock)
 */
export async function createWarrantyRmaClaim(
  adminDb,
  {
    rawQrOrSerial = '',
    serial_number = '',
    model_id = null,
    plant,
    bucket = 'repair', // 'repair' | 'damaged' | 'resellable'
    issue_description = '',
    party_name = '',
    customer_name = '',
    customer_phone = '',
    notes = '',
    employee,
  }
) {
  const cleanBucket = ['repair', 'damaged', 'resellable'].includes(String(bucket).toLowerCase())
    ? String(bucket).toLowerCase()
    : 'repair';
  const targetPlant = normalizePlant(plant || DEFAULT_PLANT_ID);

  // Lookup full history before creating claim
  const lookupQuery = rawQrOrSerial || serial_number;
  const matches = lookupQuery ? await lookupSerialFullLifecycle(adminDb, lookupQuery) : [];
  const bestMatch = matches.find((m) => (!model_id || m.model_id === model_id)) || matches[0] || null;

  let modelRow = null;
  const resolvedModelId = model_id || bestMatch?.model_id || null;
  if (resolvedModelId) {
    const { data: mData } = await adminDb
      .from('cooler_models')
      .select('id, name, code, qr_data, description, manufacturing_plant')
      .eq('id', resolvedModelId)
      .maybeSingle();
    modelRow = mData || null;
  }
  if (!modelRow) {
    throw new Error('Please select or scan a valid cooler model for this Warranty / Return entry.');
  }

  const cleanSn = (bestMatch?.serial_number || cleanSerialInput(serial_number || rawQrOrSerial).serialToken || `RMA-${Date.now().toString(36).toUpperCase()}`);
  const uniqueKey = bestMatch?.unique_key || formatQrSerialUniqueKey(modelRow.qr_data, modelRow.code, cleanSn);
  const resolvedParty = String(party_name || bestMatch?.destination || '').trim();
  const warrantyStatus = bestMatch?.warranty?.status || (bestMatch?.dispatch_date ? evaluateWarrantyCoverage(bestMatch.dispatch_date).status : 'factory_stock');
  const mfgPlant = bestMatch?.manufactured_plant || resolveModelManufacturingPlant(modelRow);

  const claimId =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `rma_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const nowIso = new Date().toISOString();
  const claimRow = {
    id: claimId,
    serial_number: cleanSn,
    unique_key: uniqueKey,
    model_id: modelRow.id,
    model_code: modelRow.code,
    model_name: modelRow.name,
    plant: targetPlant,
    source_dispatch_id: bestMatch?.dispatch_id || null,
    party_name: resolvedParty || null,
    customer_name: String(customer_name || '').trim() || null,
    customer_phone: String(customer_phone || '').trim() || null,
    issue_description: String(issue_description || '').trim() || 'Warranty / Return Inspection',
    resolution_bucket: cleanBucket,
    warranty_status: warrantyStatus,
    contractor_name: bestMatch?.contractor_name || null,
    produced_date: bestMatch?.produced_date || null,
    manufactured_plant: mfgPlant,
    dispatch_date: bestMatch?.dispatch_date || null,
    challan_number: bestMatch?.challan_number || null,
    handled_by: employee?.id || null,
    handled_by_name: employee?.name || 'Staff',
    notes: String(notes || '').trim() || null,
    created_at: nowIso,
    updated_at: nowIso,
  };

  // Update stock bucket atomically
  const stockPlant =
    cleanBucket === 'resellable' ? targetPlant : getRmaBucketStoragePlant(targetPlant, cleanBucket);
  const bucketTag =
    cleanBucket === 'resellable'
      ? '[RMA_RESELLABLE]'
      : `[${stockPlant}] [RMA_${cleanBucket.toUpperCase()}]`;

  const txPayload = {
    model_id: modelRow.id,
    transaction_type: 'adjustment',
    quantity: 1,
    reference_id: claimId,
    employee_id: employee.id,
    plant: stockPlant,
    notes: `${bucketTag} RMA Return SN:${cleanSn} from ${resolvedParty || customer_name || 'Party'} (${claimRow.issue_description})`,
  };
  let txRes = await adminDb.from('stock_transactions').insert(txPayload);
  if (txRes.error && (txRes.error.code === 'PGRST204' || txRes.error.message?.includes('plant'))) {
    delete txPayload.plant;
    const fbTx = await adminDb.from('stock_transactions').insert(txPayload);
    if (fbTx.error) throw fbTx.error;
  } else if (txRes.error) {
    throw txRes.error;
  }

  // If resellable, release active outward dispatch lock so unit can be re-dispatched cleanly
  if (cleanBucket === 'resellable' && uniqueKey) {
    try {
      const keys = buildUnitUniquenessKeys({
        modelCode: modelRow.code,
        qrData: modelRow.qr_data,
        serialNumber: cleanSn,
        rawQr: rawQrOrSerial,
      });
      await adminDb
        .from('dispatch_serials')
        .update({ is_active: false })
        .in('unique_key', Array.from(new Set([uniqueKey, ...keys])))
        .eq('is_active', true);
    } catch {}
  }

  // Sync serial registry status
  const registryStatus =
    cleanBucket === 'resellable'
      ? 'returned_resellable'
      : cleanBucket === 'repair'
      ? 'returned_repair'
      : 'returned_damaged';

  await updateSerialRegistryStatus(adminDb, {
    serialNumber: cleanSn,
    uniqueKey,
    model: modelRow,
    plant: targetPlant,
    status: registryStatus,
    lastReturnBucket: cleanBucket,
    notes: claimRow.issue_description,
  });

  const savedClaim = await saveRmaClaimRecord(adminDb, claimRow, false);
  invalidateCache('warranty_', 'stock_', 'dashboard_', 'reports_', 'agg_stock_', 'models_');
  return savedClaim;
}

async function updateSerialRegistryStatus(adminDb, { serialNumber, uniqueKey, model, plant, status, lastReturnBucket, notes }) {
  const nowIso = new Date().toISOString();
  if (!isFeatureDisabled('serial_registry_table')) {
    try {
      const { error } = await adminDb
        .from('cooler_serial_registry')
        .upsert(
          {
            serial_number: serialNumber,
            unique_key: uniqueKey || formatQrSerialUniqueKey(model?.qr_data, model?.code, serialNumber),
            model_id: model.id,
            model_code: model.code,
            qr_data: model.qr_data || model.code,
            plant: normalizePlant(plant),
            status,
            last_return_bucket: lastReturnBucket || null,
            notes: notes || null,
            updated_at: nowIso,
          },
          { onConflict: 'unique_key', ignoreDuplicates: false }
        );
      if (!error) return;
      if (isMissingSchemaError(error)) markFeatureDisabled('serial_registry_table', 5 * 60 * 1000);
    } catch {}
  }

  try {
    const modelPath = `serials/by-model/${model.id}.json`;
    const mapObj = await readStorageJson(adminDb, modelPath, {});
    const prev = mapObj[serialNumber] || {
      serial_number: serialNumber,
      unique_key: uniqueKey || formatQrSerialUniqueKey(model?.qr_data, model?.code, serialNumber),
      model_id: model.id,
      model_code: model.code,
      qr_data: model.qr_data || model.code,
    };
    mapObj[serialNumber] = {
      ...prev,
      status,
      last_return_bucket: lastReturnBucket || prev.last_return_bucket,
      notes: notes || prev.notes,
      updated_at: nowIso,
    };
    await writeStorageJson(adminDb, modelPath, mapObj);
  } catch {}
}

/**
 * Move a unit out of REPAIR bucket into RESELLABLE (sellable plant stock) or DAMAGED / SCRAPPED bucket.
 */
export async function resolveWarrantyRmaClaim(
  adminDb,
  { claimId, resolutionAction, notes = '', employee }
) {
  const { claims } = await loadRmaClaimsList(adminDb);
  const target = claims.find((c) => c.id === claimId);
  if (!target) {
    throw new Error('Warranty / Return claim record not found.');
  }
  if (target.resolution_bucket !== 'repair' && target.resolution_bucket !== 'damaged') {
    throw new Error(`Claim is already finalized as "${target.resolution_bucket}".`);
  }

  const targetPlant = normalizePlant(target.plant || DEFAULT_PLANT_ID);
  const fromStoragePlant = getRmaBucketStoragePlant(targetPlant, target.resolution_bucket);
  const nowIso = new Date().toISOString();

  let nextBucket = target.resolution_bucket;
  let nextSerialStatus = 'in_stock';
  const txRows = [
    // Deduct -1 out of source auxiliary bucket (REPAIR or DAMAGED)
    {
      model_id: target.model_id,
      transaction_type: 'adjustment',
      quantity: -1,
      reference_id: claimId,
      employee_id: employee.id,
      plant: fromStoragePlant,
      notes: `[${fromStoragePlant}] [RMA_${target.resolution_bucket.toUpperCase()}] Moved out of ${target.resolution_bucket} bucket (SN:${target.serial_number})`,
    },
  ];

  if (resolutionAction === 'move_to_resellable') {
    nextBucket = 'resellable';
    nextSerialStatus = 'returned_resellable';
    txRows.push({
      model_id: target.model_id,
      transaction_type: 'adjustment',
      quantity: 1,
      reference_id: claimId,
      employee_id: employee.id,
      plant: targetPlant,
      notes: `[RMA_RESELLABLE] Repaired & restored to ${targetPlant} sellable stock (SN:${target.serial_number})`,
    });
    if (target.unique_key) {
      try {
        await adminDb
          .from('dispatch_serials')
          .update({ is_active: false })
          .eq('unique_key', target.unique_key)
          .eq('is_active', true);
      } catch {}
    }
  } else if (resolutionAction === 'move_to_damaged' && target.resolution_bucket === 'repair') {
    nextBucket = 'damaged';
    nextSerialStatus = 'returned_damaged';
    const damagedPlant = getRmaBucketStoragePlant(targetPlant, 'damaged');
    txRows.push({
      model_id: target.model_id,
      transaction_type: 'adjustment',
      quantity: 1,
      reference_id: claimId,
      employee_id: employee.id,
      plant: damagedPlant,
      notes: `[${damagedPlant}] [RMA_DAMAGED] Condemned from Repair to Damaged bucket (SN:${target.serial_number})`,
    });
  } else if (resolutionAction === 'scrap') {
    nextBucket = 'scrapped';
    nextSerialStatus = 'scrapped';
  } else {
    throw new Error('Invalid resolution action.');
  }

  let txRes = await adminDb.from('stock_transactions').insert(txRows);
  if (txRes.error && (txRes.error.code === 'PGRST204' || txRes.error.message?.includes('plant'))) {
    const fbRows = txRows.map(({ plant: _p, ...rest }) => rest);
    const fbRes = await adminDb.from('stock_transactions').insert(fbRows);
    if (fbRes.error) throw fbRes.error;
  } else if (txRes.error) {
    throw txRes.error;
  }

  if (target.model_id && target.serial_number) {
    await updateSerialRegistryStatus(adminDb, {
      serialNumber: target.serial_number,
      uniqueKey: target.unique_key,
      model: { id: target.model_id, code: target.model_code, qr_data: '' },
      plant: targetPlant,
      status: nextSerialStatus,
      lastReturnBucket: nextBucket,
      notes: notes || target.notes,
    });
  }

  const updatedClaim = await saveRmaClaimRecord(
    adminDb,
    {
      ...target,
      resolution_bucket: nextBucket,
      resolved_at: nowIso,
      notes: notes ? `${target.notes ? `${target.notes} | ` : ''}${notes}` : target.notes,
      updated_at: nowIso,
    },
    true
  );

  invalidateCache('warranty_', 'stock_', 'dashboard_', 'reports_', 'agg_stock_', 'models_');
  return updatedClaim;
}

/**
 * Dashboard summary for /warranty (RMA claims, QR print batches, Repair & Damaged stock balances).
 */
export async function listWarrantyDashboardData(adminDb, { plant = ALL_PLANTS_ID } = {}) {
  const targetPlant = plant && plant !== ALL_PLANTS_ID ? normalizePlant(plant) : ALL_PLANTS_ID;

  const { claims } = await loadRmaClaimsList(adminDb);
  const rawBatches = await readStorageJson(adminDb, 'batches/index.json', []);
  let bucketTxRes = await fetchAllPaginated(() =>
    adminDb
      .from('stock_transactions')
      .select('id, model_id, quantity, plant, notes, cooler_models(id, name, code)')
      .or('plant.ilike.%_REPAIR,plant.ilike.%_DAMAGED,notes.ilike.%[RMA_REPAIR]%,notes.ilike.%[RMA_DAMAGED]%')
      .order('id', { ascending: true })
  );
  if (bucketTxRes.error && (bucketTxRes.error.code === 'PGRST204' || bucketTxRes.error.message?.includes('plant'))) {
    bucketTxRes = await fetchAllPaginated(() =>
      adminDb
        .from('stock_transactions')
        .select('id, model_id, quantity, notes, cooler_models(id, name, code)')
        .or('notes.ilike.%[RMA_REPAIR]%,notes.ilike.%[RMA_DAMAGED]%')
        .order('id', { ascending: true })
    );
  }

  const scopedClaims = (claims || []).filter((c) => {
    const cPlant = normalizePlant(c.plant || DEFAULT_PLANT_ID);
    return targetPlant === ALL_PLANTS_ID ? cPlant !== 'F37' : cPlant === targetPlant;
  });

  const scopedBatches = (Array.isArray(rawBatches) ? rawBatches : []).filter((b) => {
    const bPlant = normalizePlant(b.plant || DEFAULT_PLANT_ID);
    return targetPlant === ALL_PLANTS_ID ? bPlant !== 'F37' : bPlant === targetPlant;
  });

  const repairByModel = new Map();
  const damagedByModel = new Map();
  let totalRepairQty = 0;
  let totalDamagedQty = 0;

  for (const tx of bucketTxRes.data || []) {
    const rawPl = String(tx.plant || '').toUpperCase();
    const note = String(tx.notes || '').toUpperCase();
    const isRepair = rawPl.endsWith('_REPAIR') || note.includes('[RMA_REPAIR]');
    const isDamaged = rawPl.endsWith('_DAMAGED') || note.includes('[RMA_DAMAGED]');
    if (!isRepair && !isDamaged) continue;

    const basePlant = normalizePlant(rawPl.replace(/_(?:REPAIR|DAMAGED)$/, '') || 'E41 G2');
    if (targetPlant !== ALL_PLANTS_ID && basePlant !== targetPlant) continue;
    if (targetPlant === ALL_PLANTS_ID && basePlant === 'F37') continue;

    const qty = Number(tx.quantity) || 0;
    const targetMap = isRepair ? repairByModel : damagedByModel;
    const prev = targetMap.get(tx.model_id) || {
      model_id: tx.model_id,
      model_name: tx.cooler_models?.name || 'Cooler',
      model_code: tx.cooler_models?.code || '',
      plant: basePlant,
      quantity: 0,
    };
    prev.quantity += qty;
    targetMap.set(tx.model_id, prev);
    if (isRepair) totalRepairQty += qty;
    if (isDamaged) totalDamagedQty += qty;
  }

  return {
    claims: scopedClaims,
    batches: scopedBatches.slice(0, 120),
    buckets_summary: {
      in_repair_count: Math.max(0, totalRepairQty),
      damaged_count: Math.max(0, totalDamagedQty),
      resellable_count: scopedClaims.filter((c) => c.resolution_bucket === 'resellable').length,
      scrapped_count: scopedClaims.filter((c) => c.resolution_bucket === 'scrapped').length,
      printed_batches_count: scopedBatches.length,
      printed_labels_total: scopedBatches.reduce((sum, b) => sum + (Number(b.count) || 0), 0),
      repair_models: Array.from(repairByModel.values()).filter((x) => x.quantity > 0),
      damaged_models: Array.from(damagedByModel.values()).filter((x) => x.quantity > 0),
    },
  };
}
