/**
 * Jospo Enterprise - Multi-Plant Configuration & Helpers
 * Three Manufacturing Plants:
 * 1. E41 G2 (Main / Unit 1 - Formerly Jospo E41)
 * 2. D4 (Unit 2)
 * 3. C116 (Unit 3)
 */

export const PLANTS = [
  {
    id: 'E41 G2',
    name: 'E41 G2 Plant',
    code: 'E41',
    shortName: 'E41 G2',
    color: 'indigo',
    icon: '🏭',
    tagColor: 'bg-indigo-100 text-indigo-800 border-indigo-200',
    badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    description: 'Unit 1 / Main Manufacturing Facility',
  },
  {
    id: 'D4',
    name: 'D4 Plant',
    code: 'D4',
    shortName: 'D4',
    color: 'emerald',
    icon: '🏭',
    tagColor: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    description: 'Unit 2 Manufacturing Facility',
  },
  {
    id: 'C116',
    name: 'C116 Plant',
    code: 'C116',
    shortName: 'C116',
    color: 'amber',
    icon: '🏭',
    tagColor: 'bg-amber-100 text-amber-800 border-amber-200',
    badgeClass: 'bg-amber-50 text-amber-700 border-amber-200',
    description: 'Unit 3 Manufacturing Facility',
  },
  {
    id: 'F37',
    name: 'F37 Honeycomb Plant',
    code: 'F37',
    shortName: 'F37',
    color: 'orange',
    icon: '🏭',
    tagColor: 'bg-orange-100 text-orange-800 border-orange-200',
    badgeClass: 'bg-orange-50 text-orange-700 border-orange-200',
    description: 'Honeycomb Pad Manufacturer for Coolers',
  },
];

export const ALL_PLANTS_ID = 'ALL';
export const DEFAULT_PLANT_ID = 'E41 G2';

/**
 * Old Accept/Pending inbound transfer handshake has been replaced by independent
 * Vehicle Inward receiving (/dispatch/inward -> Scan QR or Manual Entry).
 */
export const INBOUND_ENABLED_PLANTS = [];

export function isInboundEnabledForPlant(plantId) {
  if (INBOUND_ENABLED_PLANTS.length === 0) return false;
  if (!plantId) return false;
  if (plantId === ALL_PLANTS_ID) return true;
  const normalized = normalizePlant(plantId);
  return INBOUND_ENABLED_PLANTS.includes(normalized);
}

export function isRawMaterialStoragePlant(plantStr) {
  return /_RM$/i.test(String(plantStr || '').trim());
}

export function getRawMaterialStoragePlant(plantStr) {
  const cleaned = String(plantStr || '').replace(/_RM$/i, '').trim();
  const base = normalizePlant(cleaned || DEFAULT_PLANT_ID);
  return base === ALL_PLANTS_ID ? `${DEFAULT_PLANT_ID}_RM` : `${base}_RM`;
}

/**
 * Matches an explicit plant string into 'E41 G2' | 'D4' | 'C116' | 'F37' | '<PLANT>_RM' | 'ALL', or returns null if unrecognized.
 */
export function matchExplicitPlant(plantStr) {
  if (!plantStr) return null;
  const str = String(plantStr).trim().toUpperCase();
  if (!str) return null;
  if (str === 'ALL') return ALL_PLANTS_ID;
  if (str.endsWith('_RM')) {
    const basePart = str.slice(0, -3).trim();
    const baseMatched = matchExplicitPlant(basePart);
    return `${baseMatched && baseMatched !== ALL_PLANTS_ID ? baseMatched : DEFAULT_PLANT_ID}_RM`;
  }
  if (str.includes('F37') || str.includes('F-37') || str.includes('HONEYCOMB')) return 'F37';
  if (str.includes('D4')) return 'D4';
  if (str.includes('C116') || str.includes('C-116')) return 'C116';
  if (str.includes('E41') || str.includes('E-41') || str.includes('JOSPO')) return 'E41 G2';
  return null;
}

