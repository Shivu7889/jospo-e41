/**
 * Dispatch Helpers
 * Manages Dispatch Type ('local' - inter-plant transfer vs 'party' - customer/dealer dispatch)
 * and Multi-Plant Co-Loading (Shared Vehicle across E41, D4, C116)
 */

import { normalizePlant, matchExplicitPlant, resolveModelManufacturingPlant, resolveDestinationPlant, ALL_PLANTS_ID, DEFAULT_PLANT_ID } from './plants';

export function isVehicleInward(dispatch) {
  if (!dispatch) return false;
  if (dispatch.remarks && /\[Inward:\s*true\]/i.test(dispatch.remarks)) return true;
  if (dispatch.is_inward === true) return true;
  return false;
}

export function resolveInwardPlant(dispatch) {
  if (!dispatch) return DEFAULT_PLANT_ID;
  const tagMatch = dispatch.remarks?.match(/\[InwardPlant:\s*([^\]]+)\]/i);
  if (tagMatch && tagMatch[1]) {
    const p = matchExplicitPlant(tagMatch[1]);
    if (p && p !== ALL_PLANTS_ID) return p;
  }
  if (dispatch.destination_plant) {
    const p = matchExplicitPlant(dispatch.destination_plant);
    if (p && p !== ALL_PLANTS_ID) return p;
  }
  if (dispatch.destination) {
    const p = matchExplicitPlant(dispatch.destination);
    if (p && p !== ALL_PLANTS_ID) return p;
  }
  if (Array.isArray(dispatch.dispatch_items) && dispatch.dispatch_items[0]?.loaded_plant) {
    const p = matchExplicitPlant(dispatch.dispatch_items[0].loaded_plant);
    if (p && p !== ALL_PLANTS_ID) return p;
  }
  return DEFAULT_PLANT_ID;
}

export function resolveInwardSource(dispatch) {
  const typeMatch = dispatch?.remarks?.match(/\[InwardSourceType:\s*([^\]]+)\]/i);
  const srcMatch = dispatch?.remarks?.match(/\[InwardSource:\s*([^\]]+)\]/i);
  const meta = parseDispatchErpMeta(dispatch?.remarks || '');
  const rawName = (srcMatch?.[1] || meta.inward_source || dispatch?.from_location || '').trim();
  const explicitPlant = matchExplicitPlant(rawName);
  const rawType = (typeMatch?.[1] || meta.inward_source_type || (explicitPlant ? 'plant' : 'return')).trim();
  return {
    sourceType: rawType,
    sourceName: rawName || 'External Source',
    sourcePlant: explicitPlant,
  };
}

export function resolveInwardSerialsList(dispatch) {
  if (!dispatch) return [];
  const meta = parseDispatchErpMeta(dispatch.remarks || '');
  if (Array.isArray(meta.inward_serials)) {
    return meta.inward_serials;
  }
  return [];
}

export function resolveDispatchType(dispatch) {
  const fromPlant = dispatch?.from_location ? normalizePlant(dispatch.from_location) : null;
  const dest = dispatch?.destination_plant || dispatch?.destination;
  const destNorm = dest ? matchExplicitPlant(dest) : null;

  // An inter-plant transfer CANNOT have the same origin and destination plant
  if (fromPlant && destNorm && fromPlant === destNorm) {
    return 'party';
  }

  if (dispatch?.dispatch_type) {
    const dt = String(dispatch.dispatch_type).toLowerCase().trim();
    if (dt === 'local') return 'local';
    if (dt === 'party') return 'party';
  }
  // Check if destination explicitly names another internal manufacturing plant
  if (destNorm && ['E41 G2', 'D4', 'C116', 'F37'].includes(destNorm)) {
    return 'local';
  }
  if (dispatch?.remarks?.includes('[Type: Local]')) {
    return 'local';
  }
  return 'party';
}

