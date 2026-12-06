'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import LoadingSpinner from '@/components/LoadingSpinner';
import { useToast } from '@/components/Toast';
import { getTodayIST } from '@/lib/date';
import { COOLER_PLANTS } from '@/lib/plants';

const TABS = [
  { id: 'production', label: '🏭 Silli Production' },
  { id: 'dispatch', label: '🚚 Dispatch (Back/Side)' },
  { id: 'stock', label: '📦 Pad Stock' },
  { id: 'raw', label: '🧪 Raw Materials' },
  { id: 'models', label: '⚙️ Model Silli Setup' },
];

export default function HoneycombWorkspace({ initialTab = 'production' }) {
  const { showToast } = useToast();

  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [activeTab, setActiveTab] = useState(initialTab);

  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab]);

  const [models, setModels] = useState([]);
  const [productionLogs, setProductionLogs] = useState([]);
  const [dispatches, setDispatches] = useState([]);
  const [rawMaterials, setRawMaterials] = useState([]);
  const [rawMaterialLogs, setRawMaterialLogs] = useState([]);
  const [coolerModels, setCoolerModels] = useState([]);

  // Production Form State
  const [prodDate, setProdDate] = useState(() => getTodayIST());
  const [prodModelId, setProdModelId] = useState('');
  const [backSilliQty, setBackSilliQty] = useState('');
  const [sideSilliQty, setSideSilliQty] = useState('');
  const [backPadsOverride, setBackPadsOverride] = useState('');
  const [sidePadsOverride, setSidePadsOverride] = useState('');
  const [prodNotes, setProdNotes] = useState('');
  const [savingProd, setSavingProd] = useState(false);

  // Dispatch Form State
  const [dispDate, setDispDate] = useState(() => getTodayIST());
  const [destPlant, setDestPlant] = useState('E41 G2');
  const [customDest, setCustomDest] = useState('');
  const [vehicleNo, setVehicleNo] = useState('');
  const [challanNo, setChallanNo] = useState('');
  const [dispRemarks, setDispRemarks] = useState('');
  const [dispModelId, setDispModelId] = useState('');
  const [dispBackQty, setDispBackQty] = useState('');
  const [dispSideQty, setDispSideQty] = useState('');
  const [dispCart, setDispCart] = useState([]);
  const [savingDisp, setSavingDisp] = useState(false);

  // Raw Material Form State
  const [rmTxnMatId, setRmTxnMatId] = useState('');
  const [rmTxnType, setRmTxnType] = useState('IN');
  const [rmTxnQty, setRmTxnQty] = useState('');
  const [rmTxnDate, setRmTxnDate] = useState(() => getTodayIST());
  const [rmTxnNote, setRmTxnNote] = useState('');
  const [savingRmTxn, setSavingRmTxn] = useState(false);

  const [showNewMatForm, setShowNewMatForm] = useState(false);
  const [newMatName, setNewMatName] = useState('');
  const [newMatCategory, setNewMatCategory] = useState('Roll');
  const [newMatUnit, setNewMatUnit] = useState('kg');
  const [newMatOpening, setNewMatOpening] = useState('0');
  const [newMatMin, setNewMatMin] = useState('0');
  const [savingNewMat, setSavingNewMat] = useState(false);

  // Model Silli Config Form State
  const [editingModelId, setEditingModelId] = useState(null);
  const [cfgName, setCfgName] = useState('');
  const [cfgCode, setCfgCode] = useState('');
  const [cfgBackSpec, setCfgBackSpec] = useState('');
  const [cfgBackRate, setCfgBackRate] = useState('1');
  const [cfgSideSpec, setCfgSideSpec] = useState('');
  const [cfgSideRate, setCfgSideRate] = useState('1');
  const [savingModel, setSavingModel] = useState(false);

  const fetchData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/honeycomb', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load F37 Honeycomb data');

      setNeedsSetup(Boolean(data.needsSetup));
      setModels(data.models || []);
      setProductionLogs(data.productionLogs || []);
      setDispatches(data.dispatches || []);
      setRawMaterials(data.rawMaterials || []);
      setRawMaterialLogs(data.rawMaterialLogs || []);
      setCoolerModels(data.coolerModels || []);

      if ((data.models || []).length > 0) {
        setProdModelId((prev) => prev || data.models[0].id);
        setDispModelId((prev) => prev || data.models[0].id);
      }
      if ((data.rawMaterials || []).length > 0) {
        setRmTxnMatId((prev) => prev || data.rawMaterials[0].id);
      }
    } catch (err) {
      showToast(err.message || 'Failed to load F37 data', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const selectedProdModel = useMemo(
    () => models.find((m) => m.id === prodModelId) || null,
    [models, prodModelId]
  );

  const selectedDispModel = useMemo(
    () => models.find((m) => m.id === dispModelId) || null,
    [models, dispModelId]
  );

  const kpis = useMemo(() => {
    const today = getTodayIST();
    const totalBack = models.reduce((s, m) => s + Number(m.back_stock || 0), 0);
    const totalSide = models.reduce((s, m) => s + Number(m.side_stock || 0), 0);
    const todayLogs = productionLogs.filter((l) => l.production_date === today);
    const todaySilli = todayLogs.reduce((s, l) => s + Number(l.silli_qty || 0), 0);
    const todayPads = todayLogs.reduce((s, l) => s + Number(l.pads_produced || 0), 0);
    const lowRawCount = rawMaterials.filter(
      (r) => Number(r.min_stock || 0) > 0 && Number(r.current_stock || 0) <= Number(r.min_stock || 0)
    ).length;

    return { totalBack, totalSide, todaySilli, todayPads, lowRawCount };
  }, [models, productionLogs, rawMaterials]);

  const calculatedBackPads = useMemo(() => {
    if (!selectedProdModel || !backSilliQty) return 0;
    return Math.round(Number(backSilliQty) * (Number(selectedProdModel.back_pads_per_silli) || 1));
  }, [selectedProdModel, backSilliQty]);

  const calculatedSidePads = useMemo(() => {
    if (!selectedProdModel || !sideSilliQty) return 0;
    return Math.round(Number(sideSilliQty) * (Number(selectedProdModel.side_pads_per_silli) || 1));
  }, [selectedProdModel, sideSilliQty]);

  const handleSaveProduction = async (e) => {
    e.preventDefault();
    if (!prodModelId) return showToast('Select a model first', 'warning');
    if ((Number(backSilliQty) || 0) <= 0 && (Number(sideSilliQty) || 0) <= 0) {
      return showToast('Enter Back Silli or Side Silli quantity', 'warning');
    }

    setSavingProd(true);
    try {
      const res = await fetch('/api/honeycomb', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'add_production',
          model_id: prodModelId,
          production_date: prodDate,
          back_silli_qty: Number(backSilliQty) || 0,
          side_silli_qty: Number(sideSilliQty) || 0,
          back_pads_override: backPadsOverride !== '' ? Number(backPadsOverride) : undefined,
          side_pads_override: sidePadsOverride !== '' ? Number(sidePadsOverride) : undefined,
          notes: prodNotes,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save production');

      showToast(
        `Saved: +${data.backPadsAdded || 0} Back Pads, +${data.sidePadsAdded || 0} Side Pads`,
        'success'
      );
      setBackSilliQty('');
      setSideSilliQty('');
      setBackPadsOverride('');
      setSidePadsOverride('');
      setProdNotes('');
      await fetchData(true);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSavingProd(false);
    }
  };

  const handleDeleteProduction = async (id) => {
    if (!window.confirm('Delete this production entry and reverse pad stock?')) return;
    try {
      const res = await fetch('/api/honeycomb', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete_production', id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Delete failed');
      showToast('Production entry deleted & stock reversed', 'info');
      await fetchData(true);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleAddToDispatchCart = () => {
    if (!selectedDispModel) return showToast('Select a model', 'warning');
    const bq = Math.max(0, Math.round(Number(dispBackQty) || 0));
    const sq = Math.max(0, Math.round(Number(dispSideQty) || 0));
    if (bq <= 0 && sq <= 0) {
      return showToast('Enter Back Pad Qty or Side Pad Qty (> 0)', 'warning');
    }

    setDispCart((prev) => {
      const existing = prev.find((i) => i.model_id === selectedDispModel.id);
      if (existing) {
        return prev.map((i) =>
          i.model_id === selectedDispModel.id
            ? { ...i, back_qty: i.back_qty + bq, side_qty: i.side_qty + sq }
            : i
        );
      }
      return [
        ...prev,
        {
          model_id: selectedDispModel.id,
          model_name: selectedDispModel.model_name,
          model_code: selectedDispModel.model_code,
          back_qty: bq,
          side_qty: sq,
        },
      ];
    });
    setDispBackQty('');
    setDispSideQty('');
  };

  const handleSubmitDispatch = async (e) => {
    e.preventDefault();
    const finalDest = destPlant === 'OTHER' ? customDest.trim() : destPlant;
    if (!finalDest) return showToast('Select or enter destination plant', 'warning');
    if (dispCart.length === 0) return showToast('Add at least one model to dispatch', 'warning');

    setSavingDisp(true);
    try {
      const res = await fetch('/api/honeycomb', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create_dispatch',
          dispatch_date: dispDate,
          destination_plant: finalDest,
          vehicle_number: vehicleNo,
          challan_number: challanNo,
          remarks: dispRemarks,
          items: dispCart.map((c) => ({
            model_id: c.model_id,
            back_qty: c.back_qty,
            side_qty: c.side_qty,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Dispatch failed');

      showToast(`Honeycomb pads dispatched to ${finalDest}!`, 'success');
      setDispCart([]);
      setVehicleNo('');
      setChallanNo('');
      setDispRemarks('');
      setCustomDest('');
      await fetchData(true);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSavingDisp(false);
    }
  };

  const handleDeleteDispatch = async (id) => {
    if (!window.confirm('Delete this dispatch and restore Back/Side pad stock?')) return;
    try {
      const res = await fetch('/api/honeycomb', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete_dispatch', id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Delete failed');
      showToast('Dispatch deleted & pad stock restored', 'info');
      await fetchData(true);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleSaveRawMaterialTxn = async (e) => {
    e.preventDefault();
    if (!rmTxnMatId) return showToast('Select a raw material', 'warning');
    if (!Number(rmTxnQty) || Number(rmTxnQty) <= 0) {
      return showToast('Enter valid quantity', 'warning');
    }

    setSavingRmTxn(true);
    try {
      const res = await fetch('/api/honeycomb/raw-materials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'log_transaction',
          material_id: rmTxnMatId,
          txn_type: rmTxnType,
          quantity: Number(rmTxnQty),
          log_date: rmTxnDate,
          party_or_reason: rmTxnNote,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to log raw material');

      showToast(`Raw material ${rmTxnType} recorded!`, 'success');
      setRmTxnQty('');
      setRmTxnNote('');
      await fetchData(true);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSavingRmTxn(false);
    }
  };

  const handleCreateRawMaterial = async (e) => {
    e.preventDefault();
    if (!newMatName.trim()) return showToast('Enter raw material name', 'warning');

    setSavingNewMat(true);
    try {
      const res = await fetch('/api/honeycomb/raw-materials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create_material',
          name: newMatName.trim(),
          category: newMatCategory,
          unit: newMatUnit,
          current_stock: Number(newMatOpening) || 0,
          min_stock: Number(newMatMin) || 0,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to add raw material');

      showToast(`Added new raw material: ${newMatName.trim()}`, 'success');
      setNewMatName('');
      setNewMatOpening('0');
      setNewMatMin('0');
      setShowNewMatForm(false);
      await fetchData(true);
      if (data.material?.id) setRmTxnMatId(data.material.id);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSavingNewMat(false);
    }
  };

  const handleDeleteRawLog = async (id) => {
    if (!window.confirm('Delete this raw material log and reverse stock?')) return;
    try {
      const res = await fetch('/api/honeycomb/raw-materials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete_log', id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Delete failed');
      showToast('Raw material log deleted', 'info');
      await fetchData(true);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const resetModelForm = () => {
    setEditingModelId(null);
    setCfgName('');
    setCfgCode('');
    setCfgBackSpec('');
    setCfgBackRate('1');
    setCfgSideSpec('');
    setCfgSideRate('1');
  };

  const handleSaveModelConfig = async (e) => {
    e.preventDefault();
    if (!cfgName.trim()) return showToast('Model name is required', 'warning');

    setSavingModel(true);
    try {
      const res = await fetch('/api/honeycomb', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: editingModelId ? 'update_model' : 'create_model',
          id: editingModelId,
          model_name: cfgName.trim(),
          model_code: cfgCode.trim() || cfgName.trim(),
          back_silli_spec: cfgBackSpec,
          back_pads_per_silli: Number(cfgBackRate) || 1,
          side_silli_spec: cfgSideSpec,
          side_pads_per_silli: Number(cfgSideRate) || 1,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save model config');

      showToast(editingModelId ? 'Model silli config updated' : 'Honeycomb model added!', 'success');
      resetModelForm();
      await fetchData(true);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSavingModel(false);
    }
  };

  const handleEditModelConfig = (m) => {
    setEditingModelId(m.id);
    setCfgName(m.model_name);
    setCfgCode(m.model_code);
    setCfgBackSpec(m.back_silli_spec || '');
    setCfgBackRate(String(m.back_pads_per_silli || 1));
    setCfgSideSpec(m.side_silli_spec || '');
    setCfgSideRate(String(m.side_pads_per_silli || 1));
  };

  const handleDeleteModelConfig = async (id) => {
    if (!window.confirm('Archive/remove this honeycomb model?')) return;
    try {
      const res = await fetch('/api/honeycomb', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete_model', id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Delete failed');
      showToast('Model removed', 'info');
      await fetchData(true);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  if (loading) {
    return <LoadingSpinner message="Loading F37 Honeycomb Plant..." />;
  }

  return (
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-900 border border-amber-300">
                🍯 F37 PLANT
              </span>
              <span className="text-xs text-gray-500 font-medium">Honeycomb Pad Manufacturing & Supply Unit</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-gray-900 mt-1">
              F37 Honeycomb Operations
            </h1>
            <p className="text-sm text-gray-500">
              Silli-based Back & Side Pad production, inter-plant dispatch, and raw material inventory (Roll, Glue, Resin).
            </p>
          </div>
          <button
            type="button"
            onClick={() => fetchData(false)}
            className="btn-secondary text-xs py-2 px-3 self-start sm:self-auto"
          >
            🔄 Refresh
          </button>
        </div>

        {/* First-time SQL Setup Banner */}
        {needsSetup && (
          <div className="card border-2 border-amber-300 bg-amber-50 space-y-3">
            <div className="flex items-start gap-3">
              <span className="text-2xl">🛠️</span>
              <div>
                <h2 className="text-base font-bold text-amber-950">
                  F37 Honeycomb Database Tables Setup Required
                </h2>
                <p className="text-xs text-amber-900 mt-1">
                  Run <code className="font-mono bg-amber-100 px-1.5 py-0.5 rounded">sql/add_f37_honeycomb_system.sql</code> in your Supabase SQL Editor to create the F37 Honeycomb tables and pre-seed Roll, Glue & Resin. Then click Refresh above.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* KPI Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="card bg-indigo-50/70 border border-indigo-200">
            <div className="text-xs font-bold uppercase text-indigo-700">Back Pads Stock</div>
            <div className="text-2xl font-black text-indigo-950 mt-1">{kpis.totalBack.toLocaleString()}</div>
            <div className="text-[11px] text-indigo-600 mt-0.5">Ready for dispatch</div>
          </div>
          <div className="card bg-emerald-50/70 border border-emerald-200">
            <div className="text-xs font-bold uppercase text-emerald-700">Side Pads Stock</div>
            <div className="text-2xl font-black text-emerald-950 mt-1">{kpis.totalSide.toLocaleString()}</div>
            <div className="text-[11px] text-emerald-600 mt-0.5">Ready for dispatch</div>
          </div>
          <div className="card bg-amber-50/70 border border-amber-200">
            <div className="text-xs font-bold uppercase text-amber-700">Today&apos;s Production</div>
            <div className="text-2xl font-black text-amber-950 mt-1">{kpis.todaySilli} silli</div>
            <div className="text-[11px] text-amber-700 mt-0.5">{kpis.todayPads.toLocaleString()} total pads cut</div>
          </div>
          <div className="card bg-white border border-gray-200">
            <div className="text-xs font-bold uppercase text-gray-600">Raw Materials</div>
            <div className="text-2xl font-black text-gray-900 mt-1">{rawMaterials.length} items</div>
            <div className={`text-[11px] mt-0.5 font-semibold ${kpis.lowRawCount > 0 ? 'text-rose-600' : 'text-emerald-600'}`}>
              {kpis.lowRawCount > 0 ? `⚠️ ${kpis.lowRawCount} low stock alert` : 'All tracked'}
            </div>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex flex-wrap gap-2 border-b border-gray-200 pb-3">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all ${
                activeTab === t.id
                  ? 'bg-gray-900 text-white shadow-sm'
                  : 'bg-white text-gray-700 border border-gray-200 hover:bg-gray-100'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* TAB 1: SILLI PRODUCTION */}
        {activeTab === 'production' && (
          <div className="space-y-6">
            <div className="card">
              <h2 className="text-lg font-bold text-gray-900 mb-1">Enter Production by Silli</h2>
              <p className="text-xs text-gray-500 mb-4">
                Har model ke Back Pad aur Side Pad ki alag silli hoti hai — silli quantity daalein aur pads automatically calculate ho jayenge.
              </p>

              {models.length === 0 ? (
                <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-center justify-between">
                  <span>Pehle kam se kam ek Honeycomb Model configure karein (Model Silli Setup tab me).</span>
                  <button
                    type="button"
                    onClick={() => setActiveTab('models')}
                    className="btn-primary text-xs py-1.5 px-3"
                  >
                    + Setup Model
                  </button>
                </div>
              ) : (
                <form onSubmit={handleSaveProduction} className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                      <label className="label">Production Date</label>
                      <input
                        type="date"
                        value={prodDate}
                        onChange={(e) => setProdDate(e.target.value)}
                        className="input-field"
                        required
                      />
                    </div>
                    <div className="md:col-span-2">
                      <label className="label">Cooler Model (Honeycomb Spec)</label>
                      <select
                        value={prodModelId}
                        onChange={(e) => setProdModelId(e.target.value)}
                        className="input-field"
                        required
                      >
                        {models.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.model_name} ({m.model_code}) — Back: {m.back_pads_per_silli}/silli, Side: {m.side_pads_per_silli}/silli
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {/* Back Silli Box */}
                    <div className="p-4 rounded-xl bg-indigo-50/60 border border-indigo-200 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-extrabold uppercase text-indigo-900">Back Pad Silli</span>
                        <span className="text-[11px] font-semibold text-indigo-700">
                          1 silli = {selectedProdModel?.back_pads_per_silli || 1} Back Pads
                          {selectedProdModel?.back_silli_spec ? ` (${selectedProdModel.back_silli_spec})` : ''}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="text-[11px] font-bold text-gray-700">Silli Qty</label>
                          <input
                            type="number"
                            step="0.5"
                            min="0"
                            placeholder="e.g. 5"
                            value={backSilliQty}
                            onChange={(e) => setBackSilliQty(e.target.value)}
                            className="input-field font-mono font-bold"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] font-bold text-gray-700">
                            Pads Output (Auto: {calculatedBackPads})
                          </label>
                          <input
                            type="number"
                            min="0"
                            placeholder={String(calculatedBackPads)}
                            value={backPadsOverride}
                            onChange={(e) => setBackPadsOverride(e.target.value)}
                            className="input-field font-mono"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Side Silli Box */}
                    <div className="p-4 rounded-xl bg-emerald-50/60 border border-emerald-200 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-extrabold uppercase text-emerald-900">Side Pad Silli</span>
                        <span className="text-[11px] font-semibold text-emerald-700">
                          1 silli = {selectedProdModel?.side_pads_per_silli || 1} Side Pads
                          {selectedProdModel?.side_silli_spec ? ` (${selectedProdModel.side_silli_spec})` : ''}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="text-[11px] font-bold text-gray-700">Silli Qty</label>
                          <input
                            type="number"
                            step="0.5"
                            min="0"
                            placeholder="e.g. 8"
                            value={sideSilliQty}
                            onChange={(e) => setSideSilliQty(e.target.value)}
                            className="input-field font-mono font-bold"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] font-bold text-gray-700">
                            Pads Output (Auto: {calculatedSidePads})
                          </label>
                          <input
                            type="number"
                            min="0"
                            placeholder={String(calculatedSidePads)}
                            value={sidePadsOverride}
                            onChange={(e) => setSidePadsOverride(e.target.value)}
                            className="input-field font-mono"
                          />
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-3 items-end">
                    <div className="flex-1 w-full">
                      <label className="label">Notes (Shift / Operator / Batch)</label>
                      <input
                        type="text"
                        placeholder="Optional notes..."
                        value={prodNotes}
                        onChange={(e) => setProdNotes(e.target.value)}
                        className="input-field"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={savingProd}
                      className="btn-primary py-2.5 px-6 w-full sm:w-auto"
                    >
                      {savingProd ? 'Saving...' : '✓ Save Silli Production'}
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* Production Log Table */}
            <div className="card">
              <h3 className="text-base font-bold text-gray-900 mb-3">Recent Silli Production Log</h3>
              <div className="overflow-x-auto">
                <table className="min-w-full text-xs">
                  <thead>
                    <tr className="border-b border-gray-200 text-left text-gray-500 uppercase">
                      <th className="py-2 pr-3">Date</th>
                      <th className="py-2 pr-3">Model</th>
                      <th className="py-2 pr-3">Pad Type</th>
                      <th className="py-2 pr-3 text-right">Silli</th>
                      <th className="py-2 pr-3 text-right">Rate</th>
                      <th className="py-2 pr-3 text-right">Pads Produced</th>
                      <th className="py-2 pr-3">Notes</th>
                      <th className="py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {productionLogs.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-6 text-center text-gray-400">
                          No production entries yet.
                        </td>
                      </tr>
                    ) : (
                      productionLogs.map((log) => (
                        <tr key={log.id}>
                          <td className="py-2.5 pr-3 font-mono">{log.production_date}</td>
                          <td className="py-2.5 pr-3 font-bold text-gray-900">
                            {log.f37_honeycomb_models?.model_name || '—'}
                          </td>
                          <td className="py-2.5 pr-3">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                log.pad_type === 'BACK'
                                  ? 'bg-indigo-100 text-indigo-800'
                                  : 'bg-emerald-100 text-emerald-800'
                              }`}
                            >
                              {log.pad_type} PAD
                            </span>
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono font-bold">{log.silli_qty}</td>
                          <td className="py-2.5 pr-3 text-right font-mono text-gray-500">×{log.pads_per_silli}</td>
                          <td className="py-2.5 pr-3 text-right font-mono font-extrabold text-gray-900">
                            +{log.pads_produced}
                          </td>
                          <td className="py-2.5 pr-3 text-gray-500">{log.notes || '—'}</td>
                          <td className="py-2.5 text-right">
                            <button
                              type="button"
                              onClick={() => handleDeleteProduction(log.id)}
                              className="text-rose-600 hover:text-rose-800 font-semibold"
                            >
                              Delete
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: DISPATCH (BACK / SIDE QTY) */}
        {activeTab === 'dispatch' && (
          <div className="space-y-6">
            <div className="card">
              <h2 className="text-lg font-bold text-gray-900 mb-1">Dispatch Honeycomb Pads to Plants</h2>
              <p className="text-xs text-gray-500 mb-4">
                E41 G2, D4, C116 ya kisi bhi plant ko Back Pad aur Side Pad quantity ke hisab se dispatch karein.
              </p>

              <form onSubmit={handleSubmitDispatch} className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                  <div>
                    <label className="label">Dispatch Date</label>
                    <input
                      type="date"
                      value={dispDate}
                      onChange={(e) => setDispDate(e.target.value)}
                      className="input-field"
                      required
                    />
                  </div>
                  <div>
                    <label className="label">Destination Plant</label>
                    <select
                      value={destPlant}
                      onChange={(e) => setDestPlant(e.target.value)}
                      className="input-field"
                    >
                      {COOLER_PLANTS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.id})
                        </option>
                      ))}
                      <option value="OTHER">Other / External Party</option>
                    </select>
                  </div>
                  {destPlant === 'OTHER' && (
                    <div>
                      <label className="label">Custom Destination</label>
                      <input
                        type="text"
                        placeholder="Enter plant or party name"
                        value={customDest}
                        onChange={(e) => setCustomDest(e.target.value)}
                        className="input-field"
                        required
                      />
                    </div>
                  )}
                  <div>
                    <label className="label">Vehicle Number</label>
                    <input
                      type="text"
                      placeholder="e.g. MP09AB1234"
                      value={vehicleNo}
                      onChange={(e) => setVehicleNo(e.target.value.toUpperCase())}
                      className="input-field uppercase font-mono"
                    />
                  </div>
                  <div>
                    <label className="label">Challan / Slip No</label>
                    <input
                      type="text"
                      placeholder="Optional"
                      value={challanNo}
                      onChange={(e) => setChallanNo(e.target.value)}
                      className="input-field font-mono"
                    />
                  </div>
                </div>

                {/* Add Model Row to Cart */}
                <div className="p-4 rounded-xl bg-gray-50 border border-gray-200 space-y-3">
                  <div className="text-xs font-bold uppercase text-gray-700">Add Model Pads to Dispatch</div>
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                    <div className="md:col-span-5">
                      <label className="text-[11px] font-bold text-gray-600">Model</label>
                      <select
                        value={dispModelId}
                        onChange={(e) => setDispModelId(e.target.value)}
                        className="input-field"
                      >
                        {models.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.model_name} (Back: {m.back_stock} | Side: {m.side_stock})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="md:col-span-2">
                      <label className="text-[11px] font-bold text-indigo-700">
                        Back Pad Qty {selectedDispModel ? `(Avl: ${selectedDispModel.back_stock})` : ''}
                      </label>
                      <input
                        type="number"
                        min="0"
                        placeholder="0"
                        value={dispBackQty}
                        onChange={(e) => setDispBackQty(e.target.value)}
                        className="input-field font-mono font-bold"
                      />
                    </div>
                    <div className="md:col-span-2">
                      <label className="text-[11px] font-bold text-emerald-700">
                        Side Pad Qty {selectedDispModel ? `(Avl: ${selectedDispModel.side_stock})` : ''}
                      </label>
                      <input
                        type="number"
                        min="0"
                        placeholder="0"
                        value={dispSideQty}
                        onChange={(e) => setDispSideQty(e.target.value)}
                        className="input-field font-mono font-bold"
                      />
                    </div>
                    <div className="md:col-span-3">
                      <button
                        type="button"
                        onClick={handleAddToDispatchCart}
                        className="btn-secondary w-full py-2 text-xs font-bold"
                      >
                        + Add to Dispatch
                      </button>
                    </div>
                  </div>

                  {dispCart.length > 0 && (
                    <div className="mt-3 bg-white border border-gray-200 rounded-lg divide-y divide-gray-100">
                      {dispCart.map((item) => (
                        <div key={item.model_id} className="px-3 py-2 flex items-center justify-between text-xs">
                          <div>
                            <span className="font-bold text-gray-900">{item.model_name}</span>{' '}
                            <span className="font-mono text-gray-500">({item.model_code})</span>
                          </div>
                          <div className="flex items-center gap-3">
                            <span className="font-mono font-bold text-indigo-700">Back: {item.back_qty}</span>
                            <span className="font-mono font-bold text-emerald-700">Side: {item.side_qty}</span>
                            <button
                              type="button"
                              onClick={() => setDispCart((p) => p.filter((c) => c.model_id !== item.model_id))}
                              className="text-rose-600 hover:text-rose-800 font-bold"
                            >
                              ✕
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-col sm:flex-row gap-3 items-end">
                  <div className="flex-1 w-full">
                    <label className="label">Remarks</label>
                    <input
                      type="text"
                      placeholder="Optional dispatch notes..."
                      value={dispRemarks}
                      onChange={(e) => setDispRemarks(e.target.value)}
                      className="input-field"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={savingDisp || dispCart.length === 0}
                    className="btn-primary py-2.5 px-6 w-full sm:w-auto disabled:opacity-50"
                  >
                    {savingDisp ? 'Dispatching...' : '🚚 Confirm Honeycomb Dispatch'}
                  </button>
                </div>
              </form>
            </div>

            {/* Dispatch History */}
            <div className="card">
              <h3 className="text-base font-bold text-gray-900 mb-3">Recent Honeycomb Dispatches</h3>
              <div className="overflow-x-auto">
                <table className="min-w-full text-xs">
                  <thead>
                    <tr className="border-b border-gray-200 text-left text-gray-500 uppercase">
                      <th className="py-2 pr-3">Date</th>
                      <th className="py-2 pr-3">Destination</th>
                      <th className="py-2 pr-3">Vehicle / Challan</th>
                      <th className="py-2 pr-3">Items (Back + Side Qty)</th>
                      <th className="py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {dispatches.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-6 text-center text-gray-400">
                          No dispatches recorded yet.
                        </td>
                      </tr>
                    ) : (
                      dispatches.map((d) => (
                        <tr key={d.id}>
                          <td className="py-2.5 pr-3 font-mono">{d.dispatch_date}</td>
                          <td className="py-2.5 pr-3">
                            <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-900">
                              🏭 {d.destination_plant}
                            </span>
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-gray-600">
                            {d.vehicle_number || '—'} {d.challan_number ? `• #${d.challan_number}` : ''}
                          </td>
                          <td className="py-2.5 pr-3 space-y-1">
                            {(d.f37_dispatch_items || []).map((it) => (
                              <div key={it.id} className="font-medium text-gray-800">
                                <span className="font-bold">{it.f37_honeycomb_models?.model_name || 'Model'}</span>:{' '}
                                <span className="text-indigo-700 font-mono">Back {it.back_qty}</span>,{' '}
                                <span className="text-emerald-700 font-mono">Side {it.side_qty}</span>
                              </div>
                            ))}
                          </td>
                          <td className="py-2.5 text-right">
                            <button
                              type="button"
                              onClick={() => handleDeleteDispatch(d.id)}
                              className="text-rose-600 hover:text-rose-800 font-semibold"
                            >
                              Delete
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: PAD STOCK */}
        {activeTab === 'stock' && (
          <div className="card">
            <h2 className="text-lg font-bold text-gray-900 mb-3">F37 Honeycomb Pad Stock (Model-wise)</h2>
            <div className="overflow-x-auto">
              <table className="min-w-full text-xs">
                <thead>
                  <tr className="border-b border-gray-200 text-left text-gray-500 uppercase">
                    <th className="py-2 pr-3">Model</th>
                    <th className="py-2 pr-3">Back Silli Spec</th>
                    <th className="py-2 pr-3 text-right">Back Stock (Pads)</th>
                    <th className="py-2 pr-3">Side Silli Spec</th>
                    <th className="py-2 pr-3 text-right">Side Stock (Pads)</th>
                    <th className="py-2 text-right">Total Pads</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {models.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-gray-400">
                        No honeycomb models configured yet.
                      </td>
                    </tr>
                  ) : (
                    models.map((m) => (
                      <tr key={m.id}>
                        <td className="py-2.5 pr-3">
                          <div className="font-bold text-gray-900">{m.model_name}</div>
                          <div className="text-[11px] font-mono text-gray-500">{m.model_code}</div>
                        </td>
                        <td className="py-2.5 pr-3 text-gray-600">
                          {m.back_silli_spec || '—'} ({m.back_pads_per_silli} pads/silli)
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono font-extrabold text-indigo-700">
                          {Number(m.back_stock || 0).toLocaleString()}
                        </td>
                        <td className="py-2.5 pr-3 text-gray-600">
                          {m.side_silli_spec || '—'} ({m.side_pads_per_silli} pads/silli)
                        </td>
                        <td className="py-2.5 pr-3 text-right font-mono font-extrabold text-emerald-700">
                          {Number(m.side_stock || 0).toLocaleString()}
                        </td>
                        <td className="py-2.5 text-right font-mono font-black text-gray-900">
                          {(Number(m.back_stock || 0) + Number(m.side_stock || 0)).toLocaleString()}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 4: RAW MATERIALS */}
        {activeTab === 'raw' && (
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-gray-900">Raw Materials (Roll, Glue, Resin & More)</h2>
                <p className="text-xs text-gray-500">Track incoming stock and production usage, or add new raw materials.</p>
              </div>
              <button
                type="button"
                onClick={() => setShowNewMatForm((v) => !v)}
                className="btn-primary text-xs py-2 px-4"
              >
                {showNewMatForm ? 'Close' : '+ Add New Raw Material'}
              </button>
            </div>

            {showNewMatForm && (
              <form onSubmit={handleCreateRawMaterial} className="card bg-gray-50 border border-gray-200 space-y-3">
                <h3 className="text-sm font-bold text-gray-900">Add New Raw Material</h3>
                <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
                  <div className="sm:col-span-2">
                    <label className="text-[11px] font-bold text-gray-700">Material Name *</label>
                    <input
                      type="text"
                      placeholder="e.g. Kraft Paper Roll 120 GSM"
                      value={newMatName}
                      onChange={(e) => setNewMatName(e.target.value)}
                      className="input-field"
                      required
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-bold text-gray-700">Category</label>
                    <select
                      value={newMatCategory}
                      onChange={(e) => setNewMatCategory(e.target.value)}
                      className="input-field"
                    >
                      <option value="Roll">Roll</option>
                      <option value="Glue">Glue</option>
                      <option value="Resin">Resin</option>
                      <option value="Chemical">Chemical</option>
                      <option value="Packaging">Packaging</option>
                      <option value="Other">Other</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] font-bold text-gray-700">Unit</label>
                    <select
                      value={newMatUnit}
                      onChange={(e) => setNewMatUnit(e.target.value)}
                      className="input-field"
                    >
                      <option value="kg">kg</option>
                      <option value="roll">roll</option>
                      <option value="drum">drum</option>
                      <option value="litre">litre</option>
                      <option value="pcs">pcs</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] font-bold text-gray-700">Opening Stock</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={newMatOpening}
                      onChange={(e) => setNewMatOpening(e.target.value)}
                      className="input-field font-mono"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <div className="w-40">
                    <label className="text-[11px] font-bold text-gray-700">Min Alert Level</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={newMatMin}
                      onChange={(e) => setNewMatMin(e.target.value)}
                      className="input-field font-mono"
                    />
                  </div>
                  <button type="submit" disabled={savingNewMat} className="btn-primary text-xs py-2 px-5">
                    {savingNewMat ? 'Adding...' : '✓ Save Raw Material'}
                  </button>
                </div>
              </form>
            )}

            {/* Raw Material Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {rawMaterials.map((mat) => {
                const isLow = Number(mat.min_stock || 0) > 0 && Number(mat.current_stock || 0) <= Number(mat.min_stock || 0);
                return (
                  <div key={mat.id} className={`card border ${isLow ? 'border-rose-300 bg-rose-50/40' : 'border-gray-200'}`}>
                    <div className="flex items-start justify-between">
                      <div>
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-gray-100 text-gray-700">
                          {mat.category}
                        </span>
                        <h3 className="text-base font-extrabold text-gray-900 mt-1">{mat.name}</h3>
                      </div>
                      {isLow && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-800">
                          LOW
                        </span>
                      )}
                    </div>
                    <div className="mt-3 flex items-baseline gap-1.5">
                      <span className="text-2xl font-black font-mono text-gray-900">
                        {Number(mat.current_stock || 0).toLocaleString()}
                      </span>
                      <span className="text-xs font-bold text-gray-500 uppercase">{mat.unit}</span>
                    </div>
                    <div className="mt-3 flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setRmTxnMatId(mat.id);
                          setRmTxnType('IN');
                        }}
                        className="btn-secondary flex-1 text-xs py-1.5 font-bold text-emerald-700"
                      >
                        + Stock IN
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRmTxnMatId(mat.id);
                          setRmTxnType('OUT');
                        }}
                        className="btn-secondary flex-1 text-xs py-1.5 font-bold text-amber-700"
                      >
                        - Used (OUT)
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Raw Material IN/OUT Form */}
            <form onSubmit={handleSaveRawMaterialTxn} className="card space-y-3">
              <h3 className="text-base font-bold text-gray-900">Record Raw Material IN / OUT</h3>
              <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
                <div>
                  <label className="label">Date</label>
                  <input
                    type="date"
                    value={rmTxnDate}
                    onChange={(e) => setRmTxnDate(e.target.value)}
                    className="input-field"
                    required
                  />
                </div>
                <div>
                  <label className="label">Material</label>
                  <select
                    value={rmTxnMatId}
                    onChange={(e) => setRmTxnMatId(e.target.value)}
                    className="input-field"
                    required
                  >
                    {rawMaterials.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.current_stock} {m.unit})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label">Type</label>
                  <select
                    value={rmTxnType}
                    onChange={(e) => setRmTxnType(e.target.value)}
                    className="input-field font-bold"
                  >
                    <option value="IN">IN (Received / Purchase)</option>
                    <option value="OUT">OUT (Used in Production)</option>
                  </select>
                </div>
                <div>
                  <label className="label">Quantity</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    placeholder="e.g. 50"
                    value={rmTxnQty}
                    onChange={(e) => setRmTxnQty(e.target.value)}
                    className="input-field font-mono font-bold"
                    required
                  />
                </div>
                <div>
                  <label className="label">Supplier / Note</label>
                  <input
                    type="text"
                    placeholder="Party or shift note"
                    value={rmTxnNote}
                    onChange={(e) => setRmTxnNote(e.target.value)}
                    className="input-field"
                  />
                </div>
              </div>
              <div className="flex justify-end">
                <button type="submit" disabled={savingRmTxn} className="btn-primary text-xs py-2 px-5">
                  {savingRmTxn ? 'Saving...' : `✓ Save ${rmTxnType} Entry`}
                </button>
              </div>
            </form>

            {/* Raw Material Logs */}
            <div className="card">
              <h3 className="text-base font-bold text-gray-900 mb-3">Raw Material Ledger</h3>
              <div className="overflow-x-auto">
                <table className="min-w-full text-xs">
                  <thead>
                    <tr className="border-b border-gray-200 text-left text-gray-500 uppercase">
                      <th className="py-2 pr-3">Date</th>
                      <th className="py-2 pr-3">Material</th>
                      <th className="py-2 pr-3">Type</th>
                      <th className="py-2 pr-3 text-right">Quantity</th>
                      <th className="py-2 pr-3">Party / Note</th>
                      <th className="py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {rawMaterialLogs.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-gray-400">
                          No raw material transactions yet.
                        </td>
                      </tr>
                    ) : (
                      rawMaterialLogs.map((l) => (
                        <tr key={l.id}>
                          <td className="py-2.5 pr-3 font-mono">{l.log_date}</td>
                          <td className="py-2.5 pr-3 font-bold text-gray-900">
                            {l.f37_raw_materials?.name || '—'}
                          </td>
                          <td className="py-2.5 pr-3">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                l.txn_type === 'IN'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {l.txn_type}
                            </span>
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono font-bold">
                            {l.txn_type === 'IN' ? '+' : '-'}{l.quantity} {l.f37_raw_materials?.unit || ''}
                          </td>
                          <td className="py-2.5 pr-3 text-gray-500">{l.party_or_reason || '—'}</td>
                          <td className="py-2.5 text-right">
                            <button
                              type="button"
                              onClick={() => handleDeleteRawLog(l.id)}
                              className="text-rose-600 hover:text-rose-800 font-semibold"
                            >
                              Delete
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 5: MODEL SILLI SETUP */}
        {activeTab === 'models' && (
          <div className="space-y-6">
            <form onSubmit={handleSaveModelConfig} className="card space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-lg font-bold text-gray-900">
                    {editingModelId ? 'Edit Model Silli Configuration' : 'Add Honeycomb Model & Silli Yield'}
                  </h2>
                  <p className="text-xs text-gray-500">
                    Set karein ki 1 Back Silli se kitne Back Pads aur 1 Side Silli se kitne Side Pads bante hain.
                  </p>
                </div>
                {editingModelId && (
                  <button type="button" onClick={resetModelForm} className="btn-secondary text-xs py-1.5 px-3">
                    Cancel Edit
                  </button>
                )}
              </div>

              {!editingModelId && coolerModels.length > 0 && (
                <div>
                  <label className="text-[11px] font-bold text-gray-600">Quick-Fill from Existing Cooler Model (Optional)</label>
                  <select
                    value=""
                    onChange={(e) => {
                      const found = coolerModels.find((cm) => cm.id === e.target.value);
                      if (found) {
                        setCfgName(found.name);
                        setCfgCode(found.code);
                      }
                    }}
                    className="input-field mt-1 text-xs"
                  >
                    <option value="">-- Select an existing cooler model to copy name & code --</option>
                    {coolerModels.map((cm) => (
                      <option key={cm.id} value={cm.id}>
                        {cm.name} ({cm.code})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="label">Model Name *</label>
                  <input
                    type="text"
                    placeholder="e.g. Icecool 55"
                    value={cfgName}
                    onChange={(e) => setCfgName(e.target.value)}
                    className="input-field"
                    required
                  />
                </div>
                <div>
                  <label className="label">Model Code *</label>
                  <input
                    type="text"
                    placeholder="e.g. ICECOOL-55"
                    value={cfgCode}
                    onChange={(e) => setCfgCode(e.target.value.toUpperCase())}
                    disabled={Boolean(editingModelId)}
                    className="input-field font-mono uppercase disabled:bg-gray-100"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-3 rounded-xl bg-indigo-50/50 border border-indigo-200 grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[11px] font-bold text-indigo-900">Back Silli Size / Spec</label>
                    <input
                      type="text"
                      placeholder="e.g. 24x18x2"
                      value={cfgBackSpec}
                      onChange={(e) => setCfgBackSpec(e.target.value)}
                      className="input-field text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-bold text-indigo-900">Back Pads / Silli *</label>
                    <input
                      type="number"
                      step="0.5"
                      min="0.5"
                      value={cfgBackRate}
                      onChange={(e) => setCfgBackRate(e.target.value)}
                      className="input-field text-xs font-mono font-bold"
                      required
                    />
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-emerald-50/50 border border-emerald-200 grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[11px] font-bold text-emerald-900">Side Silli Size / Spec</label>
                    <input
                      type="text"
                      placeholder="e.g. 20x12x2"
                      value={cfgSideSpec}
                      onChange={(e) => setCfgSideSpec(e.target.value)}
                      className="input-field text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-bold text-emerald-900">Side Pads / Silli *</label>
                    <input
                      type="number"
                      step="0.5"
                      min="0.5"
                      value={cfgSideRate}
                      onChange={(e) => setCfgSideRate(e.target.value)}
                      className="input-field text-xs font-mono font-bold"
                      required
                    />
                  </div>
                </div>
              </div>

              <div className="flex justify-end">
                <button type="submit" disabled={savingModel} className="btn-primary text-xs py-2.5 px-6">
                  {savingModel ? 'Saving...' : editingModelId ? '✓ Update Model' : '+ Add Honeycomb Model'}
                </button>
              </div>
            </form>

            {/* Configured Models List */}
            <div className="card">
              <h3 className="text-base font-bold text-gray-900 mb-3">Configured Honeycomb Models</h3>
              <div className="overflow-x-auto">
                <table className="min-w-full text-xs">
                  <thead>
                    <tr className="border-b border-gray-200 text-left text-gray-500 uppercase">
                      <th className="py-2 pr-3">Model</th>
                      <th className="py-2 pr-3">Back Silli Yield</th>
                      <th className="py-2 pr-3">Side Silli Yield</th>
                      <th className="py-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {models.map((m) => (
                      <tr key={m.id}>
                        <td className="py-2.5 pr-3">
                          <div className="font-bold text-gray-900">{m.model_name}</div>
                          <div className="font-mono text-[11px] text-gray-500">{m.model_code}</div>
                        </td>
                        <td className="py-2.5 pr-3">
                          <span className="font-mono font-bold text-indigo-700">{m.back_pads_per_silli} pads/silli</span>
                          {m.back_silli_spec && <span className="text-gray-500 ml-1">({m.back_silli_spec})</span>}
                        </td>
                        <td className="py-2.5 pr-3">
                          <span className="font-mono font-bold text-emerald-700">{m.side_pads_per_silli} pads/silli</span>
                          {m.side_silli_spec && <span className="text-gray-500 ml-1">({m.side_silli_spec})</span>}
                        </td>
                        <td className="py-2.5 text-right space-x-3">
                          <button
                            type="button"
                            onClick={() => handleEditModelConfig(m)}
                            className="text-indigo-700 hover:text-indigo-900 font-bold"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteModelConfig(m.id)}
                            className="text-rose-600 hover:text-rose-800 font-bold"
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>
  );
}
