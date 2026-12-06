'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { usePlant } from '@/contexts/PlantContext';
import AppShell from '@/components/AppShell';
import StatsCard from '@/components/StatsCard';
import LoadingSpinner from '@/components/LoadingSpinner';
import { useToast } from '@/components/Toast';

const UNIT_OPTIONS = ['kg', 'rolls', 'sheets', 'liters', 'pcs', 'bags', 'boxes', 'bundles'];

function getMaterialImage(material) {
  const text = `${material?.name || ''} ${material?.unit || ''}`.toLowerCase();
  if (/(glue|gum|adhesive|resin|chemical|liquid|drum|liter)/.test(text)) {
    return '/images/raw-materials/glue-drums.jpg';
  }
  return '/images/raw-materials/honeycomb-sheets.jpg';
}

export default function RawMaterialPage() {
  const { employee } = useAuth();
  const { activePlant } = usePlant();
  const { showToast } = useToast();

  const [materials, setMaterials] = useState([]);
  const [logs, setLogs] = useState([]);
  const [summary, setSummary] = useState({
    total_materials: 0,
    low_stock_count: 0,
    today_in: 0,
    today_used: 0,
  });
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');

  // Left-panel batch entry form: 'use_stock' | 'add_stock'
  const [entryMode, setEntryMode] = useState('use_stock');
  const [rows, setRows] = useState([{ material_id: '', quantity: '' }]);
  const [entryNotes, setEntryNotes] = useState('');
  const [submittingEntry, setSubmittingEntry] = useState(false);

  // Create Raw Material modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newUnit, setNewUnit] = useState('kg');
  const [newOpeningStock, setNewOpeningStock] = useState('');
  const [newMinStock, setNewMinStock] = useState('10');
  const [newNotes, setNewNotes] = useState('');
  const [creating, setCreating] = useState(false);

  // Edit Raw Material modal
  const [editingMaterial, setEditingMaterial] = useState(null);
  const [editName, setEditName] = useState('');
  const [editUnit, setEditUnit] = useState('kg');
  const [editMinStock, setEditMinStock] = useState('0');
  const [editNotes, setEditNotes] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Delete confirmation (either material or log entry)
  const [deletingTarget, setDeletingTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const fetchRawMaterials = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/raw-materials');
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to load raw materials');
      }
      setMaterials(data.materials || []);
      setLogs(data.logs || []);
      setSummary(
        data.summary || {
          total_materials: 0,
          low_stock_count: 0,
          today_in: 0,
          today_used: 0,
        }
      );
    } catch (err) {
      showToast(err.message || 'Error loading raw materials', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    fetchRawMaterials();
  }, [fetchRawMaterials, activePlant]);

  const filteredMaterials = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    if (!q) return materials;
    return materials.filter(
      (m) =>
        m.name?.toLowerCase().includes(q) ||
        m.unit?.toLowerCase().includes(q) ||
        m.notes?.toLowerCase().includes(q)
    );
  }, [materials, searchQuery]);

  const handleRowChange = (index, field, value) => {
    setRows((prev) => prev.map((r, i) => (i === index ? { ...r, [field]: value } : r)));
  };

  const handleAddRow = () => {
    setRows((prev) => [...prev, { material_id: '', quantity: '' }]);
  };

  const handleRemoveRow = (index) => {
    if (rows.length <= 1) return;
    setRows((prev) => prev.filter((_, i) => i !== index));
  };

  const handleQuickAction = (matId, mode) => {
    setEntryMode(mode);
    setRows([{ material_id: matId, quantity: '' }]);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleSubmitEntry = async (e) => {
    e.preventDefault();
    const validEntries = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r.material_id) {
        showToast(`Row #${i + 1}: Please select a raw material`, 'warning');
        return;
      }
      const q = parseInt(r.quantity, 10);
      if (Number.isNaN(q) || q <= 0) {
        showToast(`Row #${i + 1}: Quantity must be a whole number greater than 0`, 'warning');
        return;
      }
      validEntries.push({ material_id: r.material_id, quantity: q });
    }

    setSubmittingEntry(true);
    try {
      const res = await fetch('/api/raw-materials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: entryMode,
          entries: validEntries,
          notes: entryNotes.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to save entry');
      }
      showToast(data.message || 'Stock updated successfully', 'success');
      setRows([{ material_id: '', quantity: '' }]);
      setEntryNotes('');
      await fetchRawMaterials();
    } catch (err) {
      showToast(err.message || 'Failed to submit', 'error');
    } finally {
      setSubmittingEntry(false);
    }
  };

  const handleCreateMaterial = async (e) => {
    e.preventDefault();
    if (!newName.trim()) {
      showToast('Raw material name is required', 'warning');
      return;
    }
    setCreating(true);
    try {
      const res = await fetch('/api/raw-materials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create_material',
          name: newName.trim(),
          unit: newUnit,
          opening_stock: newOpeningStock ? parseInt(newOpeningStock, 10) : 0,
          min_stock: newMinStock ? parseInt(newMinStock, 10) : 0,
          notes: newNotes.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to create raw material');
      }
      showToast(data.message || 'Raw material created', 'success');
      setShowCreateModal(false);
      setNewName('');
      setNewUnit('kg');
      setNewOpeningStock('');
      setNewMinStock('10');
      setNewNotes('');
      await fetchRawMaterials();
    } catch (err) {
      showToast(err.message || 'Failed to create raw material', 'error');
    } finally {
      setCreating(false);
    }
  };

  const openEditModal = (mat) => {
    setEditingMaterial(mat);
    setEditName(mat.name || '');
    setEditUnit(mat.unit || 'kg');
    setEditMinStock(String(mat.min_stock ?? 0));
    setEditNotes(mat.notes || '');
  };

  const handleSaveEdit = async (e) => {
    e.preventDefault();
    if (!editingMaterial || !editName.trim()) return;
    setSavingEdit(true);
    try {
      const res = await fetch('/api/raw-materials', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingMaterial.id,
          name: editName.trim(),
          unit: editUnit,
          min_stock: parseInt(editMinStock, 10) || 0,
          notes: editNotes.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to update raw material');
      }
      showToast(data.message || 'Updated successfully', 'success');
      setEditingMaterial(null);
      await fetchRawMaterials();
    } catch (err) {
      showToast(err.message || 'Failed to update', 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingTarget) return;
    setDeleting(true);
    try {
      const query =
        deletingTarget.kind === 'log'
          ? `log_id=${encodeURIComponent(deletingTarget.item.id)}`
          : `id=${encodeURIComponent(deletingTarget.item.id)}`;
      const res = await fetch(`/api/raw-materials?${query}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Delete failed');
      }
      showToast(data.message || 'Deleted successfully', 'success');
      setDeletingTarget(null);
      await fetchRawMaterials();
    } catch (err) {
      showToast(err.message || 'Failed to delete', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const formatTime = (iso) => {
    if (!iso) return '—';
    return new Date(iso).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  return (
    <AppShell allowedRoles={['owner', 'admin', 'production', 'dispatch']}>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <div className="flex items-center space-x-2.5 flex-wrap gap-y-1">
              <h1 className="text-2xl font-bold text-gray-900">🧱 F37 Raw Material &amp; Usage</h1>
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-900 border border-amber-200">
                🏭 F37 Honeycomb Plant
              </span>
            </div>
            <p className="mt-1 text-sm text-gray-500">
              Create raw materials, add incoming stock, and enter quantity used to keep live stock accurate.
            </p>
          </div>

          <div className="flex items-center space-x-2">
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="btn-primary text-xs py-2.5 px-4 flex items-center space-x-1.5 shadow-sm"
            >
              <span>➕</span>
              <span>Create Raw Material</span>
            </button>
            <button
              type="button"
              onClick={fetchRawMaterials}
              disabled={loading}
              className="btn-secondary text-xs py-2.5 px-3"
              title="Refresh"
            >
              🔄 Refresh
            </button>
          </div>
        </div>

        {/* Summary KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatsCard
            title="Raw Materials"
            value={summary.total_materials}
            icon="🧱"
            color="indigo"
            subtitle="Active F37 materials"
          />
          <StatsCard
            title="Used Today"
            value={summary.today_used}
            icon="📉"
            color="yellow"
            subtitle="Quantity consumed today"
          />
          <StatsCard
            title="Added Today"
            value={summary.today_in}
            icon="📥"
            color="green"
            subtitle="Stock received today"
          />
          <StatsCard
            title="Low Stock Alerts"
            value={summary.low_stock_count}
            icon="⚠️"
            color="red"
            subtitle="At or below min level"
          />
        </div>

        {/* Main 2-Column Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* LEFT: Log Usage or Add Stock Form */}
          <div className="lg:col-span-5">
            <div className="card border border-gray-200 shadow-sm space-y-4">
              <div className="flex items-center justify-between border-b border-gray-100 pb-3">
                <h2 className="text-base font-bold text-gray-900">
                  {entryMode === 'use_stock' ? '📉 Enter Material Used' : '📥 Add Incoming Stock'}
                </h2>
                <span className="text-[11px] font-semibold text-gray-500">
                  Auto-updates stock
                </span>
              </div>

              {/* Mode Switch */}
              <div className="grid grid-cols-2 gap-2 bg-gray-100 p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() => setEntryMode('use_stock')}
                  className={`py-2 px-3 rounded-lg text-xs font-bold transition-all ${
                    entryMode === 'use_stock'
                      ? 'bg-amber-600 text-white shadow-sm'
                      : 'text-gray-700 hover:bg-white/60'
                  }`}
                >
                  📉 Quantity Used (-)
                </button>
                <button
                  type="button"
                  onClick={() => setEntryMode('add_stock')}
                  className={`py-2 px-3 rounded-lg text-xs font-bold transition-all ${
                    entryMode === 'add_stock'
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'text-gray-700 hover:bg-white/60'
                  }`}
                >
                  📥 Add Stock (+)
                </button>
              </div>

              {materials.length === 0 ? (
                <div className="py-8 text-center bg-gray-50 rounded-xl border border-dashed border-gray-300 space-y-3">
                  <p className="text-sm font-semibold text-gray-700">No raw materials created yet.</p>
                  <button
                    type="button"
                    onClick={() => setShowCreateModal(true)}
                    className="btn-primary text-xs py-2 px-4"
                  >
                    ➕ Create First Raw Material
                  </button>
                </div>
              ) : (
                <form onSubmit={handleSubmitEntry} className="space-y-4">
                  <div className="space-y-3">
                    {rows.map((row, idx) => {
                      const selectedMat = materials.find((m) => m.id === row.material_id);
                      const qtyNum = parseInt(row.quantity, 10);
                      const validQty = !Number.isNaN(qtyNum) && qtyNum > 0;
                      const afterStock = selectedMat && validQty
                        ? entryMode === 'use_stock'
                          ? selectedMat.current_stock - qtyNum
                          : selectedMat.current_stock + qtyNum
                        : null;

                      return (
                        <div
                          key={idx}
                          className="p-3 rounded-xl border border-gray-200 bg-gray-50/70 space-y-2"
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-[11px] font-bold text-gray-500 uppercase">
                              Item #{idx + 1}
                            </span>
                            {rows.length > 1 && (
                              <button
                                type="button"
                                onClick={() => handleRemoveRow(idx)}
                                className="text-xs font-semibold text-red-600 hover:text-red-800"
                              >
                                Remove
                              </button>
                            )}
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                            <div className="sm:col-span-7">
                              <select
                                value={row.material_id}
                                onChange={(e) => handleRowChange(idx, 'material_id', e.target.value)}
                                className="input-field text-xs font-semibold"
                                required
                              >
                                <option value="">-- Select Raw Material --</option>
                                {materials.map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {m.name} ({m.current_stock} {m.unit})
                                  </option>
                                ))}
                              </select>
                            </div>

                            <div className="sm:col-span-5">
                              <div className="relative">
                                <input
                                  type="number"
                                  min="1"
                                  step="1"
                                  value={row.quantity}
                                  onChange={(e) => handleRowChange(idx, 'quantity', e.target.value)}
                                  placeholder={entryMode === 'use_stock' ? 'Used qty' : 'Added qty'}
                                  className="input-field text-xs font-bold pr-12"
                                  required
                                />
                                {selectedMat && (
                                  <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] font-bold text-gray-400">
                                    {selectedMat.unit}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          {selectedMat && (
                            <div className="flex items-center justify-between text-[11px] pt-1">
                              <span className="text-gray-600">
                                Current Stock:{' '}
                                <strong className="font-mono text-gray-900">
                                  {selectedMat.current_stock} {selectedMat.unit}
                                </strong>
                              </span>
                              {afterStock !== null && (
                                <span
                                  className={`font-bold font-mono ${
                                    afterStock < 0
                                      ? 'text-red-600'
                                      : entryMode === 'use_stock'
                                      ? 'text-amber-700'
                                      : 'text-emerald-700'
                                  }`}
                                >
                                  After: {afterStock} {selectedMat.unit}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    onClick={handleAddRow}
                    className="w-full py-2 border border-dashed border-gray-300 rounded-xl text-xs font-bold text-gray-600 hover:text-primary-700 hover:border-primary-400 hover:bg-primary-50/40 transition-colors"
                  >
                    ➕ Add Another Material
                  </button>

                  <div>
                    <label className="label text-xs">Remarks / Shift Note (Optional)</label>
                    <input
                      type="text"
                      value={entryNotes}
                      onChange={(e) => setEntryNotes(e.target.value)}
                      placeholder={
                        entryMode === 'use_stock'
                          ? 'e.g., Morning shift pad cutting / glue batch'
                          : 'e.g., Supplier bill #1042'
                      }
                      className="input-field text-xs"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={submittingEntry}
                    className={`w-full py-2.5 px-4 rounded-xl text-xs font-bold text-white shadow-sm transition-colors ${
                      entryMode === 'use_stock'
                        ? 'bg-amber-600 hover:bg-amber-700'
                        : 'bg-emerald-600 hover:bg-emerald-700'
                    }`}
                  >
                    {submittingEntry
                      ? 'Saving...'
                      : entryMode === 'use_stock'
                      ? '📉 Record Used Quantity & Update Stock'
                      : '📥 Add Stock & Update Balance'}
                  </button>
                </form>
              )}
            </div>
          </div>

          {/* RIGHT: Current Raw Material Stock + Recent Logs */}
          <div className="lg:col-span-7 space-y-6">
            {/* Stock Table */}
            <div className="card border border-gray-200 shadow-sm space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-gray-100 pb-3">
                <div>
                  <h2 className="text-base font-bold text-gray-900">Raw Material Stock Balance</h2>
                  <p className="text-xs text-gray-500">Live remaining quantity for each F37 raw material</p>
                </div>
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="🔍 Search material..."
                  className="input-field text-xs sm:w-56"
                />
              </div>

              {loading ? (
                <div className="py-12 flex justify-center">
                  <LoadingSpinner message="Loading raw materials..." size="md" />
                </div>
              ) : filteredMaterials.length === 0 ? (
                <div className="py-10 text-center text-gray-500 text-xs">
                  {searchQuery ? `No raw materials match "${searchQuery}".` : 'No raw materials created yet.'}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {filteredMaterials.map((m) => {
                    const maxBase = Math.max(m.total_in || 0, m.current_stock || 0, 1);
                    const pct = Math.max(0, Math.min(100, Math.round((m.current_stock / maxBase) * 100)));
                    const statusLabel =
                      m.current_stock <= 0 ? 'Out of Stock' : m.is_low_stock ? 'Low Stock' : 'In Stock';
                    const statusBadgeClass =
                      m.current_stock <= 0
                        ? 'bg-red-500/90 text-white'
                        : m.is_low_stock
                        ? 'bg-amber-500/90 text-white'
                        : 'bg-emerald-500/90 text-white';
                    const barClass =
                      m.current_stock <= 0
                        ? 'bg-red-500'
                        : m.is_low_stock
                        ? 'bg-amber-500'
                        : 'bg-emerald-500';

                    return (
                      <div
                        key={m.id}
                        className={`group rounded-2xl border bg-white shadow-sm hover:shadow-md transition-all overflow-hidden flex flex-col justify-between ${
                          m.current_stock <= 0
                            ? 'border-red-200'
                            : m.is_low_stock
                            ? 'border-amber-200'
                            : 'border-gray-200'
                        }`}
                      >
                        {/* Visual Image Header */}
                        <div className="relative h-32 w-full overflow-hidden bg-slate-100">
                          <img
                            src={getMaterialImage(m)}
                            alt={m.name}
                            className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                          />
                          <div className="absolute inset-0 bg-gradient-to-t from-slate-950/80 via-slate-900/25 to-transparent" />

                          {/* Top Badges */}
                          <div className="absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2">
                            <span className="px-2 py-0.5 rounded-full bg-white/90 backdrop-blur-xs text-slate-800 text-[10px] font-bold uppercase tracking-wider shadow-xs">
                              {m.unit}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold shadow-xs backdrop-blur-xs ${statusBadgeClass}`}
                            >
                              {statusLabel}
                            </span>
                          </div>

                          {/* Bottom Title on Image */}
                          <div className="absolute bottom-2.5 left-3 right-3">
                            <h3
                              className="text-base font-extrabold text-white truncate drop-shadow-sm"
                              title={m.name}
                            >
                              {m.name}
                            </h3>
                            {m.notes && (
                              <p className="text-[11px] text-slate-200/90 truncate" title={m.notes}>
                                {m.notes}
                              </p>
                            )}
                          </div>
                        </div>

                        {/* Card Body */}
                        <div className="p-4 space-y-3 flex-1 flex flex-col justify-between">
                          {/* Quantity Hero */}
                          <div className="space-y-2">
                            <div className="flex items-baseline justify-between">
                              <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-400">
                                Available Stock
                              </span>
                              <div
                                className={`text-2xl font-black font-mono leading-none ${
                                  m.current_stock <= 0
                                    ? 'text-red-600'
                                    : m.is_low_stock
                                    ? 'text-amber-700'
                                    : 'text-emerald-700'
                                }`}
                              >
                                {m.current_stock.toLocaleString()}{' '}
                                <span className="text-xs font-bold text-gray-500">{m.unit}</span>
                              </div>
                            </div>

                            {/* Stock Health Bar */}
                            <div className="h-1.5 w-full rounded-full bg-gray-100 overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all duration-300 ${barClass}`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>

                          {/* In / Used / Min Metrics */}
                          <div className="grid grid-cols-3 gap-1.5 text-center bg-gray-50/90 p-2 rounded-xl border border-gray-100 text-[11px]">
                            <div>
                              <span className="text-[10px] text-gray-400 block">Total In</span>
                              <strong className="text-emerald-700 font-mono">
                                +{m.total_in.toLocaleString()}
                              </strong>
                            </div>
                            <div className="border-x border-gray-200/80">
                              <span className="text-[10px] text-gray-400 block">Used</span>
                              <strong className="text-amber-700 font-mono">
                                -{m.total_used.toLocaleString()}
                              </strong>
                            </div>
                            <div>
                              <span className="text-[10px] text-gray-400 block">Min Alert</span>
                              <strong className="text-gray-700 font-mono">
                                {m.min_stock > 0 ? m.min_stock : '—'}
                              </strong>
                            </div>
                          </div>

                          {/* Action Buttons */}
                          <div className="flex items-center justify-between gap-2 pt-1 border-t border-gray-100">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleQuickAction(m.id, 'use_stock')}
                                className="px-2.5 py-1.5 rounded-lg bg-amber-50 text-amber-800 hover:bg-amber-100 border border-amber-200 text-[11px] font-bold transition-colors"
                                title="Log usage"
                              >
                                📉 Use
                              </button>
                              <button
                                type="button"
                                onClick={() => handleQuickAction(m.id, 'add_stock')}
                                className="px-2.5 py-1.5 rounded-lg bg-emerald-50 text-emerald-800 hover:bg-emerald-100 border border-emerald-200 text-[11px] font-bold transition-colors"
                                title="Add stock"
                              >
                                📥 Add
                              </button>
                            </div>

                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openEditModal(m)}
                                className="p-1.5 rounded-lg bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200 text-xs font-bold transition-colors"
                                title="Edit material"
                              >
                                ✏️
                              </button>
                              <button
                                type="button"
                                onClick={() => setDeletingTarget({ kind: 'material', item: m })}
                                className="p-1.5 rounded-lg bg-red-50 text-red-700 hover:bg-red-100 border border-red-200 text-xs font-bold transition-colors"
                                title="Delete material"
                              >
                                🗑️
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Recent Usage & Stock Logs */}
            <div className="card border border-gray-200 shadow-sm space-y-3">
              <div className="flex items-center justify-between border-b border-gray-100 pb-3">
                <div>
                  <h2 className="text-base font-bold text-gray-900">Recent Usage &amp; Stock Logs</h2>
                  <p className="text-xs text-gray-500">Every material used or added (delete to reverse if mistaken)</p>
                </div>
                <span className="text-xs font-semibold text-gray-500">{logs.length} entries</span>
              </div>

              {logs.length === 0 ? (
                <div className="py-8 text-center text-xs text-gray-400">
                  No usage or stock-in entries recorded yet.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full divide-y divide-gray-100 text-xs">
                    <thead>
                      <tr className="bg-gray-50 text-gray-500 uppercase text-[10px] font-bold">
                        <th className="px-3 py-2 text-left">Time</th>
                        <th className="px-3 py-2 text-left">Material</th>
                        <th className="px-3 py-2 text-center">Type</th>
                        <th className="px-3 py-2 text-right">Quantity</th>
                        <th className="px-3 py-2 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 bg-white">
                      {logs.map((log) => (
                        <tr key={log.id} className="hover:bg-gray-50/70">
                          <td className="px-3 py-2 whitespace-nowrap text-gray-600">
                            <div>{formatTime(log.created_at)}</div>
                            <div className="text-[10px] text-gray-400">{log.employee_name}</div>
                          </td>
                          <td className="px-3 py-2">
                            <div className="font-semibold text-gray-900">{log.material_name}</div>
                            {log.notes && (
                              <div className="text-[10px] text-gray-400 italic truncate max-w-[200px]">
                                {log.notes}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2 text-center whitespace-nowrap">
                            {log.type === 'used' ? (
                              <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold">
                                📉 Used
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-bold">
                                📥 Added
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-bold whitespace-nowrap">
                            <span className={log.type === 'used' ? 'text-amber-700' : 'text-emerald-700'}>
                              {log.type === 'used' ? '-' : '+'}
                              {log.quantity.toLocaleString()} {log.unit}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => setDeletingTarget({ kind: 'log', item: log })}
                              className="px-2 py-1 bg-red-50 text-red-700 hover:bg-red-100 rounded border border-red-200 text-[11px] font-bold"
                              title="Delete entry and reverse stock"
                            >
                              🗑️ Delete
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* CREATE RAW MATERIAL MODAL */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-xl border border-gray-200 w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <h3 className="text-base font-bold text-gray-900">➕ Create Raw Material (F37)</h3>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="text-gray-400 hover:text-gray-600 text-lg font-bold"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCreateMaterial} className="space-y-3">
              <div>
                <label className="label">
                  Material Name <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g., Kraft Paper Roll, Glue Drum, Chemical"
                  className="input-field text-sm"
                  required
                  autoFocus
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">Unit</label>
                  <select
                    value={newUnit}
                    onChange={(e) => setNewUnit(e.target.value)}
                    className="input-field text-sm"
                  >
                    {UNIT_OPTIONS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label">Opening Stock</label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={newOpeningStock}
                    onChange={(e) => setNewOpeningStock(e.target.value)}
                    placeholder="0"
                    className="input-field text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="label">Low Stock Alert Level</label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={newMinStock}
                  onChange={(e) => setNewMinStock(e.target.value)}
                  placeholder="10"
                  className="input-field text-sm"
                />
              </div>

              <div>
                <label className="label">Notes (Optional)</label>
                <input
                  type="text"
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                  placeholder="Optional details or supplier info"
                  className="input-field text-sm"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="btn-secondary text-xs py-2 px-4"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="btn-primary text-xs py-2 px-4"
                >
                  {creating ? 'Creating...' : 'Create Material'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT RAW MATERIAL MODAL */}
      {editingMaterial && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-xl border border-gray-200 w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <h3 className="text-base font-bold text-gray-900">✏️ Edit Raw Material</h3>
              <button
                type="button"
                onClick={() => setEditingMaterial(null)}
                className="text-gray-400 hover:text-gray-600 text-lg font-bold"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-3">
              <div>
                <label className="label">
                  Material Name <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="input-field text-sm"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">Unit</label>
                  <select
                    value={editUnit}
                    onChange={(e) => setEditUnit(e.target.value)}
                    className="input-field text-sm"
                  >
                    {UNIT_OPTIONS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label">Low Stock Alert Level</label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={editMinStock}
                    onChange={(e) => setEditMinStock(e.target.value)}
                    className="input-field text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="label">Notes</label>
                <input
                  type="text"
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className="input-field text-sm"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setEditingMaterial(null)}
                  className="btn-secondary text-xs py-2 px-4"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="btn-primary text-xs py-2 px-4"
                >
                  {savingEdit ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DELETE CONFIRMATION MODAL */}
      {deletingTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-xl border border-gray-200 w-full max-w-sm p-6 space-y-4">
            <h3 className="text-base font-bold text-gray-900">
              {deletingTarget.kind === 'log' ? '🗑️ Delete Log Entry?' : '🗑️ Remove Raw Material?'}
            </h3>
            <p className="text-xs text-gray-600">
              {deletingTarget.kind === 'log' ? (
                <>
                  Delete this <strong>{deletingTarget.item.type === 'used' ? 'usage' : 'stock-in'}</strong> entry of{' '}
                  <strong>
                    {deletingTarget.item.quantity} {deletingTarget.item.unit}
                  </strong>{' '}
                  for <strong>{deletingTarget.item.material_name}</strong>? Stock balance will automatically adjust.
                </>
              ) : (
                <>
                  Remove <strong>{deletingTarget.item.name}</strong> from the active F37 raw material list?
                </>
              )}
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeletingTarget(null)}
                className="btn-secondary text-xs py-2 px-4"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={deleting}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold"
              >
                {deleting ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