/**
 * Normalizes any plant string (e.g. 'Jospo E41', 'E41', 'E41 G2', 'D4', 'C116', 'F37')
 * into the canonical ID: 'E41 G2', 'D4', 'C116', 'F37', or 'ALL'.
 */
export function normalizePlant(plantStr) {
  return matchExplicitPlant(plantStr) || DEFAULT_PLANT_ID;
}

/**
 * Checks if user has Owner / Super Admin privileges across all plants.
 */
export function isOwnerUser(employee) {
  if (!employee) return false;
  if (employee.role === 'owner') return true;
  if (employee.is_owner === true) return true;
  // Only admins with plant === 'ALL' or unrestricted plant have cross-plant owner scope
  if (employee.role === 'admin' && (!employee.plant || employee.plant === 'ALL')) {
    return true;
  }
  return false;
}

/**
 * Returns plant metadata object for a given plant ID
 */
export function getPlantMeta(plantId) {
  if (plantId === ALL_PLANTS_ID) {
    return {
      id: ALL_PLANTS_ID,
      name: 'All Plants (Consolidated)',
      code: 'ALL',
      shortName: 'All Plants',
      color: 'purple',
      icon: '🌐',
      tagColor: 'bg-purple-100 text-purple-800 border-purple-200',
      badgeClass: 'bg-purple-50 text-purple-700 border-purple-200',
      description: 'Consolidated view across E41 G2, D4, and C116',
    };
  }
  const normalized = normalizePlant(plantId);
  return PLANTS.find((p) => p.id === normalized) || PLANTS[0];
}

/**
 * Returns other plants excluding the origin plant (for inter-plant transfers)
 */
export function getOtherPlants(originPlant) {
  const origin = normalizePlant(originPlant);
  return PLANTS.filter((p) => p.id !== origin);
}

/**
 * Clean multi-plant metadata tags from user remarks
 */
export function cleanPlantRemarks(remarks) {
  if (!remarks) return '';
  return remarks
    .replace(/\[Plant:\s*[^\]]+\]/gi, '')
    .replace(/\[DestPlant:\s*[^\]]+\]/gi, '')
    .replace(/\[TransferStatus:\s*[^\]]+\]/gi, '')
    .trim();
}

/**
 * Append multi-plant fallback metadata tags to remarks
 */
export function formatPlantRemarks(remarks, { plant, destinationPlant, transferStatus } = {}) {
  const clean = cleanPlantRemarks(remarks);
  const tags = [];
  if (plant) tags.push(`[Plant: ${normalizePlant(plant)}]`);
  if (destinationPlant) tags.push(`[DestPlant: ${normalizePlant(destinationPlant)}]`);
  if (transferStatus) tags.push(`[TransferStatus: ${transferStatus}]`);

  const tagStr = tags.join(' ');
  return clean ? `${tagStr} ${clean}` : tagStr;
}

/**
 * Resolve plant from record (checks column, fallback tags in remarks, or default)
 */
export function resolvePlantFromRecord(record, defaultPlant = DEFAULT_PLANT_ID) {
  if (record?.plant) {
    return normalizePlant(record.plant);
  }
  if (record?.from_location) {
    return normalizePlant(record.from_location);
  }
  if (record?.remarks) {
    const match = record.remarks.match(/\[Plant:\s*([^\]]+)\]/i);
    if (match && match[1]) {
      return normalizePlant(match[1]);
    }
  }
  return normalizePlant(defaultPlant);
}

/**
 * Resolve destination plant for inter-plant transfers
 * Constraint: Origin plant and destination plant can NEVER be the same.
 */