export function getDispatchTypeMeta(typeOrDispatch) {
  const type = typeof typeOrDispatch === 'string' ? typeOrDispatch : resolveDispatchType(typeOrDispatch);
  if (type === 'local') {
    return {
      type: 'local',
      label: 'Local Dispatch (Other Plant)',
      shortLabel: 'Local (Plant)',
      badgeLabel: '🏭 Local Plant',
      icon: '🏭',
      description: 'Internal transfer to our other plant division',
      badgeClass: 'bg-purple-50 text-purple-700 border-purple-200',
      pillClass: 'bg-purple-100 text-purple-800',
    };
  }
  return {
    type: 'party',
    label: 'Party Dispatch',
    shortLabel: 'Party',
    badgeLabel: '🏢 Party',
    icon: '🏢',
    description: 'Commercial shipment to customer / dealer / party',
    badgeClass: 'bg-blue-50 text-blue-700 border-blue-200',
    pillClass: 'bg-blue-100 text-blue-800',
  };
}

/**
 * Checks if a dispatch is part of multi-plant co-loading (split load across 2 plants)
 */
export function isCoLoadingDispatch(dispatch) {
  if (!dispatch) return false;
  if (dispatch.is_coloading === true || dispatch.is_coloading === 'true') return true;
  if (dispatch.coloading_status && dispatch.coloading_status !== 'not_applicable') return true;
  if (dispatch.remarks && /\[CoLoading:\s*true\]/i.test(dispatch.remarks)) return true;
  return false;
}

/**
 * Resolves current co-loading status: 'not_applicable' | 'part_loaded' | 'fully_loaded'
 */
export function resolveCoLoadingStatus(dispatch) {
  if (!dispatch || !isCoLoadingDispatch(dispatch)) return 'not_applicable';
  if (dispatch.coloading_status) {
    const s = String(dispatch.coloading_status).toLowerCase().trim();
    if (s === 'part_loaded' || s === 'partially_loaded') return 'part_loaded';
    if (s === 'fully_loaded' || s === 'completed') return 'fully_loaded';
  }
  const match = dispatch.remarks?.match(/\[CoLoadingStatus:\s*([^\]]+)\]/i);
  if (match) {
    const val = match[1].toLowerCase().trim();
    if (val === 'part_loaded') return 'part_loaded';
    if (val === 'fully_loaded') return 'fully_loaded';
  }
  // If confirmed and has second_plant, it is fully loaded; otherwise part_loaded
  if (dispatch.second_plant || dispatch.second_plant_confirmed_at) return 'fully_loaded';
  return 'part_loaded';
}

/**
 * Resolves the next loading plant where this vehicle is scheduled to stop
 */
export function resolveNextLoadingPlant(dispatch) {
  if (!dispatch) return null;
  if (dispatch.next_loading_plant) return normalizePlant(dispatch.next_loading_plant);
  const match = dispatch.remarks?.match(/\[NextPlant:\s*([^\]]+)\]/i);
  if (match) return normalizePlant(match[1]);
  return null;
}

/**
 * Resolves the second plant that completed the loading
 */
export function resolveSecondPlant(dispatch) {
  if (!dispatch) return null;
  if (dispatch.second_plant) return normalizePlant(dispatch.second_plant);
  const match = dispatch.remarks?.match(/\[SecondPlant:\s*([^\]]+)\]/i);
  if (match) return normalizePlant(match[1]);
  return null;
}

/**
 * Resolves which plant a specific dispatch line item was loaded from
 */
