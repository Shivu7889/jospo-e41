'use client';

import { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import {
  resolveModelManufacturingPlant,
  extractModelBom,
  resolveBaseModelFamily,
} from '@/lib/plants';

function serializeBomCanonical(bomList = []) {
  return [...(bomList || [])]
    .map((b) => `${b.material_id}:${Number(b.qty_per_unit || 0)}`)
    .sort()
    .join('|');
}

export default function BomEditorModal({
  model,
  allModels = [],
  initialSyncModelIds = null,
  onClose,
  onSaved,
  showToast,
}) {
  const modelPlant = model ? resolveModelManufacturingPlant(model) : 'E41 G2';
  const targetFamily = useMemo(() => (model ? resolveBaseModelFamily(model) : null), [model]);

  const [materials, setMaterials] = useState([]);
  const [loadingMats, setLoadingMats] = useState(true);
  const [rows, setRows] = useState([]);
  const [copySourceModelId, setCopySourceModelId] = useState('');
  const [selectedSyncIds, setSelectedSyncIds] = useState([]);
  const [showOtherModelsPicker, setShowOtherModelsPicker] = useState(false);
  const [saving, setSaving] = useState(false);

  const samePlantOtherModels = useMemo(() => {
    if (!model) return [];
    return (allModels || []).filter(
      (m) => m && m.id !== model.id && resolveModelManufacturingPlant(m) === modelPlant
    );
  }, [allModels, model, modelPlant]);

  const siblingBrandVariants = useMemo(() => {
    if (!model || !targetFamily) return [];
    return samePlantOtherModels.filter(
      (m) => resolveBaseModelFamily(m).baseKey === targetFamily.baseKey
    );
  }, [samePlantOtherModels, model, targetFamily]);

  const extraPlantModels = useMemo(() => {
    const sibIds = new Set(siblingBrandVariants.map((m) => m.id));
    return samePlantOtherModels.filter((m) => !sibIds.has(m.id));
  }, [samePlantOtherModels, siblingBrandVariants]);

  useEffect(() => {
    if (!model) return;
    const initialBom = extractModelBom(model);
    const primarySig = serializeBomCanonical(initialBom);

    setRows(
      initialBom.length > 0
        ? initialBom.map((b, idx) => ({
            key: `bom-${idx}-${Date.now()}`,
            material_id: b.material_id,
            qty_per_unit: String(b.qty_per_unit),
          }))
        : [{ key: `bom-0-${Date.now()}`, material_id: '', qty_per_unit: '1' }]
    );
    setCopySourceModelId('');
    setShowOtherModelsPicker(false);

    if (Array.isArray(initialSyncModelIds)) {
      setSelectedSyncIds(initialSyncModelIds.filter((id) => id && id !== model.id));
    } else {
      // Auto-select brand variants that either have no BOM yet or already share the exact same recipe
      const autoIds = siblingBrandVariants
        .filter((sib) => {
          const sibBom = extractModelBom(sib);
          if (sibBom.length === 0) return true;
          return primarySig && serializeBomCanonical(sibBom) === primarySig;
        })
        .map((sib) => sib.id);
      setSelectedSyncIds(autoIds);
    }

    let active = true;
    const loadMaterials = async () => {
      setLoadingMats(true);
      try {
        const res = await fetch(`/api/raw-materials?plant=${encodeURIComponent(modelPlant)}`);
        const json = await res.json();
        if (active && res.ok && json.success) {
          setMaterials(json.materials || []);
        }
      } catch (e) {
        if (active && showToast) showToast('Failed to load plant materials for BOM', 'error');
      } finally {
        if (active) setLoadingMats(false);
      }
    };
    loadMaterials();
    return () => {
      active = false;
    };
  }, [model, modelPlant, showToast, initialSyncModelIds, siblingBrandVariants]);

  if (!model) return null;

  const samePlantModelsWithBom = samePlantOtherModels.filter((m) => extractModelBom(m).length > 0);

  const toggleSyncId = (id) => {
    setSelectedSyncIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleCopyBom = (sourceId) => {
    setCopySourceModelId(sourceId);
    if (!sourceId) return;
    const src = samePlantModelsWithBom.find((m) => m.id === sourceId);
    if (!src) return;
    const srcBom = extractModelBom(src);
    if (srcBom.length === 0) return;
    setRows(
      srcBom.map((b, idx) => ({
        key: `copy-${idx}-${Date.now()}`,
        material_id: b.material_id,
        qty_per_unit: String(b.qty_per_unit),
      }))
    );
    showToast?.(`Copied ${srcBom.length} BOM item(s) from ${src.code}`, 'success');
  };

  const handleAddRow = () => {
    setRows((prev) => [...prev, { key: `bom-${Date.now()}-${Math.random()}`, material_id: '', qty_per_unit: '1' }]);
  };

  const handleRemoveRow = (idx) => {
    setRows((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleRowChange = (idx, field, value) => {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, [field]: value } : r)));
  };

  const handleSave = async (e) => {
    e.preventDefault();
    const cleaned = [];
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      if (!r.material_id && (!r.qty_per_unit || r.qty_per_unit === '1' || r.qty_per_unit === '')) {
        continue;
      }
      if (!r.material_id) {
        showToast?.(`Row #${i + 1}: Please select a material or remove the empty row`, 'warning');
        return;
      }
      const qty = Number(r.qty_per_unit);
      if (Number.isNaN(qty) || qty <= 0 || qty > 10000) {
        showToast?.(`Row #${i + 1}: Qty per 1 unit must be greater than 0`, 'warning');
        return;
      }
      cleaned.push({ material_id: r.material_id, qty_per_unit: qty });
    }

    setSaving(true);
    try {
      const res = await fetch('/api/bom', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model_id: model.id,
          apply_to_model_ids: selectedSyncIds,
          bom_items: cleaned,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to save BOM');
      }
      showToast?.(json.message || 'BOM saved successfully', 'success');
      onSaved?.(json.updated_model_ids || [model.id], cleaned);
      onClose?.();
    } catch (err) {
      showToast?.(err.message || 'Failed to save BOM', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
      <div className="bg-white rounded-2xl shadow-2xl border border-gray-200 w-full max-w-xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100 bg-gray-50/70">
          <div>
            <h3 className="text-base font-bold text-gray-900">
              🧩 Bill of Materials (BOM) — {model.name}
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Base Model: <span className="font-bold text-gray-800">{targetFamily?.displayName || model.name}</span> •{' '}
              <span className="font-mono font-bold text-gray-700">{model.code}</span> ({modelPlant} Plant)
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-400 hover:text-gray-700 text-lg font-bold px-2"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSave} className="p-6 overflow-y-auto space-y-4">
          {samePlantModelsWithBom.length > 0 && (
            <div className="bg-indigo-50/70 border border-indigo-200 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <span className="text-xs font-bold text-indigo-900">📋 Quick Copy Recipe From:</span>
              <select
                value={copySourceModelId}
                onChange={(e) => handleCopyBom(e.target.value)}
                className="input-field text-xs py-1.5 sm:w-64 bg-white"
              >
                <option value="">-- Select model to copy BOM --</option>
                {samePlantModelsWithBom.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.code}) — {extractModelBom(m).length} items
                  </option>
                ))}
              </select>
            </div>
          )}

          {loadingMats ? (
            <div className="py-8 text-center text-xs text-gray-500">Loading {modelPlant} plant materials...</div>
          ) : materials.length === 0 ? (
            <div className="py-8 text-center bg-amber-50 border border-dashed border-amber-300 rounded-xl space-y-2 px-4">
              <p className="text-xs font-bold text-amber-900">
                No materials / components added yet for {modelPlant} Plant!
              </p>
              <p className="text-[11px] text-amber-700">
                First create motors, pumps, body, honeycomb pads or cartons in Materials &amp; Bills.
              </p>
              <Link
                href="/raw-material"
                className="inline-flex items-center px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-bold hover:bg-amber-700"
              >
                🧱 Open {modelPlant} Materials →
              </Link>
            </div>
          ) : (
            <div className="space-y-2.5">
              {rows.map((r, idx) => {
                const mat = materials.find((m) => m.id === r.material_id);
                return (
                  <div
                    key={r.key}
                    className="grid grid-cols-12 gap-2 items-center bg-gray-50 p-2.5 rounded-xl border border-gray-200"
                  >
                    <div className="col-span-7">
                      <select
                        value={r.material_id}
                        onChange={(e) => handleRowChange(idx, 'material_id', e.target.value)}
                        className="input-field text-xs font-semibold bg-white"
                      >
                        <option value="">-- Choose Component / Material --</option>
                        {materials.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name} ({m.current_stock} {m.unit})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="col-span-4 relative">
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={r.qty_per_unit}
                        onChange={(e) => handleRowChange(idx, 'qty_per_unit', e.target.value)}
                        placeholder="Qty / 1 unit"
                        className="input-field text-xs font-bold pr-11 bg-white"
                      />
                      <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-bold text-gray-400">
                        {mat?.unit || 'qty'}
                      </span>
                    </div>
                    <div className="col-span-1 text-right">
                      <button
                        type="button"
                        onClick={() => handleRemoveRow(idx)}
                        className="text-red-500 hover:text-red-700 font-bold text-sm px-1"
                        title="Remove component"
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                );
              })}

              <button
                type="button"
                onClick={handleAddRow}
                className="w-full py-2 border border-dashed border-gray-300 rounded-xl text-xs font-bold text-gray-600 hover:text-primary-700 hover:border-primary-400 hover:bg-primary-50/40"
              >
                ➕ Add Component / Part to BOM
              </button>
            </div>
          )}

          {/* Brand Variants & Other Models Multi-Sync Section */}
          {(siblingBrandVariants.length > 0 || extraPlantModels.length > 0) && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-bold text-emerald-950">
                    🔗 Also Apply Same BOM to Other Brand Variants
                  </div>
                  <p className="text-[11px] text-emerald-800">
                    Same physical model different brand names — 1 save updates all checked brands together!
                  </p>
                </div>
                {siblingBrandVariants.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const allSibIds = siblingBrandVariants.map((s) => s.id);
                      const allChecked = allSibIds.every((id) => selectedSyncIds.includes(id));
                      setSelectedSyncIds((prev) =>
                        allChecked
                          ? prev.filter((id) => !allSibIds.includes(id))
                          : Array.from(new Set([...prev, ...allSibIds]))
                      );
                    }}
                    className="text-[11px] font-bold text-emerald-800 underline shrink-0"
                  >
                    {siblingBrandVariants.every((s) => selectedSyncIds.includes(s.id))
                      ? 'Uncheck Brands'
                      : 'Check All Brands'}
                  </button>
                )}
              </div>

              {siblingBrandVariants.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {siblingBrandVariants.map((sib) => {
                    const sibBom = extractModelBom(sib);
                    const fam = resolveBaseModelFamily(sib);
                    const checked = selectedSyncIds.includes(sib.id);
                    return (
                      <label
                        key={sib.id}
                        className={`flex items-center justify-between gap-2 p-2 rounded-lg border text-xs cursor-pointer transition-colors ${
                          checked
                            ? 'bg-white border-emerald-400 text-gray-900 shadow-xs'
                            : 'bg-white/60 border-gray-200 text-gray-600'
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSyncId(sib.id)}
                            className="rounded text-emerald-600"
                          />
                          <span className="truncate font-semibold" title={sib.name}>
                            {sib.name}
                          </span>
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-900 text-[10px] font-bold shrink-0">
                          {fam.brandPrefix}
                          {sibBom.length === 0 ? ' • Empty' : ''}
                        </span>
                      </label>
                    );
                  })}
                </div>
              ) : (
                <p className="text-[11px] text-emerald-800/80 italic">
                  No auto-detected brand siblings found at {modelPlant}.
                </p>
              )}

              {extraPlantModels.length > 0 && (
                <div className="pt-1 border-t border-emerald-200/70">
                  <button
                    type="button"
                    onClick={() => setShowOtherModelsPicker((p) => !p)}
                    className="text-[11px] font-bold text-indigo-800 hover:underline"
                  >
                    {showOtherModelsPicker
                      ? '▼ Hide Other Models'
                      : `▶ + Apply to Other Models at ${modelPlant} (${extraPlantModels.length})`}
                  </button>
                  {showOtherModelsPicker && (
                    <div className="mt-2 max-h-36 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      {extraPlantModels.map((om) => {
                        const checked = selectedSyncIds.includes(om.id);
                        return (
                          <label
                            key={om.id}
                            className="flex items-center gap-2 p-1.5 rounded-lg bg-white border border-gray-200 text-[11px] cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleSyncId(om.id)}
                              className="rounded text-indigo-600"
                            />
                            <span className="truncate font-medium">{om.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-between pt-3 border-t border-gray-100">
            <button
              type="button"
              onClick={() => setRows([])}
              className="text-xs font-semibold text-gray-500 hover:text-red-600"
            >
              Clear All BOM Items
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="btn-secondary text-xs py-2 px-4"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving || loadingMats}
                className="btn-primary text-xs py-2 px-5"
              >
                {saving
                  ? 'Saving BOM...'
                  : selectedSyncIds.length > 0
                  ? `💾 Save & Sync (${selectedSyncIds.length + 1} Models)`
                  : '💾 Save Model BOM'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