export function resolveDestinationPlant(dispatch) {
  const originPlant = dispatch?.from_location ? matchExplicitPlant(dispatch.from_location) || normalizePlant(dispatch.from_location) : null;
  const explicitType = String(dispatch?.dispatch_type || '').toLowerCase().trim();
  if (explicitType === 'party' && !dispatch?.destination_plant && !dispatch?.remarks?.includes('[DestPlant:')) {
    return null;
  }

  let candidate = null;
  if (dispatch?.destination_plant) {
    candidate = matchExplicitPlant(dispatch.destination_plant);
  } else if (dispatch?.remarks) {
    const match = dispatch.remarks.match(/\[DestPlant:\s*([^\]]+)\]/i);
    if (match && match[1]) {
      candidate = matchExplicitPlant(match[1]);
    }
  }

  // Try matching destination text ONLY when it explicitly names an internal plant
  if (!candidate && dispatch?.destination && explicitType !== 'party') {
    const matched = matchExplicitPlant(dispatch.destination);
    if (matched && ['E41 G2', 'D4', 'C116', 'F37'].includes(matched)) {
      candidate = matched;
    }
  }

  // Same plant cannot be destination of an inter-plant transfer
  if (candidate && originPlant && candidate === originPlant) {
    return null;
  }

  return candidate || null;
}

/**
 * Resolve transfer status: 'in_transit' | 'received' | 'completed'
 */
export function resolveTransferStatus(dispatch) {
  if (dispatch?.received_at) {
    return 'received';
  }
  if (dispatch?.transfer_status === 'received') {
    return 'received';
  }
  if (dispatch?.remarks?.includes('[TransferStatus: received]')) {
    return 'received';
  }

  const explicitType = String(dispatch?.dispatch_type || '').toLowerCase().trim();
  if (explicitType === 'party' && !dispatch?.destination_plant) {
    return 'completed';
  }

  // Confirmed local transfer with destination plant different from origin is in_transit until verified & accepted
  const destPlant = resolveDestinationPlant(dispatch);
  const originPlant = normalizePlant(dispatch?.from_location);
  if (dispatch?.status === 'confirmed' && destPlant && destPlant !== originPlant) {
    return 'in_transit';
  }

  if (dispatch?.transfer_status && !['completed', 'received'].includes(dispatch.transfer_status)) {
    return dispatch.transfer_status;
  }

  return 'completed';
}

/**
 * Clean model description of [MfgPlant: ...], [PadsPerSilli: ...], [QR_NEXT_SEQ: ...], and [BOM_JSON: ...] tags
 */
export function cleanModelDescription(desc) {
  if (!desc) return '';
  return desc
    .replace(/\[(?:MfgPlant|Plant):\s*[^\]]+\]/gi, '')
    .replace(/\[PadsPerSilli:\s*[^\]]+\]/gi, '')
    .replace(/\[QR_NEXT_SEQ:\s*\d+\]/gi, '')
    .replace(/\[BOM_JSON:(?:\[\{[\s\S]*?\}\]|\[\])\]/gi, '')
    .trim();
}

/**
 * Extract structured BOM items [{ material_id, qty_per_unit }] from model object or description tag
 */
export function extractModelBom(modelOrDesc) {
  if (modelOrDesc && typeof modelOrDesc === 'object' && Array.isArray(modelOrDesc.bom_items)) {
    return modelOrDesc.bom_items
      .map((item) => ({
        material_id: item.material_id || item.m,
        qty_per_unit: Number(item.qty_per_unit ?? item.q),
      }))
      .filter((item) => item.material_id && !Number.isNaN(item.qty_per_unit) && item.qty_per_unit > 0);
  }
  const desc = typeof modelOrDesc === 'string' ? modelOrDesc : modelOrDesc?.description;
  if (!desc) return [];
  const match = String(desc).match(/\[BOM_JSON:(\[\{[\s\S]*?\}\]|\[\])\]/i);
  if (!match || !match[1]) return [];
  try {
    const parsed = JSON.parse(match[1]);
    if (!Array.isArray(parsed)) return [];
    const byMat = new Map();
    for (const row of parsed) {
      const materialId = String(row?.m || row?.material_id || '').trim();
      const qty = Number(row?.q ?? row?.qty_per_unit);
      if (!materialId || Number.isNaN(qty) || qty <= 0) continue;
      byMat.set(materialId, Number(((byMat.get(materialId) || 0) + qty).toFixed(4)));
    }
    return Array.from(byMat.entries()).map(([material_id, qty_per_unit]) => ({
      material_id,
      qty_per_unit,
    }));
  } catch {
    return [];
  }
}