export function resolveItemLoadedPlant(item, dispatch) {
  if (item?.loaded_plant) return normalizePlant(item.loaded_plant);
  if (item?.notes) {
    const match = item.notes.match(/\[LoadedAt:\s*([^\]]+)\]/i);
    if (match) return normalizePlant(match[1]);
  }
  // Check fallback plant item tags in dispatch.remarks (e.g. [Loaded_D4: mid1,mid2])
  if (dispatch?.remarks && item?.model_id) {
    const d4Match = dispatch.remarks.match(/\[Loaded_D4:\s*([^\]]+)\]/i);
    if (d4Match && d4Match[1].includes(item.model_id)) return 'D4';
    const c116Match = dispatch.remarks.match(/\[Loaded_C116:\s*([^\]]+)\]/i);
    if (c116Match && c116Match[1].includes(item.model_id)) return 'C116';
    const e41Match = dispatch.remarks.match(/\[Loaded_E41(?:\s*G2)?:\s*([^\]]+)\]/i);
    if (e41Match && e41Match[1].includes(item.model_id)) return 'E41 G2';
  }
  // If model's known manufacturing plant matches second_plant or third_plant of this co-loading dispatch:
  if (item?.cooler_models) {
    const modelMfgPlant = resolveModelManufacturingPlant(item.cooler_models);
    if (dispatch?.second_plant && normalizePlant(dispatch.second_plant) === modelMfgPlant) {
      return modelMfgPlant;
    }
    if (dispatch?.third_plant && normalizePlant(dispatch.third_plant) === modelMfgPlant) {
      return modelMfgPlant;
    }
  }
  // Default to dispatch from_location or E41 G2
  return normalizePlant(dispatch?.from_location || 'E41 G2');
}

/**
 * Returns an array of all distinct plants that have loaded items into this dispatch
 */
export function getDispatchLoadedPlants(dispatch) {
  if (!dispatch) return [];
  const plants = new Set();
  if (dispatch.from_location) {
    plants.add(normalizePlant(dispatch.from_location));
  }
  if (Array.isArray(dispatch.dispatch_items)) {
    dispatch.dispatch_items.forEach((item) => {
      const p = resolveItemLoadedPlant(item, dispatch);
      if (p) plants.add(p);
    });
  }
  if (dispatch.second_plant) {
    plants.add(normalizePlant(dispatch.second_plant));
  }
  if (dispatch.third_plant) {
    plants.add(normalizePlant(dispatch.third_plant));
  }
  return Array.from(plants);
}

/**
 * Checks whether this dispatch belongs to, or is scheduled to visit, a given plant
 */
export function isDispatchRelevantToPlant(dispatch, plant) {
  if (!dispatch || !plant) return false;
  const p = normalizePlant(plant);
  if (isVehicleInward(dispatch)) {
    return resolveInwardPlant(dispatch) === p;
  }
  if (normalizePlant(dispatch.from_location) === p) return true;
  if (resolveNextLoadingPlant(dispatch) === p) return true;
  if (resolveSecondPlant(dispatch) === p) return true;
  if (dispatch.third_plant && normalizePlant(dispatch.third_plant) === p) return true;
  if (dispatch.dispatch_items?.some((it) => resolveItemLoadedPlant(it, dispatch) === p)) return true;
  // Destination plant relevance (inbound inter-plant transfers arriving at this plant)
  const dest = dispatch.destination_plant || dispatch.destination;
  if (dest && normalizePlant(dest) === p) return true;
  return false;
}

/**
 * Checks whether this dispatch is an outward dispatch for a given plant.
 * Strictly excludes vehicle inward receipts & inward entries (where this plant is receiving destination)
 * and ensures only dispatches originating from the same plant are shown.
 */
export function isOutwardDispatchForPlant(dispatch, plant) {
  if (!dispatch || !plant) return false;
  if (isVehicleInward(dispatch)) return false;
  if (plant === ALL_PLANTS_ID) return true;
  const p = normalizePlant(plant);
  const origin = normalizePlant(dispatch.from_location);
  const dest = resolveDestinationPlant(dispatch);
  const destNorm = dispatch.destination ? normalizePlant(dispatch.destination) : null;

  // Do not show inward entry (destination is this plant)
  if (dest === p || (destNorm === p && destNorm !== origin)) {
    return false;
  }

  // Only show same plant dispatch
  return origin === p;
}

/**
 * Formats the full multi-plant chain route string
 * e.g. "E41 G2 ➔ C116 ➔ D4 ➔ Party: XYZ"
 */
