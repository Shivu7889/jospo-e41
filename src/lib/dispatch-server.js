import { isMissingSchemaError } from './serverCache';
import {
  resolveDispatchChallanNumber,
  resolveDispatchSerialsList,
  buildUnitUniquenessKeys,
  formatQrSerialUniqueKey,
  isVehicleInward,
} from './dispatch';

/**
 * Sanitizes user search input before interpolating into PostgREST .or() filters.
 */
export function sanitizePostgrestSearch(rawValue = '') {
  return String(rawValue || '')
    .replace(/[(),.*"\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Compute current Indian Financial Year suffix (e.g. "26-27" for Apr 2026 - Mar 2027) in IST
 */
function getIndianFyCode() {
  const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const year = istNow.getUTCFullYear();
  const month = istNow.getUTCMonth() + 1; // 1..12
  const startYr = (month >= 4 ? year : year - 1) % 100;
  const endYr = (startYr + 1) % 100;
  return `${String(startYr).padStart(2, '0')}-${String(endYr).padStart(2, '0')}`;
}

/**
 * Generates sequential challan number via Postgres sequence RPC, with FY query fallback
 */
export async function generateNextChallanNumber(adminDb) {
  try {
    const { data, error } = await adminDb.rpc('next_dispatch_challan_number');
    if (!error && typeof data === 'string' && data.trim()) {
      return data.trim();
    }
  } catch (e) {}

  const fy = getIndianFyCode();
  const prefix = `MSA/${fy}/DC/`;
  try {
    const { data: latest, error: colErr } = await adminDb
      .from('dispatches')
      .select('challan_number')
      .like('challan_number', `${prefix}%`)
      .order('created_at', { ascending: false })
      .limit(50);

    if (!colErr) {
      let maxSeq = 0;
      for (const row of latest || []) {
        const numPart = parseInt((row.challan_number || '').split('/').pop() || '0', 10);
        if (!Number.isNaN(numPart) && numPart > maxSeq) maxSeq = numPart;
      }
      return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
    }

    // Fallback when challan_number column is not migrated yet: scan recent remarks metadata
    const { data: recentRemarksRows } = await adminDb
      .from('dispatches')
      .select('remarks')
      .ilike('remarks', `%${encodeURIComponent(prefix)}%`)
      .order('created_at', { ascending: false })
      .limit(50);

    let maxRemarkSeq = 0;
    for (const row of recentRemarksRows || []) {
      const ch = resolveDispatchChallanNumber(row);
      if (ch && ch.startsWith(prefix)) {
        const numPart = parseInt(ch.split('/').pop() || '0', 10);
        if (!Number.isNaN(numPart) && numPart > maxRemarkSeq) maxRemarkSeq = numPart;
      }
    }
    return `${prefix}${String(maxRemarkSeq + 1).padStart(4, '0')}`;
  } catch (e) {
    const uniqueSuffix = `${String(Date.now()).slice(-5)}${String(Math.floor(Math.random() * 90 + 10))}`;
    return `${prefix}${uniqueSuffix}`;
  }
}

/**
 * Resolves or auto-registers a commercial Party record cleanly (gracefully returns null if parties table is absent)
 */
export async function resolveOrUpsertParty(adminDb, {
  party_id = null,
  destination = '',
  dispatch_type = 'party',
  employeeId = null,
  party_gstin = '',
  party_phone = '',
  party_city = '',
  party_address = '',
}) {
  if (dispatch_type !== 'party') return null;
  if (party_id) return party_id;

  const cleanName = String(destination || '').trim();
  if (!cleanName) return null;
  const norm = cleanName.toLowerCase().replace(/\s+/g, ' ');

  try {
    const { data: existing, error: findErr } = await adminDb
      .from('parties')
      .select('id')
      .eq('normalized_name', norm)
      .maybeSingle();

    if (findErr) return null;
    if (existing?.id) return existing.id;

    const { data: created, error: createErr } = await adminDb
      .from('parties')
      .insert({
        name: cleanName,
        normalized_name: norm,
        gstin: party_gstin ? String(party_gstin).trim().toUpperCase() : null,
        phone: party_phone ? String(party_phone).trim() : null,
        city: party_city ? String(party_city).trim() : null,
        address: party_address ? String(party_address).trim() : null,
        created_by: employeeId,
      })
      .select('id')
      .single();

    if (createErr) return null;
    return created?.id || null;
  } catch (e) {
    return null;
  }
}

/**
 * Normalizes serial & QR entries submitted inside items:
 * Supports both item.scanned_qrs ([{ serial_number, model_code, qr_data, raw_qr }]) and item.scanned_serials ([...])
 */
export function buildSerialEntriesFromItems(items = [], modelInfoById = new Map(), fallbackPlant = 'E41 G2') {
  const entries = [];
  const seenKeys = new Set();

  for (const item of items) {
    if (!item) continue;
    const rawQrs = Array.isArray(item.scanned_qrs) ? item.scanned_qrs : [];
    const rawSerials = Array.isArray(item.scanned_serials) ? item.scanned_serials : [];
    if (rawQrs.length === 0 && rawSerials.length === 0) continue;

    const modelMeta = modelInfoById.get(item.model_id);
    const metaCode = typeof modelMeta === 'string' ? modelMeta : modelMeta?.code;
    const metaQrData = typeof modelMeta === 'object' ? modelMeta?.qr_data : '';

    // Always prefer authoritative DB model_code and qr_data to prevent client spoofing
    const defaultCode = (metaCode || item.model_code || '').trim();
    const defaultQrData = (metaQrData || item.qr_data || defaultCode || '').trim();
    const plant = item.loaded_plant || fallbackPlant;

    const qrBySn = new Map();
    for (const q of rawQrs) {
      const sn = String(q?.serial_number || '').replace(/^[#\-_\s]+/, '').trim().toUpperCase();
      if (sn) qrBySn.set(sn, q);
    }

    const orderedSerials = rawSerials.length > 0
      ? rawSerials
      : rawQrs.map((q) => q?.serial_number).filter(Boolean);

    for (const rawSn of orderedSerials) {
      const serialNumber = String(rawSn || '').replace(/^[#\-_\s]+/, '').trim().toUpperCase();
      if (!serialNumber) continue;
      const qrMeta = qrBySn.get(serialNumber) || {};
      const code = String(metaCode || qrMeta.model_code || defaultCode).trim();
      const qrData = String(metaQrData || qrMeta.qr_data || defaultQrData).trim();
      const rawQr = String(qrMeta.raw_qr || '').trim();

      const uniqueKey = formatQrSerialUniqueKey(qrData, code, serialNumber);
      const compositeKey = qrData ? `${qrData}::${code}::${serialNumber}` : uniqueKey;
      const uniquenessKeys = buildUnitUniquenessKeys({
        modelCode: code,
        qrData,
        serialNumber,
        rawQr,
      });

      if (seenKeys.has(uniqueKey) || uniquenessKeys.some((k) => seenKeys.has(k))) continue;
      seenKeys.add(uniqueKey);
      for (const k of uniquenessKeys) seenKeys.add(k);

      entries.push({
        model_id: item.model_id,
        model_code: code || null,
        qr_data: qrData || null,
        raw_qr: rawQr || null,
        serial_number: serialNumber,
        unique_key: uniqueKey,
        composite_key: compositeKey,
        uniqueness_keys: uniquenessKeys,
        loaded_plant: plant,
      });
    }
  }

  return entries;
}

/**
 * Checks whether any unique serial box (by model_code, qr_data, raw_qr, and serial_number)
 * is already active in another non-cancelled truck/dispatch.
 */
export async function checkCrossTruckSerialConflicts(adminDb, serialEntries = [], excludeDispatchId = null) {
  if (!serialEntries || serialEntries.length === 0) return null;
  const uniqueKeys = Array.from(new Set(serialEntries.map((s) => s.unique_key).filter(Boolean)));
  const serialNumbers = Array.from(new Set(serialEntries.map((s) => s.serial_number).filter(Boolean)));
  const allCandidateKeys = new Set();
  for (const s of serialEntries) {
    if (s.unique_key) allCandidateKeys.add(s.unique_key);
    for (const k of s.uniqueness_keys || []) allCandidateKeys.add(k);
  }

  let q1 = adminDb
    .from('dispatch_serials')
    .select(`
      unique_key,
      model_code,
      qr_data,
      raw_qr,
      serial_number,
      dispatch_id,
      dispatches!inner(id, vehicle_number, destination, dispatch_date, status, remarks)
    `)
    .in('unique_key', uniqueKeys)
    .eq('is_active', true)
    .neq('dispatches.status', 'cancelled');
  if (excludeDispatchId) q1 = q1.neq('dispatch_id', excludeDispatchId);
  let { data: conflicts, error } = await q1.limit(10);

  if (error && (error.code === 'PGRST204' || error.code === '42703' || error.message?.includes('qr_data') || error.message?.includes('raw_qr'))) {
    let qFb = adminDb
      .from('dispatch_serials')
      .select(`
        unique_key,
        model_code,
        serial_number,
        dispatch_id,
        dispatches!inner(id, vehicle_number, destination, dispatch_date, status, remarks)
      `)
      .in('unique_key', uniqueKeys)
      .eq('is_active', true)
      .neq('dispatches.status', 'cancelled');
    if (excludeDispatchId) qFb = qFb.neq('dispatch_id', excludeDispatchId);
    const fb = await qFb.limit(10);
    conflicts = fb.data;
    error = fb.error;
  }

  // Also check matching serial_number rows in case qr_data/raw_qr collides across aliases
  if (!error && serialNumbers.length > 0) {
    let { data: snConflicts, error: snErr } = await adminDb
      .from('dispatch_serials')
      .select(`
        unique_key,
        model_code,
        qr_data,
        raw_qr,
        serial_number,
        dispatch_id,
        dispatches!inner(id, vehicle_number, destination, dispatch_date, status, remarks)
      `)
      .in('serial_number', serialNumbers)
      .eq('is_active', true)
      .neq('dispatches.status', 'cancelled')
      .limit(500);
    if (snErr && (snErr.code === 'PGRST204' || snErr.code === '42703' || snErr.message?.includes('qr_data') || snErr.message?.includes('raw_qr'))) {
      const fbSn = await adminDb
        .from('dispatch_serials')
        .select(`
          unique_key,
          model_code,
          serial_number,
          dispatch_id,
          dispatches!inner(id, vehicle_number, destination, dispatch_date, status, remarks)
        `)
        .in('serial_number', serialNumbers)
        .eq('is_active', true)
        .neq('dispatches.status', 'cancelled')
        .limit(500);
      snConflicts = fbSn.data;
    }
    if (Array.isArray(snConflicts) && snConflicts.length > 0) {
      conflicts = [...(conflicts || []), ...snConflicts];
    }
  }

  if (!error && Array.isArray(conflicts)) {
    for (const c of conflicts) {
      if (excludeDispatchId && c.dispatch_id === excludeDispatchId) continue;
      const cKeys = buildUnitUniquenessKeys({
        modelCode: c.model_code || '',
        qrData: c.qr_data || '',
        serialNumber: c.serial_number,
        rawQr: c.raw_qr || '',
      });
      if (!allCandidateKeys.has(c.unique_key) && !cKeys.some((k) => allCandidateKeys.has(k))) continue;

      const d = c.dispatches || {};
      return {
        serial_number: c.serial_number,
        unique_key: c.unique_key,
        dispatch_id: c.dispatch_id,
        vehicle_number: d.vehicle_number || 'Another Truck',
        destination: d.destination || '',
        dispatch_date: d.dispatch_date || '',
        challan_number: resolveDispatchChallanNumber(d),
      };
    }
    return null;
  }

  // Fallback check via recent non-cancelled dispatches that contain Verified Box Serials (when dispatch_serials table is absent)
  try {
    const { data: recentDispatches } = await adminDb
      .from('dispatches')
      .select('id, vehicle_number, destination, dispatch_date, status, from_location, remarks')
      .neq('status', 'cancelled')
      .ilike('remarks', '%Verified Box Serials:%')
      .order('created_at', { ascending: false })
      .limit(1000);

    for (const d of recentDispatches || []) {
      if (excludeDispatchId && d.id === excludeDispatchId) continue;
      if (isVehicleInward(d)) continue;
      const existingList = resolveDispatchSerialsList(d);
      for (const ex of existingList) {
        const exKeys = buildUnitUniquenessKeys({
          modelCode: ex.model_code,
          qrData: ex.qr_data,
          serialNumber: ex.serial_number,
          rawQr: ex.raw_qr,
        });
        if (allCandidateKeys.has(ex.unique_key) || exKeys.some((k) => allCandidateKeys.has(k))) {
          return {
            serial_number: ex.serial_number,
            unique_key: ex.unique_key,
            dispatch_id: d.id,
            vehicle_number: d.vehicle_number || 'Another Truck',
            destination: d.destination || '',
            dispatch_date: d.dispatch_date || '',
            challan_number: resolveDispatchChallanNumber(d),
          };
        }
      }
    }
  } catch (e) {}

  return null;
}

/**
 * Syncs dispatch_serials rows for a dispatch (replaces active serials cleanly; skips safely if table missing)
 */
export async function syncDispatchSerials(adminDb, dispatchId, serialEntries = []) {
  try {
    // Snapshot prior serials first so we can restore them if inserting replacements fails
    const { data: prevRows, error: snapErr } = await adminDb
      .from('dispatch_serials')
      .select('*')
      .eq('dispatch_id', dispatchId);

    if (snapErr && isMissingSchemaError(snapErr)) {
      return { tableMissing: true };
    }

    const { error: delErr } = await adminDb
      .from('dispatch_serials')
      .delete()
      .eq('dispatch_id', dispatchId);

    if (delErr) {
      if (isMissingSchemaError(delErr)) {
        return { tableMissing: true };
      }
      return { error: delErr.message };
    }

    if (serialEntries.length === 0) return { success: true };

    const extendedRows = serialEntries.map((entry) => ({
      dispatch_id: dispatchId,
      model_id: entry.model_id,
      model_code: entry.model_code,
      qr_data: entry.qr_data,
      raw_qr: entry.raw_qr,
      serial_number: entry.serial_number,
      unique_key: entry.unique_key,
      loaded_plant: entry.loaded_plant,
      is_active: true,
    }));

    let { error: insErr } = await adminDb.from('dispatch_serials').insert(extendedRows);
    if (
      insErr &&
      (insErr.code === 'PGRST204' ||
        insErr.code === '42703' ||
        insErr.message?.includes('qr_data') ||
        insErr.message?.includes('raw_qr'))
    ) {
      const baseRows = serialEntries.map((entry) => ({
        dispatch_id: dispatchId,
        model_id: entry.model_id,
        model_code: entry.model_code,
        serial_number: entry.serial_number,
        unique_key: entry.unique_key,
        loaded_plant: entry.loaded_plant,
        is_active: true,
      }));
      const fbRes = await adminDb.from('dispatch_serials').insert(baseRows);
      insErr = fbRes.error;
    }

    if (insErr) {
      if (isMissingSchemaError(insErr)) {
        return { tableMissing: true };
      }
      if (Array.isArray(prevRows) && prevRows.length > 0) {
        const restoreRows = prevRows.map(({ id: _rowId, created_at: _cAt, ...rest }) => rest);
        await adminDb.from('dispatch_serials').insert(restoreRows);
      }
      return { error: insErr.message };
    }
    return { success: true };
  } catch (e) {
    return { tableMissing: true };
  }
}

export async function releaseDispatchSerials(adminDb, dispatchId) {
  try {
    await adminDb
      .from('dispatch_serials')
      .update({ is_active: false })
      .eq('dispatch_id', dispatchId);
  } catch (e) {}
}