/**
 * Extract pads_per_silli for F37 Honeycomb models (defaults to 1 if not configured)
 */
export function extractPadsPerSilli(modelOrDesc) {
  if (modelOrDesc && typeof modelOrDesc === 'object' && modelOrDesc.pads_per_silli !== undefined && modelOrDesc.pads_per_silli !== null) {
    const n = Number(modelOrDesc.pads_per_silli);
    if (!Number.isNaN(n) && n > 0) return n;
  }
  const desc = typeof modelOrDesc === 'string' ? modelOrDesc : modelOrDesc?.description;
  if (desc) {
    const match = String(desc).match(/\[PadsPerSilli:\s*([0-9]+(?:\.[0-9]+)?)\]/i);
    if (match && match[1]) {
      const n = Number(match[1]);
      if (!Number.isNaN(n) && n > 0) return n;
    }
  }
  return 1;
}

export function extractQrNextSeq(modelOrDesc) {
  const desc = typeof modelOrDesc === 'string' ? modelOrDesc : modelOrDesc?.description;
  if (!desc) return 1;
  const match = String(desc).match(/\[QR_NEXT_SEQ:\s*(\d+)\]/i);
  if (match && match[1]) {
    const n = parseInt(match[1], 10);
    if (!Number.isNaN(n) && n >= 1) return n;
  }
  return 1;
}

export function resolveTransactionPlant(tx) {
  if (!tx) return DEFAULT_PLANT_ID;
  const rmBracket = tx.notes?.match(/\[((?:E41(?:\s+G2)?|D4|C116|F37)_RM)\]/i)?.[1];
  if (tx.plant && isRawMaterialStoragePlant(tx.plant)) {
    return matchExplicitPlant(tx.plant) || DEFAULT_PLANT_ID;
  }
  if (rmBracket) {
    return matchExplicitPlant(rmBracket) || 'F37_RM';
  }
  const noteTag = tx.notes?.match(/\[Plant:\s*([^\]]+)\]/i)?.[1];
  const notePlant = noteTag ? matchExplicitPlant(noteTag) : null;
  const colPlant = tx.plant ? matchExplicitPlant(tx.plant) : null;
  // SQL DEFAULT 'E41 G2' kicks in when fallback inserts omit plant; trust explicit [Plant: X] tag in notes first
  if (notePlant && (!colPlant || colPlant === 'E41 G2')) {
    return notePlant;
  }
  return colPlant || notePlant || DEFAULT_PLANT_ID;
}

/**
 * Format model description with fallback [MfgPlant: ...], optional [PadsPerSilli: ...],
 * preserving [QR_NEXT_SEQ: ...] and optional/existing [BOM_JSON: ...].
 */
export function formatModelDescription(desc, plant, padsPerSilli = null, bomItems = undefined) {
  const qrSeqTag = typeof desc === 'string' ? desc.match(/\[QR_NEXT_SEQ:\s*\d+\]/i)?.[0] : null;
  const existingBomTag = typeof desc === 'string' ? desc.match(/\[BOM_JSON:(?:\[\{[\s\S]*?\}\]|\[\])\]/i)?.[0] : null;
  const clean = cleanModelDescription(desc);
  const tags = [`[MfgPlant: ${normalizePlant(plant)}]`];
  if (padsPerSilli !== null && padsPerSilli !== undefined && Number(padsPerSilli) > 0) {
    tags.push(`[PadsPerSilli: ${Number(padsPerSilli)}]`);
  }
  if (qrSeqTag) {
    tags.push(qrSeqTag);
  }
  if (bomItems === undefined) {
    if (existingBomTag) tags.push(existingBomTag);
  } else if (Array.isArray(bomItems) && bomItems.length > 0) {
    const cleanBom = bomItems
      .map((b) => ({
        m: String(b.material_id || b.m || '').trim(),
        q: Number(b.qty_per_unit ?? b.q),
      }))
      .filter((b) => b.m && !Number.isNaN(b.q) && b.q > 0);
    if (cleanBom.length > 0) {
      tags.push(`[BOM_JSON:${JSON.stringify(cleanBom)}]`);
    }
  }
  const tagStr = tags.join(' ');
  return clean ? `${tagStr} ${clean}` : tagStr;
}

