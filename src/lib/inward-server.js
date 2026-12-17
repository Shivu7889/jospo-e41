import { getTodayIST } from '@/lib/date';
import {
  cleanDispatchRemarks,
  formatDispatchErpMeta,
  parseDispatchErpMeta,
  formatQrSerialUniqueKey,
  buildUnitUniquenessKeys,
} from '@/lib/dispatch';
import {
  ALL_PLANTS_ID,
  normalizePlant,
  matchExplicitPlant,
  isOwnerUser,
  isRawMaterialModel,
  resolveModelManufacturingPlant,
  getRmaBucketStoragePlant,
} from '@/lib/plants';

export const INWARD_ALLOWED_PLANTS = ['E41 G2', 'D4', 'C116'];

/**
 * Validates and normalizes Vehicle Inward request payload for POST/PUT.
 */
export async function validateAndPrepareInwardPayload(adminDb, employee, body, existingInwardPlant = null) {
  const isOwner = isOwnerUser(employee);
  const isOwnerOrAdmin = isOwner || employee.role === 'admin';
  const empPlant = employee.plant && employee.plant !== ALL_PLANTS_ID ? matchExplicitPlant(employee.plant) : null;

  const requestedPlantRaw = body.receiving_plant || body.destination_plant || body.to_plant || existingInwardPlant;
  const receivingPlant = isOwnerOrAdmin
    ? (requestedPlantRaw ? matchExplicitPlant(requestedPlantRaw) : empPlant)
    : empPlant;

  if (!receivingPlant || !INWARD_ALLOWED_PLANTS.includes(receivingPlant)) {
    return { error: 'Please select a valid receiving cooler plant (E41 G2, D4, or C116).', status: 400 };
  }
  if (!isOwnerOrAdmin && existingInwardPlant && receivingPlant !== existingInwardPlant) {
    return {
      error: `Unauthorized: This inward entry belongs to ${existingInwardPlant} plant.`,
      status: 403,
    };
  }

  const vehicleNumber = String(body.vehicle_number || '').trim().toUpperCase();
  if (!vehicleNumber) {
    return { error: 'Vehicle / Truck number is required.', status: 400 };
  }

  const dispatchDate = String(body.dispatch_date || body.inward_date || getTodayIST()).trim();
  const rawSourceType = String(body.source_type || 'plant').trim().toLowerCase();
  const sourceType = ['plant', 'party_return', 'vendor'].includes(rawSourceType) ? rawSourceType : 'vendor';

  let sourceLabel = '';
  let sourcePlant = null;
  if (sourceType === 'plant') {
    sourcePlant = matchExplicitPlant(body.source_plant || body.from_location);
    if (!sourcePlant || !INWARD_ALLOWED_PLANTS.includes(sourcePlant)) {
      return { error: 'Please select a valid source plant (E41 G2, D4, or C116).', status: 400 };
    }
    if (sourcePlant === receivingPlant) {
      return {
        error: `Source plant (${sourcePlant}) and receiving plant (${receivingPlant}) cannot be the same.`,
        status: 400,
      };
    }
    sourceLabel = sourcePlant;
  } else {
    const rawName = String(body.source_name || body.from_location || '').trim();
    sourceLabel = rawName || (sourceType === 'party_return' ? 'Party / Dealer Return' : 'External Supplier');
  }

  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (rawItems.length === 0) {
    return { error: 'Please scan or manually add at least one cooler model.', status: 400 };
  }

  const mergedByModel = new Map();
  for (const item of rawItems) {
    const qty = Number(item?.quantity);
    if (!item?.model_id || !Number.isInteger(qty) || qty <= 0) {
      return { error: 'All items must have a valid model and positive whole quantity.', status: 400 };
    }
    if (mergedByModel.has(item.model_id)) {
      const prev = mergedByModel.get(item.model_id);
      prev.quantity += qty;
      if (Array.isArray(item.scanned_serials)) {
        prev.scanned_serials = [...(prev.scanned_serials || []), ...item.scanned_serials];
      }
      if (Array.isArray(item.scanned_qrs)) {
        prev.scanned_qrs = [...(prev.scanned_qrs || []), ...item.scanned_qrs];
      }
    } else {
      mergedByModel.set(item.model_id, {
        ...item,
        quantity: qty,
        scanned_serials: Array.isArray(item.scanned_serials) ? item.scanned_serials : [],
        scanned_qrs: Array.isArray(item.scanned_qrs) ? item.scanned_qrs : [],
      });
    }
  }
  const normalizedItems = Array.from(mergedByModel.values());

  const uniqueModelIds = normalizedItems.map((it) => it.model_id);
  const { data: validModels, error: modelsErr } = await adminDb
    .from('cooler_models')
    .select('id, name, code, qr_data, manufacturing_plant, description, is_active')
    .in('id', uniqueModelIds);

  if (modelsErr) {
    return { error: modelsErr.message, status: 400 };
  }
  const modelById = new Map((validModels || []).map((m) => [m.id, m]));
  const missingId = uniqueModelIds.find((mid) => !modelById.has(mid));
  if (missingId) {
    return { error: `Invalid cooler model ID: ${missingId}`, status: 400 };
  }

  for (const m of validModels || []) {
    if (m.is_active === false) {
      return { error: `Model ${m.code} is inactive.`, status: 400 };
    }
    if (isRawMaterialModel(m)) {
      return { error: `Raw material ${m.code} cannot be received in Cooler Vehicle Inward.`, status: 400 };
    }
    if (resolveModelManufacturingPlant(m) === 'F37') {
      return { error: `F37 honeycomb item ${m.code} cannot be added in Cooler Vehicle Inward.`, status: 400 };
    }
  }

  // Clamp & deduplicate scanned box serials per model cleanly
  const inwardSerials = [];
  const seenKeys = new Set();
  for (const item of normalizedItems) {
    const m = modelById.get(item.model_id);
    const code = String(m.code || item.model_code || '').trim();
    const qrData = String(m.qr_data || code || '').trim();
    const qrBySn = new Map();
    for (const q of item.scanned_qrs || []) {
      const sn = String(q?.serial_number || '').replace(/^[#\-_\s]+/, '').trim().toUpperCase();
      if (sn) qrBySn.set(sn, q);
    }

    const ordered = (item.scanned_serials.length > 0 ? item.scanned_serials : item.scanned_qrs.map((q) => q?.serial_number))
      .filter(Boolean)
      .slice(0, item.quantity);

    const itemCleanSerials = [];
    for (const rawSn of ordered) {
      const serialNumber = String(rawSn || '').replace(/^[#\-_\s]+/, '').trim().toUpperCase();
      if (!serialNumber) continue;
      const meta = qrBySn.get(serialNumber) || {};
      const rawQr = String(meta.raw_qr || '').trim();
      const uniqueKey = formatQrSerialUniqueKey(qrData, code, serialNumber);
      const uKeys = buildUnitUniquenessKeys({ modelCode: code, qrData, serialNumber, rawQr });

      if ((uniqueKey && seenKeys.has(uniqueKey)) || uKeys.some((k) => seenKeys.has(k))) continue;
      if (uniqueKey) seenKeys.add(uniqueKey);
      for (const k of uKeys) seenKeys.add(k);

      itemCleanSerials.push(serialNumber);
      inwardSerials.push({
        model_id: item.model_id,
        model_code: code,
        qr_data: qrData,
        raw_qr: rawQr,
        serial_number: serialNumber,
        unique_key: uniqueKey,
      });
    }
    item.clean_serials = itemCleanSerials;
  }

  const cleanNotes = cleanDispatchRemarks(body.remarks || '').trim();
  const prevMeta = body._existingRemarks ? parseDispatchErpMeta(body._existingRemarks) : {};
  const rawBucket = String(body.return_condition || prevMeta.return_condition || 'resellable')
    .trim()
    .toLowerCase();
  const returnCondition =
    sourceType === 'party_return' && ['resellable', 'repair', 'damaged'].includes(rawBucket)
      ? rawBucket
      : 'resellable';

  const erpMetaTag = formatDispatchErpMeta({
    ...prevMeta,
    driver_name: body.driver_name !== undefined ? body.driver_name : prevMeta.driver_name,
    driver_phone: body.driver_phone !== undefined ? body.driver_phone : prevMeta.driver_phone,
    transporter_name: body.transporter_name !== undefined ? body.transporter_name : prevMeta.transporter_name,
    lr_number: body.lr_number !== undefined ? body.lr_number : prevMeta.lr_number,
    invoice_number: body.invoice_number !== undefined ? body.invoice_number : prevMeta.invoice_number,
    seal_number: body.seal_number !== undefined ? body.seal_number : prevMeta.seal_number,
    inward_source_type: sourceType,
    inward_source: sourceLabel,
    inward_serials: inwardSerials,
    return_condition: sourceType === 'party_return' ? returnCondition : undefined,
  });

  const tags = [
    '[Inward: true]',
    `[InwardPlant: ${receivingPlant}]`,
    `[InwardSourceType: ${sourceType}]`,
    `[InwardSource: ${sourceLabel}]`,
    ...(sourceType === 'party_return' ? [`[ReturnBucket: ${returnCondition}]`] : []),
    `[Plant: ${receivingPlant}]`,
    sourceType === 'plant' ? '[Type: Local]' : '[Type: Party]',
    '[TransferStatus: received]',
  ];
  const compiledRemarks = [tags.join(' '), cleanNotes, erpMetaTag].filter(Boolean).join(' ').trim();

  return {
    receivingPlant,
    vehicleNumber,
    dispatchDate,
    sourceType,
    sourceLabel,
    returnCondition,
    normalizedItems,
    inwardSerials,
    compiledRemarks,
    driver_name: body.driver_name ? String(body.driver_name).trim() : null,
    driver_phone: body.driver_phone ? String(body.driver_phone).trim() : null,
    transporter_name: body.transporter_name ? String(body.transporter_name).trim() : null,
    lr_number: body.lr_number ? String(body.lr_number).trim().toUpperCase() : null,
    invoice_number: body.invoice_number ? String(body.invoice_number).trim() : null,
    seal_number: body.seal_number ? String(body.seal_number).trim() : null,
  };
}

/**
 * Releases any previously active outward dispatch_serials for boxes returning/arriving via Vehicle Inward,
 * so the receiving plant can dispatch them to customers later without cross-truck serial locks.
 */
export async function releaseIncomingDispatchSerials(adminDb, inwardSerials = []) {
  if (!Array.isArray(inwardSerials) || inwardSerials.length === 0) return;
  try {
    const keys = new Set();
    for (const s of inwardSerials) {
      if (s.unique_key) keys.add(s.unique_key);
      for (const k of buildUnitUniquenessKeys({
        modelCode: s.model_code || '',
        qrData: s.qr_data || '',
        serialNumber: s.serial_number || '',
        rawQr: s.raw_qr || '',
      })) {
        keys.add(k);
      }
    }
    const keyList = Array.from(keys);
    if (keyList.length > 0) {
      await adminDb
        .from('dispatch_serials')
        .update({ is_active: false })
        .in('unique_key', keyList)
        .eq('is_active', true);
    }
  } catch (e) {
    // Non-fatal if dispatch_serials table is absent
  }
}

/**
 * Inserts positive stock ledger entries for a Vehicle Inward receipt (with schema fallback).
 */
export async function insertInwardStockTransactions(
  adminDb,
  { inwardId, receivingPlant, vehicleNumber, sourceLabel, sourceType = 'plant', returnCondition = 'resellable', items, employeeId }
) {
  const isHoldBucket =
    sourceType === 'party_return' && (returnCondition === 'repair' || returnCondition === 'damaged');
  const targetBucketPlant = isHoldBucket
    ? getRmaBucketStoragePlant(receivingPlant, returnCondition)
    : receivingPlant;
  const bucketPrefix = isHoldBucket
    ? `[${targetBucketPlant}] [RMA_${returnCondition.toUpperCase()}] `
    : '';

  const entries = items.map((it) => ({
    model_id: it.model_id,
    quantity: Math.abs(Number(it.quantity) || 0),
    reference_id: inwardId,
    employee_id: employeeId,
    plant: targetBucketPlant,
    transaction_type: isHoldBucket ? 'adjustment' : 'transfer_in',
    notes: `${bucketPrefix}[Vehicle Inward] Received at ${targetBucketPlant} from ${sourceLabel} (Vehicle: ${vehicleNumber})`,
  }));

  let { error: stockErr } = await adminDb.from('stock_transactions').insert(entries);
  if (stockErr) {
    const fallbackEntries = entries.map(({ plant, ...rest }) => ({
      ...rest,
      transaction_type: 'adjustment',
      notes: `${bucketPrefix}[Transfer-In] [Vehicle Inward] [Plant: ${plant}] Received from ${sourceLabel} (Vehicle: ${vehicleNumber})`,
    }));
    const fbRes = await adminDb.from('stock_transactions').insert(fallbackEntries);
    stockErr = fbRes.error;
  }
  return { error: stockErr || null };
}