export function formatCoLoadingRoute(dispatch) {
  if (!dispatch) return '';
  const loadedPlants = getDispatchLoadedPlants(dispatch);
  const nextPlant = resolveNextLoadingPlant(dispatch);
  const status = resolveCoLoadingStatus(dispatch);
  const dest = dispatch.destination || 'Party';

  if (!isCoLoadingDispatch(dispatch)) {
    return `🏭 ${normalizePlant(dispatch.from_location || 'E41 G2')} ➔ 🏢 ${dest}`;
  }

  const parts = loadedPlants.map((p, idx) => `Stop ${idx + 1}: 🏭 ${p}`);
  if (status === 'part_loaded' && nextPlant && !loadedPlants.includes(nextPlant)) {
    parts.push(`Next: 🏭 ${nextPlant}`);
  }
  return parts.join(' ➔ ') + ` ➔ 🏢 ${dest}`;
}

/**
 * Returns badge metadata for co-loading status (supports 2 and 3 plant chains)
 */
export function getCoLoadingBadge(dispatch) {
  const status = resolveCoLoadingStatus(dispatch);
  const loadedPlants = getDispatchLoadedPlants(dispatch);
  const nextPlant = resolveNextLoadingPlant(dispatch);

  if (status === 'part_loaded') {
    return {
      status: 'part_loaded',
      label: `Part Load (${loadedPlants.join(' + ')} ➔ Next: ${nextPlant || 'Next Plant'})`,
      shortLabel: `Part Load (➔ ${nextPlant || 'Next'})`,
      icon: '⏳',
      badgeClass: 'bg-amber-50 text-amber-800 border-amber-300',
      pillClass: 'bg-amber-100 text-amber-900',
      isComplete: false,
    };
  }

  if (status === 'fully_loaded') {
    return {
      status: 'fully_loaded',
      label: `Fully Loaded (${loadedPlants.join(' + ')})`,
      shortLabel: `Co-Loaded (${loadedPlants.join(' + ')})`,
      icon: '✅',
      badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-300',
      pillClass: 'bg-emerald-100 text-emerald-900',
      isComplete: true,
    };
  }

  return null;
}