/**
 * Resolve which manufacturing plant owns/produces this model.
 * E41 G2, C116, or D4.
 */
export function resolveModelManufacturingPlant(model, defaultPlant = DEFAULT_PLANT_ID) {
  if (model?.manufacturing_plant) {
    return normalizePlant(model.manufacturing_plant);
  }
  if (model?.description) {
    const match = model.description.match(/\[(?:MfgPlant|Plant):\s*([^\]]+)\]/i);
    if (match && match[1]) {
      return normalizePlant(match[1]);
    }
  }
  return normalizePlant(defaultPlant);
}

/**
 * Check if a model record represents a Raw Material / Component item across any plant
 * (stored in cooler_models with '<PLANT>_RM' or [RawMaterial] tag)
 */
export function isRawMaterialModel(model) {
  if (!model) return false;
  if (isRawMaterialStoragePlant(model.manufacturing_plant)) return true;
  if (typeof model.description === 'string' && /\[RawMaterial\]/i.test(model.description)) return true;
  return false;
}

/**
 * Resolve which plant ('E41 G2' | 'D4' | 'C116' | 'F37') owns a raw material model or transaction
 */
export function resolveRawMaterialPlant(itemOrDesc, fallback = 'F37') {
  if (!itemOrDesc) return normalizePlant(fallback);
  if (typeof itemOrDesc === 'object') {
    const mp = String(itemOrDesc.manufacturing_plant || itemOrDesc.plant || '').trim();
    if (mp) {
      if (isRawMaterialStoragePlant(mp)) {
        return normalizePlant(mp.slice(0, -3).trim() || fallback);
      }
      const exp = matchExplicitPlant(mp);
      if (exp && exp !== ALL_PLANTS_ID) return normalizePlant(String(exp).replace(/_RM$/i, ''));
    }
  }
  const desc = typeof itemOrDesc === 'string'
    ? itemOrDesc
    : (itemOrDesc.description || itemOrDesc.notes || '');
  if (desc) {
    const tagMatch =
      String(desc).match(/\[(?:MaterialPlant|MfgPlant|Plant):\s*([^\]]+)\]/i) ||
      String(desc).match(/\[((?:E41(?:\s+G2)?|D4|C116|F37)_RM)\]/i);
    if (tagMatch && tagMatch[1]) {
      return normalizePlant(tagMatch[1].replace(/_RM$/i, '').trim());
    }
  }
  return normalizePlant(fallback);
}

/**
 * Extract category of a Raw Material (e.g. 'Motor', 'Pump', 'Body', 'Honeycomb Pad', 'Carton', 'General')
 */
export function extractRawMaterialCategory(modelOrDesc) {
  const desc = typeof modelOrDesc === 'string' ? modelOrDesc : modelOrDesc?.description;
  if (desc) {
    const match = String(desc).match(/\[Category:\s*([^\]]+)\]/i);
    if (match && match[1]) return match[1].trim();
  }
  return 'General';
}

/**
 * Extract unit of measurement for an F37 Raw Material (e.g. 'kg', 'rolls', 'pcs')
 */
export function extractRawMaterialUnit(modelOrDesc) {
  const desc = typeof modelOrDesc === 'string' ? modelOrDesc : modelOrDesc?.description;
  if (desc) {
    const match = String(desc).match(/\[Unit:\s*([^\]]+)\]/i);
    if (match && match[1]) {
      const unit = match[1].trim();
      return unit.toLowerCase() === 'bundles' ? 'pcs' : unit;
    }
  }
  return 'kg';
}

