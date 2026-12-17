import { invalidateCache } from '@/lib/serverCache';
import { fetchAllPaginated } from '@/lib/stockQuery';
import {
  extractModelBom,
  extractRawMaterialUnit,
  getRawMaterialStoragePlant,
  isRawMaterialModel,
  normalizePlant,
  resolveModelManufacturingPlant,
  resolveRawMaterialPlant,
} from '@/lib/plants';

/**
 * Remove all BOM auto-backflush stock transactions linked to one or more production_entries IDs.
 */
export async function deleteProductionBomBackflush(db, entryIds = []) {
  const ids = Array.isArray(entryIds) ? entryIds.filter(Boolean) : [entryIds].filter(Boolean);
  if (ids.length === 0) return;

  const { error } = await db
    .from('stock_transactions')
    .delete()
    .in('reference_id', ids)
    .eq('transaction_type', 'adjustment')
    .ilike('notes', '%[RM_BOM]%');

  if (error) {
    throw new Error(`Failed to reverse BOM material backflush: ${error.message}`);
  }
  invalidateCache('raw_materials_', 'bom_');
}

/**
 * Automatically deduct BOM raw materials / components when production entries are created or updated.
 */
export async function syncProductionBomBackflush(
  db,
  { entries = [], modelsMap = {}, employeeId, targetPlant } = {}
) {
  const plannedLines = [];
  const allMatIds = new Set();

  for (const entry of entries) {
    if (!entry?.id || !entry?.model_id || !(Number(entry.quantity) > 0)) continue;
    const model = modelsMap[entry.model_id];
    const entryPlant = normalizePlant(entry.plant || targetPlant || 'E41 G2');
    const modelPlant = model ? resolveModelManufacturingPlant(model, entryPlant) : entryPlant;
    if (entryPlant === 'F37' || modelPlant === 'F37') continue;

    const bomItems = extractModelBom(model);
    if (bomItems.length === 0) continue;
    for (const bomItem of bomItems) {
      const consumedQty = Math.round(Number(entry.quantity) * Number(bomItem.qty_per_unit));
      if (consumedQty <= 0) continue;
      allMatIds.add(bomItem.material_id);
      plannedLines.push({
        entryId: entry.id,
        entryQty: Number(entry.quantity),
        entryPlant,
        modelCode: model?.code || 'COOLER',
        materialId: bomItem.material_id,
        qtyPerUnit: Number(bomItem.qty_per_unit),
        consumedQty,
      });
    }
  }

  if (plannedLines.length === 0 || allMatIds.size === 0) {
    return { deductions: [], warnings: [] };
  }

  const matIdList = Array.from(allMatIds);

  // Fetch raw material metadata and current balances in parallel
  const [matQueryRes, balRes] = await Promise.all([
    db
      .from('cooler_models')
      .select('id, name, code, is_active, manufacturing_plant, description')
      .in('id', matIdList),
    fetchAllPaginated(() =>
      db
        .from('stock_transactions')
        .select('id, model_id, quantity')
        .in('model_id', matIdList)
        .order('id', { ascending: true })
    ),
  ]);

  let matRows = matQueryRes.data;
  if (
    matQueryRes.error &&
    (matQueryRes.error.code === 'PGRST204' || matQueryRes.error.message?.includes('manufacturing_plant'))
  ) {
    const fbMat = await db
      .from('cooler_models')
      .select('id, name, code, is_active, description')
      .in('id', matIdList);
    if (fbMat.error) throw fbMat.error;
    matRows = fbMat.data;
  } else if (matQueryRes.error) {
    throw matQueryRes.error;
  }

  const rmMap = new Map(
    (matRows || []).filter((m) => isRawMaterialModel(m) && m.is_active !== false).map((m) => [m.id, m])
  );

  const balanceById = {};
  matIdList.forEach((id) => {
    balanceById[id] = 0;
  });
  if (!balRes.error && balRes.data) {
    balRes.data.forEach((tx) => {
      balanceById[tx.model_id] = (balanceById[tx.model_id] || 0) + (Number(tx.quantity) || 0);
    });
  }

  const warnings = [];
  const totalDeductByMat = {};
  const txPayloads = [];

  for (const line of plannedLines) {
    const mat = rmMap.get(line.materialId);
    if (!mat) continue;

    const matPlant = resolveRawMaterialPlant(mat);
    if (matPlant !== line.entryPlant) {
      warnings.push(
        `Skipped BOM item "${mat.name}" (belongs to ${matPlant}, not ${line.entryPlant}).`
      );
      continue;
    }

    const rmStoragePlant = getRawMaterialStoragePlant(line.entryPlant);
    const unit = extractRawMaterialUnit(mat);
    const cleanCode = String(line.modelCode || 'COOLER').replace(/[\[\]]/g, '').trim();

    txPayloads.push({
      model_id: line.materialId,
      transaction_type: 'adjustment',
      quantity: -Math.abs(line.consumedQty),
      reference_id: line.entryId,
      employee_id: employeeId,
      plant: rmStoragePlant,
      notes: `[${rmStoragePlant}] [RM_BOM] [ModelCode: ${cleanCode}] Auto-consumed ${line.consumedQty} ${unit} (${line.entryQty} × ${cleanCode} @ ${line.qtyPerUnit}/${unit})`,
    });

    totalDeductByMat[line.materialId] = (totalDeductByMat[line.materialId] || 0) + line.consumedQty;
  }

  if (txPayloads.length === 0) {
    return { deductions: [], warnings };
  }

  const insRes = await db.from('stock_transactions').insert(txPayloads);
  if (insRes.error && (insRes.error.code === 'PGRST204' || insRes.error.message?.includes('plant'))) {
    const fbPayloads = txPayloads.map(({ plant: _p, ...rest }) => rest);
    const fbRes = await db.from('stock_transactions').insert(fbPayloads);
    if (fbRes.error) throw fbRes.error;
  } else if (insRes.error) {
    throw insRes.error;
  }

  const deductions = [];
  for (const [mid, totalDeducted] of Object.entries(totalDeductByMat)) {
    const mat = rmMap.get(mid);
    const unit = extractRawMaterialUnit(mat);
    const remaining = (balanceById[mid] || 0) - totalDeducted;
    deductions.push({
      material_id: mid,
      material_name: mat?.name || 'Material',
      unit,
      quantity: totalDeducted,
      remaining_stock: remaining,
    });
    if (remaining < 0) {
      warnings.push(
        `Low/Negative Stock Alert: "${mat?.name}" is now ${remaining} ${unit}. Upload supplier inward bill in Materials.`
      );
    }
  }

  invalidateCache('raw_materials_', 'bom_');
  return { deductions, warnings };
}
