'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { resolveModelManufacturingPlant, extractModelBom } from '@/lib/plants';

export default function BomEditorModal({
  model,
  allModels = [],
  onClose,
  onSaved,
  showToast,
}) {
  const modelPlant = model ? resolveModelManufacturingPlant(model) : 'E41 G2';
  const [materials, setMaterials] = useState([]);
  const [loadingMats, setLoadingMats] = useState(true);
  const [rows, setRows] = useState([]);
  const [copySourceModelId, setCopySourceModelId] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!model) return;
    const initialBom = extractModelBom(model);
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
  }, [model, modelPlant, showToast]);

  if (!model) return null;

  const samePlantModelsWithBom = (allModels || []).filter((m) => {
    if (!m || m.id === model.id) return false;
    if (resolveModelManufacturingPlant(m) !== modelPlant) return false;
    return extractModelBom(m).length > 0;
  });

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
          bom_items: cleaned,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to save BOM');
      }
      showToast?.(json.message || 'BOM saved successfully', 'success');
      onSaved?.(model.id, cleaned);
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
              Per 1 unit of <span className="font-mono font-bold text-gray-700">{model.code}</span> ({modelPlant} Plant)
              • Auto-deducts on production entry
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
                {saving ? 'Saving BOM...' : '💾 Save Model BOM'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