/**
 * Extract minimum alert stock level for an F37 Raw Material
 */
export function extractRawMaterialMinStock(modelOrDesc) {
  const desc = typeof modelOrDesc === 'string' ? modelOrDesc : modelOrDesc?.description;
  if (desc) {
    const match = String(desc).match(/\[MinStock:\s*([0-9]+)\]/i);
    if (match && match[1]) {
      const n = parseInt(match[1], 10);
      if (!Number.isNaN(n) && n >= 0) return n;
    }
  }
  return 0;
}

/**
 * Check if a plant is allowed to manufacture / add production for this model.
 * - E41 G2: only manufactures E41 G2 models.
 * - C116: only manufactures C116 models.
 * - D4: only manufactures D4 models (cannot add production for E41 G2 / C116 models).
 * - ALL / Owner: permitted based on active plant selection.
 */
export function isModelManufacturableAtPlant(model, plant) {
  if (isRawMaterialModel(model)) return false;
  const mfgPlant = resolveModelManufacturingPlant(model);
  if (!plant || plant === ALL_PLANTS_ID) {
    // F37 (Honeycomb Pads) is completely independent and excluded from consolidated All-3-Plants view
    return mfgPlant !== 'F37';
  }
  return normalizePlant(plant) === mfgPlant;
}

/**
 * Check if a model should be visible in a plant's physical stock overview.
 * - F37: completely independent (only F37 models in F37, never in ALL_PLANTS_ID or other plants).
 * - E41 G2: only E41 G2 models (or models with positive physical stock from transfers).
 * - C116: only C116 models (or models with positive physical stock from transfers).
 * - D4: cooler hub models (excludes F37).
 * - ALL (Owner): cooler models across E41 G2, D4, C116 (excludes F37).
 */
export function isModelVisibleInPlantStock(model, plant, plantStock = 0) {
  if (isRawMaterialModel(model)) return false;
  const norm = normalizePlant(plant);
  const mfgPlant = resolveModelManufacturingPlant(model);
  if (mfgPlant === 'F37' || norm === 'F37') {
    return norm === mfgPlant;
  }
  if (norm === ALL_PLANTS_ID) return true;
  // D4 is the co-loading & secondary dispatch hub: all cooler models are visible,
  // showing D4's own warehouse stock (0 if no units physically at D4)
  if (norm === 'D4') return true;
  if (norm === mfgPlant) return true;
  if (Number(plantStock) !== 0) return true;
  return false;
}

const JOSPO_SERIES_FIRST_WORDS = new Set([
  'defender',
  'icecool',
  'ice',
  'neo',
  'rolex',
  'shine',
  'maxx',
  'j',
  'sr',
  'honeycomb',
  'silli',
  'cooler',
]);

/**
 * Resolve the brand header to display on QR stickers for a given model.
 * Detects Turbocare, Globeam, Neelkamal, Agrim, Jospo, or any custom brand name prefix.
 */