export function cleanDispatchRemarks(remarks) {
  if (!remarks) return '';
  return remarks
    .replace(/\[Type:\s*(Local|Party)\]/gi, '')
    .replace(/\[Plant:\s*[^\]]+\]/gi, '')
    .replace(/\[DestPlant:\s*[^\]]+\]/gi, '')
    .replace(/\[TransferStatus:\s*[^\]]+\]/gi, '')
    .replace(/\[CoLoading:\s*(true|false)\]/gi, '')
    .replace(/\[NextPlant:\s*[^\]]+\]/gi, '')
    .replace(/\[CoLoadingStatus:\s*[^\]]+\]/gi, '')
    .replace(/\[SecondPlant:\s*[^\]]+\]/gi, '')
    .replace(/\[ThirdPlant:\s*[^\]]+\]/gi, '')
    .replace(/\[Loaded_[^:]+:\s*[^\]]+\]/gi, '')
    .replace(/\[Inward:\s*true\]/gi, '')
    .replace(/\[InwardPlant:\s*[^\]]+\]/gi, '')
    .replace(/\[InwardSourceType:\s*[^\]]+\]/gi, '')
    .replace(/\[InwardSource:\s*[^\]]+\]/gi, '')
    .replace(/\[ERP_META:[^\]]+\]/gi, '')
    .replace(/^\s+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function parseDispatchErpMeta(remarks) {
  if (!remarks || typeof remarks !== 'string') return {};
  const match = remarks.match(/\[ERP_META:([^\]]+)\]/i);
  if (!match) return {};
  try {
    const decoded = decodeURIComponent(match[1]);
    const parsed = JSON.parse(decoded);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (e) {
    return {};
  }
}

export function formatDispatchErpMeta(meta = {}) {
  const clean = {};
  const keys = [
    'challan_number',
    'driver_name',
    'driver_phone',
    'transporter_name',
    'lr_number',
    'eway_bill_no',
    'invoice_number',
    'seal_number',
    'party_id',
    'party_gstin',
    'party_phone',
    'party_city',
    'party_address',
    'inward_source_type',
    'inward_source',
    'inward_serials',
  ];
  for (const k of keys) {
    if (k === 'inward_serials') {
      if (Array.isArray(meta[k]) && meta[k].length > 0) clean[k] = meta[k];
      continue;
    }
    if (meta[k] !== undefined && meta[k] !== null && String(meta[k]).trim() !== '') {
      clean[k] = String(meta[k]).trim();
    }
  }
  if (Object.keys(clean).length === 0) return '';
  return `[ERP_META:${encodeURIComponent(JSON.stringify(clean))}]`;
}

export function resolveDispatchChallanNumber(dispatch) {
  if (!dispatch) return 'MSA-DC-NEW';
  if (dispatch.challan_number) return dispatch.challan_number;
  const meta = parseDispatchErpMeta(dispatch.remarks);
  if (meta.challan_number) return meta.challan_number;
  if (dispatch.status === 'draft') {
    return `DRAFT-${(dispatch.id || 'NEW').slice(0, 6).toUpperCase()}`;
  }
  return `MSA-DC-${(dispatch.id || 'NEW').slice(0, 8).toUpperCase()}`;
}

export function resolveDispatchLogistics(dispatch) {
  if (!dispatch) return {};
  const meta = parseDispatchErpMeta(dispatch.remarks);
  const party = dispatch.parties || {};
  return {
    challan_number: resolveDispatchChallanNumber(dispatch),
    driver_name: dispatch.driver_name || meta.driver_name || '',
    driver_phone: dispatch.driver_phone || meta.driver_phone || '',
    transporter_name: dispatch.transporter_name || meta.transporter_name || '',
    lr_number: dispatch.lr_number || meta.lr_number || '',
    eway_bill_no: dispatch.eway_bill_no || meta.eway_bill_no || '',
    invoice_number: dispatch.invoice_number || meta.invoice_number || '',
    seal_number: dispatch.seal_number || meta.seal_number || '',
    party_id: dispatch.party_id || meta.party_id || party.id || null,
    party_gstin: party.gstin || meta.party_gstin || '',
    party_phone: party.phone || meta.party_phone || '',
    party_city: party.city || meta.party_city || '',
    party_address: party.address || meta.party_address || '',
  };
}

/**
 * Builds the primary uniqueness key from QR code data + serial number (falls back to model code).
 */
export function formatQrSerialUniqueKey(qrData = '', modelCode = '', serialNumber = '') {
  const qr = String(qrData || '').trim().toUpperCase();
  const code = String(modelCode || '').trim().toUpperCase();
  const sn = String(serialNumber || '')
    .replace(/^[#\-_\s]+/, '')
    .trim()
    .toUpperCase();
  const base = qr || code;
  return base && sn ? `${base}::${sn}` : '';
}

/**
 * Builds normalized uniqueness lookup keys combining qr_data + serial_number, model_code, and raw_qr.
 */
export function buildUnitUniquenessKeys({ modelCode = '', qrData = '', serialNumber = '', rawQr = '' } = {}) {
  const code = String(modelCode || '').trim().toUpperCase();
  const qr = String(qrData || '').trim().toUpperCase();
  const sn = String(serialNumber || '')
    .replace(/^[#\-_\s]+/, '')
    .trim()
    .toUpperCase();
  const raw = String(rawQr || '').trim().toUpperCase();

  const keys = [];
  if (qr && sn) keys.push(`${qr}::${sn}`);
  if (code && sn) keys.push(`${code}::${sn}`);
  if (qr && code && sn) keys.push(`${qr}::${code}::${sn}`);
  if (raw && sn && !sn.startsWith('SCAN-') && raw !== qr && raw !== code) {
    keys.push(`RAW::${raw}`);
  }
  return Array.from(new Set(keys));
}

/**
 * Extracts verified box serial numbers + QR code data from relational dispatch_serials or fallback remarks
 * Returns [{ model_code, qr_data, raw_qr, serial_number, unique_key, composite_key, loaded_plant }]
 */
export function resolveDispatchSerialsList(dispatch) {
  if (!dispatch) return [];
  if (Array.isArray(dispatch.dispatch_serials) && dispatch.dispatch_serials.length > 0) {
    return dispatch.dispatch_serials
      .filter((s) => s.is_active !== false)
      .map((s) => {
        const code = s.model_code || '';
        const qrData = s.qr_data || '';
        const sn = s.serial_number;
        return {
          model_code: code,
          qr_data: qrData,
          raw_qr: s.raw_qr || '',
          serial_number: sn,
          unique_key: s.unique_key || formatQrSerialUniqueKey(qrData, code, sn),
          composite_key: qrData ? `${qrData}::${code}::${sn}` : (s.unique_key || `${code}::${sn}`),
          loaded_plant: s.loaded_plant || dispatch.from_location || '',
        };
      });
  }

  const remarks = dispatch.remarks || '';
  const idx = remarks.indexOf('Verified Box Serials:');
  if (idx === -1) return [];
  const block = remarks.slice(idx + 'Verified Box Serials:'.length);
  const results = [];
  const lines = block.split('\n');
  for (const line of lines) {
    const cleanLine = line.replace(/\[[^\]]+\]/g, '').trim();
    if (!cleanLine) continue;
    const colonIdx = cleanLine.indexOf(':');
    if (colonIdx === -1) continue;

    // Header format: "MODEL_CODE | QR_DATA" (or legacy "MODEL_CODE")
    const headerPart = cleanLine.slice(0, colonIdx).trim();
    const headerSegments = headerPart.split('|').map((p) => p.trim()).filter(Boolean);
    const modelCode = headerSegments[0] || '';
    const lineQrData = headerSegments[1] || '';

    const serialPart = cleanLine.slice(colonIdx + 1).trim();
    // Split on comma followed by optional whitespace and '#' so raw QR tokens stay intact
    const entries = serialPart
      .split(/,\s*(?=#)/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const token of entries) {
      // Token format: "#SERIAL (RAW_QR)" or legacy "#SERIAL"
      let sn = token;
      let rawQr = '';
      const rawMatch = token.match(/^#?([^\s(]+)\s*\(([^)]+)\)\s*$/);
      if (rawMatch) {
        sn = rawMatch[1].trim();
        rawQr = rawMatch[2].trim();
      } else {
        sn = token.replace(/^#/, '').trim();
      }
      if (!sn) continue;

      results.push({
        model_code: modelCode,
        qr_data: lineQrData,
        raw_qr: rawQr,
        serial_number: sn,
        unique_key: formatQrSerialUniqueKey(lineQrData, modelCode, sn),
        composite_key: lineQrData ? `${lineQrData}::${modelCode}::${sn}` : `${modelCode}::${sn}`,
        loaded_plant: dispatch.from_location || '',
      });
    }
  }
  return results;
}

export function formatDispatchRemarks(remarks, dispatchType = 'party', coLoadingOpts = null) {
  const clean = cleanDispatchRemarks(remarks);
  const tags = [];
  tags.push(dispatchType === 'local' ? '[Type: Local]' : '[Type: Party]');

  if (coLoadingOpts?.isCoLoading) {
    tags.push('[CoLoading: true]');
    if (coLoadingOpts.nextLoadingPlant) {
      tags.push(`[NextPlant: ${normalizePlant(coLoadingOpts.nextLoadingPlant)}]`);
    }
    if (coLoadingOpts.status) {
      tags.push(`[CoLoadingStatus: ${coLoadingOpts.status}]`);
    }
    if (coLoadingOpts.secondPlant) {
      tags.push(`[SecondPlant: ${normalizePlant(coLoadingOpts.secondPlant)}]`);
    }
    if (coLoadingOpts.thirdPlant) {
      tags.push(`[ThirdPlant: ${normalizePlant(coLoadingOpts.thirdPlant)}]`);
    }
    if (coLoadingOpts.loadedPlantTag && coLoadingOpts.loadedItemIds?.length) {
      tags.push(`[Loaded_${normalizePlant(coLoadingOpts.loadedPlantTag)}: ${coLoadingOpts.loadedItemIds.join(',')}]`);
    }
  }

  const prefix = tags.join(' ');
  return clean ? `${prefix} ${clean}` : prefix;
}