export function resolveModelBrandHeader(model) {
  const name = String(model?.name || '').trim();
  const code = String(model?.code || '').trim();
  const qrData = String(model?.qr_data || '').trim();
  const primaryText = `${name} ${code}`.toLowerCase();
  const fullText = `${name} ${code} ${qrData}`.toLowerCase();

  // Check explicit non-Jospo OEM brands first in name/code
  if (
    primaryText.includes('turbocare') ||
    primaryText.includes('turbo care') ||
    /\bturbo\b/.test(primaryText) ||
    /\btbc\b/.test(primaryText) ||
    code.toLowerCase().startsWith('tbc')
  ) {
    return 'TURBOCARE';
  }
  if (primaryText.includes('globeam') || /\bglbm\b/.test(primaryText) || code.toLowerCase().startsWith('glbm')) {
    return 'GLOBEAM';
  }
  if (primaryText.includes('neelkamal') || /\bnk\b/.test(primaryText) || code.toLowerCase().startsWith('nk')) {
    return 'NEELKAMAL';
  }
  if (primaryText.includes('agrim') || /\bagm\b/.test(primaryText) || code.toLowerCase().startsWith('agm')) {
    return 'AGRIM';
  }
  if (primaryText.includes('jospo') || primaryText.includes('jopso') || /\bjsp\b/.test(primaryText)) {
    return 'JOSPO AIR COOLERS';
  }

  // Fallback check against qr_data for legacy models
  if (fullText.includes('turbocare') || fullText.includes('turbo care') || fullText.includes('tbc-')) {
    return 'TURBOCARE';
  }
  if (fullText.includes('globeam') || fullText.includes('glbm')) {
    return 'GLOBEAM';
  }
  if (fullText.includes('neelkamal')) {
    return 'NEELKAMAL';
  }
  if (fullText.includes('agrim')) {
    return 'AGRIM';
  }

  // If model name starts with another brand word (e.g. "Symphony Diet 50", "Kenstar Tall 80"), use that brand
  const words = name.split(/[\s-]+/).filter(Boolean);
  if (words.length >= 2) {
    const firstWordLower = words[0].toLowerCase().replace(/[^a-z0-9]/g, '');
    if (
      firstWordLower &&
      !/^\d+$/.test(firstWordLower) &&
      !/^j\d+$/.test(firstWordLower) &&
      !JOSPO_SERIES_FIRST_WORDS.has(firstWordLower)
    ) {
      return words[0].toUpperCase();
    }
  }

  return 'JOSPO AIR COOLERS';
}

/**
 * Resolve clean short QR brand prefix (e.g. JOSPO, TURBOCARE, GLOBEAM, NEELKAMAL, AGRIM, SYMPHONY).
 */
export function resolveModelBrandPrefix(model) {
  const header = resolveModelBrandHeader(model);
  const upper = String(header || '').trim().toUpperCase();
  if (!upper || upper.startsWith('JOSPO') || upper.startsWith('JOPSO') || upper === 'JSP') {
    return 'JOSPO';
  }
  const firstToken = upper.split(/[\s-]+/).filter(Boolean)[0] || upper;
  return firstToken.replace(/[^A-Z0-9]/g, '') || 'JOSPO';
}

function stripLeadingBrandToken(cleanAlnum, brandPrefix) {
  let out = String(cleanAlnum || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!out) return '';
  if (brandPrefix === 'JOSPO') {
    const stripped = out.replace(/^(?:JOSPO|JOPSO|JSP)+/, '');
    return stripped || out;
  }
  if (brandPrefix === 'TURBOCARE') {
    const stripped = out.replace(/^(?:TURBOCARE|TURBO|TBC)+/, '');
    return stripped || out;
  }
  if (brandPrefix === 'GLOBEAM') {
    const stripped = out.replace(/^(?:GLOBEAM|GLBM)+/, '');
    return stripped || out;
  }
  if (brandPrefix === 'NEELKAMAL') {
    const stripped = out.replace(/^(?:NEELKAMAL|NK)+/, '');
    return stripped || out;
  }
  if (brandPrefix === 'AGRIM') {
    const stripped = out.replace(/^(?:AGRIM|AGM)+/, '');
    return stripped || out;
  }
  if (brandPrefix && out.startsWith(brandPrefix) && out.length > brandPrefix.length) {
    return out.slice(brandPrefix.length);
  }
  return out;
}

/**
 * Generate brand-aware QR payload: JOSPO-{CODE} only for Jospo models,
 * otherwise {BRAND}-{CODE} for Turbocare, Globeam, Neelkamal, Agrim, or any other brand.
 */
export function buildBrandPrefixedQrData({ name = '', code = '', qrData = '', brandOverride = '' } = {}) {
  const cleanOverride = String(brandOverride || '').trim();
  const brandSource = cleanOverride
    ? { name: cleanOverride, code: '', qr_data: cleanOverride }
    : (name || code)
    ? { name, code, qr_data: '' }
    : { name, code, qr_data: qrData };
  const prefix = resolveModelBrandPrefix(brandSource);
  const rawBase = String(code || name || '').trim() || String(qrData || '').trim();
  if (!rawBase) return '';
  const body = stripLeadingBrandToken(rawBase, prefix);
  return body ? `${prefix}-${body}` : prefix;
}

/**
 * Normalize model QR data for display/printing so non-Jospo models never keep a stale JOSPO- prefix.
 */
export function normalizeBrandQrData(model, brandOverride = '') {
  if (!model) return '';
  const cleanOverride = String(brandOverride || '').trim();
  const expectedPrefix = cleanOverride
    ? resolveModelBrandPrefix({ name: cleanOverride, code: '', qr_data: cleanOverride })
    : resolveModelBrandPrefix({
        name: model.name,
        code: model.code,
        qr_data: model.qr_data,
      });
  const stored = String(model.qr_data || '').trim();
  if (!stored) {
    return buildBrandPrefixedQrData({
      name: model.name,
      code: model.code,
      brandOverride: cleanOverride,
    });
  }
  if (expectedPrefix !== 'JOSPO' && /^(?:JOSPO|JOPSO|JSP)(?:[-_|:\s]|$)/i.test(stored)) {
    const remainder = stored.replace(/^(?:JOSPO|JOPSO|JSP)[-_|:\s]*/i, '').trim();
    const cleanBody = stripLeadingBrandToken(remainder || model.code || model.name, expectedPrefix);
    return cleanBody ? `${expectedPrefix}-${cleanBody}` : expectedPrefix;
  }
  return stored;
}

const KNOWN_BRAND_WORD_RE = /^(?:jospo|jopso|jsp|turbocare|turbo|tbc|globeam|glbm|neelkamal|nk|agrim|agm)$/i;

/**
 * Strip brand prefixes/words to identify the underlying physical cooler model family
 * so BOM setups can be shared or synced across OEM brand variants (e.g., Jospo vs Turbocare vs Neelkamal).
 */
export function resolveBaseModelFamily(model) {
  const brandPrefix = resolveModelBrandPrefix(model);
  const rawName = String(model?.name || '').trim();
  const rawCode = String(model?.code || '').trim();

  // Build readable brand-stripped display name
  let words = (rawName || rawCode)
    .replace(/[-_]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  // Drop leading brand token(s)
  while (words.length > 1) {
    const cleanW = words[0].replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    if (
      KNOWN_BRAND_WORD_RE.test(cleanW) ||
      (brandPrefix && brandPrefix !== 'JOSPO' && cleanW === brandPrefix)
    ) {
      words = words.slice(1);
      if (cleanW === 'TURBO' && words.length > 1 && /^CARE$/i.test(words[0])) {
        words = words.slice(1);
      }
      continue;
    }
    break;
  }
  // Drop trailing brand token(s) if someone named a model like "Icecool 55 NCG WG Turbocare"
  while (words.length > 1) {
    const cleanTail = words[words.length - 1].replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    if (
      KNOWN_BRAND_WORD_RE.test(cleanTail) ||
      (brandPrefix && brandPrefix !== 'JOSPO' && cleanTail === brandPrefix)
    ) {
      words = words.slice(0, -1);
      continue;
    }
    break;
  }
  // Drop trailing "(TurBo)" or standalone brand noise at start already handled; keep rest clean
  const strippedReadable = words.join(' ').trim() || rawCode || rawName;

  // Canonical key from stripped name + code fallback
  const nameAlnum = words.join('').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const codeAlnum = stripLeadingBrandToken(rawCode, brandPrefix);
  let baseKey = nameAlnum || codeAlnum || String(rawName || rawCode).toUpperCase().replace(/[^A-Z0-9]/g, '');
  // Normalize "55LNCGWG" vs "55NCGWG" spec typos
  baseKey = baseKey.replace(/(\d+)L(?=(?:NCG|CG|WG|DG|W|D))/g, '$1');

  return {
    baseKey: baseKey || String(model?.id || 'UNKNOWN'),
    displayName: strippedReadable.toUpperCase(),
    brandPrefix,
  };
}


