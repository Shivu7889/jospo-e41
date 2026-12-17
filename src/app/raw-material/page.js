'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useAuth } from '@/contexts/AuthContext';
import { usePlant } from '@/contexts/PlantContext';
import AppShell from '@/components/AppShell';
import StatsCard from '@/components/StatsCard';
import LoadingSpinner from '@/components/LoadingSpinner';
import { useToast } from '@/components/Toast';
import { getTodayIST } from '@/lib/date';
import { uploadMaterialBillFile } from '@/lib/billUploadClient';
import {
  PLANTS,
  ALL_PLANTS_ID,
  DEFAULT_PLANT_ID,
  normalizePlant,
  resolveBaseModelFamily,
} from '@/lib/plants';

const BomEditorModal = dynamic(() => import('@/components/BomEditorModal'), { ssr: false });

const UNIT_OPTIONS = ['pcs', 'kg', 'rolls', 'sheets', 'liters', 'bags', 'boxes', 'sets', 'meters'];
const CATEGORY_OPTIONS = [
  'General',
  'Motor',
  'Pump',
  'Plastic Body',
  'Honeycomb Pad',
  'Carton / Box',
  'Fan Blade',
  'Switch / Electrical',
  'Hardware / Screws',
  'Paper Roll',
  'Glue / Resin',
];

function getMaterialImage(material) {
  const text = `${material?.name || ''} ${material?.category || ''} ${material?.unit || ''}`.toLowerCase();
  if (/(tank|sr\s*99|reservoir|water)/.test(text)) {
    return '/images/raw-materials/water-tank.jpg';
  }
  if (/(glue|gum|adhesive|resin|chemical|liquid|drum|liter)/.test(text)) {
    return '/images/raw-materials/glue-drums.jpg';
  }
  return '/images/raw-materials/honeycomb-sheets.jpg';
}

export default function RawMaterialPage() {
  const { employee } = useAuth();
  const { activePlant, isOwner } = usePlant();
  const { showToast } = useToast();

  const resolvedPlant = useMemo(() => {
    if (isOwner) {
      return activePlant || ALL_PLANTS_ID;
    }
    return normalizePlant(employee?.plant || activePlant || DEFAULT_PLANT_ID);
  }, [isOwner, employee?.plant, activePlant]);

  const isF37 = normalizePlant(resolvedPlant) === 'F37';
  const isConsolidated = resolvedPlant === ALL_PLANTS_ID;
  const writableDefaultPlant = isConsolidated ? DEFAULT_PLANT_ID : resolvedPlant;

  const [activeTab, setActiveTab] = useState('stock'); // 'stock' | 'bills' | 'bom'
  const [materials, setMaterials] = useState([]);
  const [logs, setLogs] = useState([]);
  const [inwardBills, setInwardBills] = useState([]);
  const [summary, setSummary] = useState({
    total_materials: 0,
    low_stock_count: 0,
    today_in: 0,
    today_used: 0,
    today_bills_count: 0,
  });
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [billSearchQuery, setBillSearchQuery] = useState('');
  const [logFilter, setLogFilter] = useState('all'); // 'all' | 'in' | 'used' | 'bom'

  // Left-panel batch entry form: 'add_stock' (Material Inward w/ Bill) | 'use_stock'
  const [entryMode, setEntryMode] = useState(isF37 ? 'use_stock' : 'add_stock');
  const [entryPlant, setEntryPlant] = useState(writableDefaultPlant);
  const [rows, setRows] = useState([{ material_id: '', quantity: '' }]);
  const [entryNotes, setEntryNotes] = useState('');
  const [submittingEntry, setSubmittingEntry] = useState(false);

  // Bill / Material Coming In Details
  const [sourceType, setSourceType] = useState('vendor'); // 'vendor' | 'plant_transfer'
  const [sourcePlant, setSourcePlant] = useState('F37');
  const [vendorName, setVendorName] = useState('');
  const [billNumber, setBillNumber] = useState('');
  const [billDate, setBillDate] = useState(getTodayIST());
  const [vehicleNumber, setVehicleNumber] = useState('');
  const [billAmount, setBillAmount] = useState('');
  const [shortNote, setShortNote] = useState('');

  // Bill File Upload State
  const [billFile, setBillFile] = useState(null);
  const [billPreviewUrl, setBillPreviewUrl] = useState('');
  const [uploadedBillPath, setUploadedBillPath] = useState('');
  const [uploadedBillUrl, setUploadedBillUrl] = useState('');
  const [uploadingBill, setUploadingBill] = useState(false);

  // Bill Image Lightbox Modal
  const [previewBillModal, setPreviewBillModal] = useState(null);

  // Create Raw Material modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState('General');
  const [newUnit, setNewUnit] = useState('pcs');
  const [newPlant, setNewPlant] = useState(writableDefaultPlant);
  const [newOpeningStock, setNewOpeningStock] = useState('');
  const [newMinStock, setNewMinStock] = useState('10');
  const [newNotes, setNewNotes] = useState('');
  const [creating, setCreating] = useState(false);

  // Edit Raw Material modal
  const [editingMaterial, setEditingMaterial] = useState(null);
  const [editName, setEditName] = useState('');
  const [editCategory, setEditCategory] = useState('General');
  const [editQuantity, setEditQuantity] = useState('');
  const [editUnit, setEditUnit] = useState('pcs');
  const [editMinStock, setEditMinStock] = useState('0');
  const [editNotes, setEditNotes] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Delete confirmation
  const [deletingTarget, setDeletingTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  // BOM Management Tab State
  const [bomModels, setBomModels] = useState([]);
  const [loadingBom, setLoadingBom] = useState(false);
  const [editingBomModel, setEditingBomModel] = useState(null);
  const [editingBomSyncIds, setEditingBomSyncIds] = useState(null);
  const [bomSearchQuery, setBomSearchQuery] = useState('');
  const [bomViewMode, setBomViewMode] = useState('grouped'); // 'grouped' | 'individual'
  const [syncingBomVariants, setSyncingBomVariants] = useState(false);

  const reqIdRef = useRef(0);

  useEffect(() => {
    setEntryPlant(writableDefaultPlant);
    setNewPlant(writableDefaultPlant);
    setEntryMode(isF37 ? 'use_stock' : 'add_stock');
    setSourcePlant(writableDefaultPlant === 'F37' ? 'E41 G2' : 'F37');
    if (isF37) {
      setActiveTab((prev) => (prev === 'bom' ? 'stock' : prev));
      setLogFilter((prev) => (prev === 'bom' ? 'all' : prev));
    }
  }, [writableDefaultPlant, isF37]);

  // Clean up object URLs on unmount/change
  useEffect(() => {
    return () => {
      if (billPreviewUrl && billPreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(billPreviewUrl);
      }
    };
  }, [billPreviewUrl]);

  const fetchRawMaterials = useCallback(async (forceRefresh = false) => {
    const reqId = ++reqIdRef.current;
    const targetPl = resolvedPlant || ALL_PLANTS_ID;
    const cacheKey = `jospo_raw_materials_cache_${targetPl}`;

    let hasCached = false;
    if (!forceRefresh && typeof window !== 'undefined') {
      try {
        const raw = sessionStorage.getItem(cacheKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && Array.isArray(parsed.materials)) {
            setMaterials(parsed.materials);
            setLogs(parsed.logs || []);
            setInwardBills(parsed.inward_bills || []);
            if (parsed.summary) setSummary(parsed.summary);
            setLoading(false);
            hasCached = true;
          }
        }
      } catch (e) {}
    }

    if (!hasCached || forceRefresh) {
      if (!hasCached) setMaterials([]);
      setLoading(true);
    }

    try {
      const res = await fetch(
        `/api/raw-materials?plant=${encodeURIComponent(targetPl)}${forceRefresh ? '&refresh=true' : ''}`
      );
      const data = await res.json();
      if (reqId !== reqIdRef.current) return;
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to load materials');
      }

      const nextMaterials = data.materials || [];
      const nextLogs = data.logs || [];
      const nextBills = data.inward_bills || [];
      const nextSummary = data.summary || {
        total_materials: 0,
        low_stock_count: 0,
        today_in: 0,
        today_used: 0,
        today_bills_count: 0,
      };
      setMaterials(nextMaterials);
      setLogs(nextLogs);
      setInwardBills(nextBills);
      setSummary(nextSummary);

      if (typeof window !== 'undefined') {
        try {
          sessionStorage.setItem(
            cacheKey,
            JSON.stringify({
              materials: nextMaterials,
              logs: nextLogs,
              inward_bills: nextBills,
              summary: nextSummary,
            })
          );
        } catch (e) {}
      }
    } catch (err) {
      if (reqId !== reqIdRef.current) return;
      showToast(err.message || 'Error loading raw materials', 'error');
    } finally {
      if (reqId === reqIdRef.current) setLoading(false);
    }
  }, [resolvedPlant, showToast]);

  const fetchBomData = useCallback(async () => {
    if (isF37) {
      setBomModels([]);
      return;
    }
    setLoadingBom(true);
    try {
      const res = await fetch(`/api/bom?plant=${encodeURIComponent(resolvedPlant || ALL_PLANTS_ID)}`);
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to load model BOMs');
      }
      setBomModels(data.models || []);
    } catch (err) {
      showToast(err.message || 'Failed to load BOM setup', 'error');
    } finally {
      setLoadingBom(false);
    }
  }, [resolvedPlant, isF37, showToast]);

  useEffect(() => {
    fetchRawMaterials(false);
  }, [fetchRawMaterials]);

  useEffect(() => {
    if (!isF37 && activeTab === 'bom') {
      fetchBomData();
    }
  }, [activeTab, isF37, fetchBomData]);

  // Materials matching the selected entryPlant (for Owner when in Consolidated view)
  const formSelectableMaterials = useMemo(() => {
    if (!isConsolidated) return materials;
    return materials.filter((m) => normalizePlant(m.plant) === normalizePlant(entryPlant));
  }, [materials, isConsolidated, entryPlant]);

  const filteredMaterials = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    if (!q) return materials;
    return materials.filter(
      (m) =>
        m.name?.toLowerCase().includes(q) ||
        m.category?.toLowerCase().includes(q) ||
        m.unit?.toLowerCase().includes(q) ||
        m.plant?.toLowerCase().includes(q) ||
        m.notes?.toLowerCase().includes(q)
    );
  }, [materials, searchQuery]);

  const filteredLogs = useMemo(() => {
    if (logFilter === 'all') return logs;
    return logs.filter((l) => l.type === logFilter);
  }, [logs, logFilter]);

  const filteredBills = useMemo(() => {
    const q = billSearchQuery.toLowerCase().trim();
    if (!q) return inwardBills;
    return inwardBills.filter(
      (b) =>
        b.vendor_name?.toLowerCase().includes(q) ||
        b.bill_number?.toLowerCase().includes(q) ||
        b.vehicle_number?.toLowerCase().includes(q) ||
        b.source_plant?.toLowerCase().includes(q) ||
        (b.items || []).some((it) => it.material_name?.toLowerCase().includes(q))
    );
  }, [inwardBills, billSearchQuery]);

  const filteredBomModels = useMemo(() => {
    const q = bomSearchQuery.toLowerCase().trim();
    if (!q) return bomModels;
    return bomModels.filter(
      (m) =>
        m.name?.toLowerCase().includes(q) ||
        m.code?.toLowerCase().includes(q) ||
        m.base_name?.toLowerCase().includes(q) ||
        m.manufacturing_plant?.toLowerCase().includes(q)
    );
  }, [bomModels, bomSearchQuery]);

  const bomFamilyGroups = useMemo(() => {
    const groupMap = new Map();
    for (const m of filteredBomModels) {
      const fam = m.base_key ? { baseKey: m.base_key, displayName: m.base_name, brandPrefix: m.brand_prefix } : resolveBaseModelFamily(m);
      const plant = m.manufacturing_plant || DEFAULT_PLANT_ID;
      const gKey = `${fam.baseKey}::${plant}`;
      if (!groupMap.has(gKey)) {
        groupMap.set(gKey, {
          key: gKey,
          baseKey: fam.baseKey,
          displayName: fam.displayName || m.name,
          plant,
          variants: [],
        });
      }
      groupMap.get(gKey).variants.push({
        ...m,
        brandPrefix: fam.brandPrefix,
      });
    }
    return Array.from(groupMap.values()).map((grp) => {
      const configured = grp.variants.filter((v) => (v.bom_items?.length || 0) > 0);
      const unconfigured = grp.variants.filter((v) => (v.bom_items?.length || 0) === 0);
      const primaryVariant = configured[0] || grp.variants[0];
      const sigs = new Set(
        configured.map((v) =>
          [...v.bom_items]
            .map((b) => `${b.material_id}:${Number(b.qty_per_unit)}`)
            .sort()
            .join('|')
        )
      );
      return {
        ...grp,
        primaryVariant,
        configuredCount: configured.length,
        missingCount: unconfigured.length,
        hasDivergence: sigs.size > 1,
        sharedBom: primaryVariant?.bom_items || [],
      };
    });
  }, [filteredBomModels]);

  const totalMissingBrandVariants = useMemo(
    () =>
      bomFamilyGroups.reduce(
        (sum, g) => sum + (g.configuredCount > 0 && g.missingCount > 0 ? g.missingCount : 0),
        0
      ),
    [bomFamilyGroups]
  );

  const handleAutoSyncMissingBrands = async () => {
    setSyncingBomVariants(true);
    try {
      const res = await fetch('/api/bom', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'sync_missing_variants',
          plant: resolvedPlant || ALL_PLANTS_ID,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to sync brand variants');
      }
      showToast(json.message || 'Synced brand variants', 'success');
      await fetchBomData();
    } catch (err) {
      showToast(err.message || 'Failed to sync BOM variants', 'error');
    } finally {
      setSyncingBomVariants(false);
    }
  };

  const handleSyncGroupNow = async (grp) => {
    if (!grp?.primaryVariant || !grp.sharedBom?.length) return;
    setSyncingBomVariants(true);
    try {
      const res = await fetch('/api/bom', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model_id: grp.primaryVariant.id,
          apply_to_model_ids: grp.variants.map((v) => v.id),
          bom_items: grp.sharedBom.map((b) => ({
            material_id: b.material_id,
            qty_per_unit: b.qty_per_unit,
          })),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'Sync failed');
      showToast(`Synced ${grp.displayName} BOM across all ${grp.variants.length} brand variants!`, 'success');
      await fetchBomData();
    } catch (err) {
      showToast(err.message || 'Failed to sync group', 'error');
    } finally {
      setSyncingBomVariants(false);
    }
  };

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

  const handleQuickAction = (mat, mode) => {
    setActiveTab('stock');
    setEntryMode(mode);
    if (mat?.plant) setEntryPlant(normalizePlant(mat.plant));
    setRows([{ material_id: mat.id, quantity: '' }]);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleSelectBillFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (billPreviewUrl && billPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(billPreviewUrl);
    }

    setBillFile(file);
    if (file.type?.startsWith('image/')) {
      setBillPreviewUrl(URL.createObjectURL(file));
    } else {
      setBillPreviewUrl('');
    }
    setUploadedBillPath('');
    setUploadedBillUrl('');

    setUploadingBill(true);
    try {
      const targetPl = isConsolidated ? entryPlant : writableDefaultPlant;
      const uploaded = await uploadMaterialBillFile(file, targetPl);
      setUploadedBillPath(uploaded.path);
      setUploadedBillUrl(uploaded.url);
      showToast('Bill photo uploaded & attached successfully!', 'success');
    } catch (err) {
      showToast(err.message || 'Bill upload failed. Try again.', 'error');
      setBillFile(null);
      setBillPreviewUrl('');
    } finally {
      setUploadingBill(false);
    }
  };

  const clearSelectedBillFile = () => {
    if (billPreviewUrl && billPreviewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(billPreviewUrl);
    }
    setBillFile(null);
    setBillPreviewUrl('');
    setUploadedBillPath('');
    setUploadedBillUrl('');
  };

  const handleSubmitEntry = async (e) => {
    e.preventDefault();
    if (uploadingBill) {
      showToast('Please wait a moment while bill photo finishes uploading.', 'warning');
      return;
    }

    const validEntries = [];
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      if (!r.material_id) {
        showToast(`Row #${i + 1}: Please select a material`, 'warning');
        return;
      }
      const q = parseInt(r.quantity, 10);
      if (Number.isNaN(q) || q <= 0) {
        showToast(`Row #${i + 1}: Quantity must be a whole number > 0`, 'warning');
        return;
      }
      validEntries.push({ material_id: r.material_id, quantity: q });
    }

    if (entryMode === 'add_stock' && sourceType === 'vendor' && !vendorName.trim() && !billNumber.trim() && !uploadedBillPath && !entryNotes.trim()) {
      showToast('Tip: Enter Supplier name, Bill No., or upload a Bill photo so receipts stay auditable.', 'info');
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
          ...(entryMode === 'add_stock'
            ? {
                source_type: sourceType,
                source_plant: sourceType === 'plant_transfer' ? sourcePlant : '',
                vendor_name: sourceType === 'vendor' ? vendorName.trim() : '',
                bill_number: billNumber.trim(),
                bill_date: billDate,
                vehicle_number: vehicleNumber.trim().toUpperCase(),
                bill_amount: billAmount.trim(),
                short_note: shortNote.trim(),
                bill_path: uploadedBillPath || '',
              }
            : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to save entry');
      }

      showToast(data.message || 'Material ledger updated successfully', 'success');
      setRows([{ material_id: '', quantity: '' }]);
      setEntryNotes('');
      setVendorName('');
      setBillNumber('');
      setVehicleNumber('');
      setBillAmount('');
      setShortNote('');
      clearSelectedBillFile();
      await fetchRawMaterials(true);
    } catch (err) {
      showToast(err.message || 'Failed to submit', 'error');
    } finally {
      setSubmittingEntry(false);
    }
  };

  const handleCreateMaterial = async (e) => {
    e.preventDefault();
    if (!newName.trim()) {
      showToast('Material name is required', 'warning');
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
          category: newCategory,
          unit: newUnit,
          plant: isConsolidated ? newPlant : writableDefaultPlant,
          opening_stock: newOpeningStock ? parseInt(newOpeningStock, 10) : 0,
          min_stock: newMinStock ? parseInt(newMinStock, 10) : 0,
          notes: newNotes.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to create raw material');
      }
      showToast(data.message || 'Material created', 'success');
      setShowCreateModal(false);
      setNewName('');
      setNewCategory('General');
      setNewUnit('pcs');
      setNewOpeningStock('');
      setNewMinStock('10');
      setNewNotes('');
      await fetchRawMaterials(true);
      if (data.material?.id && rows.length === 1 && !rows[0].material_id) {
        setRows([{ material_id: data.material.id, quantity: '' }]);
      }
    } catch (err) {
      showToast(err.message || 'Failed to create material', 'error');
    } finally {
      setCreating(false);
    }
  };

  const openEditModal = (mat) => {
    setEditingMaterial(mat);
    setEditName(mat.name || '');
    setEditCategory(mat.category || 'General');
    setEditQuantity(String(mat.current_stock ?? 0));
    setEditUnit(mat.unit || 'pcs');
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
          category: editCategory,
          unit: editUnit,
          current_stock: editQuantity,
          min_stock: parseInt(editMinStock, 10) || 0,
          notes: editNotes.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to update material');
      }
      showToast(data.message || 'Updated successfully', 'success');
      setEditingMaterial(null);
      await fetchRawMaterials(true);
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
      await fetchRawMaterials(true);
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
              <h1 className="text-2xl font-bold text-gray-900">
                {isF37
                  ? '🧱 F37 Raw Material & Usage'
                  : isConsolidated
                  ? '🧱 Materials, Inward Bills & BOM (All Plants)'
                  : `🧱 ${resolvedPlant} Materials, Inward Bills & BOM`}
              </h1>
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-900 border border-amber-200">
                {isConsolidated ? '🌐 E41 G2 • D4 • C116' : `🏭 ${resolvedPlant} Plant`}
              </span>
            </div>
            <p className="mt-1 text-sm text-gray-500">
              {isF37
                ? 'Track rolls, glue, resin & tanks, upload inward vendor bills with photos, and record material usage.'
                : 'Add incoming plant material with bill images, track component stock, and set Model BOMs for automatic production deduction.'}
            </p>
          </div>

          <div className="flex items-center space-x-2">
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="btn-primary text-xs py-2.5 px-4 flex items-center space-x-1.5 shadow-sm"
            >
              <span>➕</span>
              <span>Create Material / Part</span>
            </button>
            <button
              type="button"
              onClick={() => {
                fetchRawMaterials(true);
                if (activeTab === 'bom') fetchBomData();
              }}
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
            title="Tracked Materials"
            value={summary.total_materials}
            icon="🧱"
            color="indigo"
            subtitle={isConsolidated ? 'Across cooler plants' : `Active at ${resolvedPlant}`}
          />
          <StatsCard
            title="Added Today (+)"
            value={summary.today_in}
            icon="📥"
            color="green"
            subtitle={`${summary.today_bills_count || 0} inward bill(s) today`}
          />
          <StatsCard
            title="Consumed Today (-)"
            value={summary.today_used}
            icon="📉"
            color="yellow"
            subtitle={isF37 ? 'Quantity consumed today' : 'Manual issue + BOM auto-deduct'}
          />
          <StatsCard
            title="Low / Shortage Alerts"
            value={summary.low_stock_count}
            icon="⚠️"
            color="red"
            subtitle="Below min stock or negative"
          />
        </div>

        {/* Sub-Tabs Navigation */}
        <div className="flex flex-wrap items-center gap-2 border-b border-gray-200 pb-3">
          <button
            type="button"
            onClick={() => setActiveTab('stock')}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all ${
              activeTab === 'stock'
                ? 'bg-primary-700 text-white shadow-sm'
                : 'bg-white text-gray-700 border border-gray-200 hover:bg-gray-50'
            }`}
          >
            📦 Material Inward (With Bill) &amp; Stock
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('bills')}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 ${
              activeTab === 'bills'
                ? 'bg-emerald-700 text-white shadow-sm'
                : 'bg-white text-gray-700 border border-gray-200 hover:bg-gray-50'
            }`}
          >
            <span>🧾 Inward Bills Register</span>
            {inwardBills.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-black/15">
                {inwardBills.length}
              </span>
            )}
          </button>
          {!isF37 && (
            <button
              type="button"
              onClick={() => setActiveTab('bom')}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all ${
                activeTab === 'bom'
                  ? 'bg-amber-600 text-white shadow-sm'
                  : 'bg-white text-gray-700 border border-gray-200 hover:bg-gray-50'
              }`}
            >
              🧩 Model BOM Setup (Auto-Backflush)
            </button>
          )}
        </div>

        {/* TAB 1: STOCK & INWARD BILL / USAGE FORM */}
        {activeTab === 'stock' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* LEFT: Material Inward (with Bill Image) OR Manual Usage */}
            <div className="lg:col-span-5">
              <div className="card border border-gray-200 shadow-sm space-y-4">
                <div className="flex items-center justify-between border-b border-gray-100 pb-3">
                  <h2 className="text-base font-bold text-gray-900">
                    {entryMode === 'add_stock'
                      ? '📥 Material Coming In Plant'
                      : '📉 Record Material Used'}
                  </h2>
                  <button
                    type="button"
                    onClick={() => setShowCreateModal(true)}
                    className="text-[11px] font-bold text-primary-700 hover:underline"
                  >
                    + New Part
                  </button>
                </div>

                {/* Mode Switch */}
                <div className="grid grid-cols-2 gap-2 bg-gray-100 p-1 rounded-xl">
                  <button
                    type="button"
                    onClick={() => setEntryMode('add_stock')}
                    className={`py-2 px-3 rounded-lg text-xs font-bold transition-all ${
                      entryMode === 'add_stock'
                        ? 'bg-emerald-600 text-white shadow-sm'
                        : 'text-gray-700 hover:bg-white/60'
                    }`}
                  >
                    📥 Coming In (+ Bill)
                  </button>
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
                </div>

                {isConsolidated && (
                  <div>
                    <label className="label text-xs">Receiving Plant</label>
                    <select
                      value={entryPlant}
                      onChange={(e) => {
                        setEntryPlant(e.target.value);
                        setRows([{ material_id: '', quantity: '' }]);
                      }}
                      className="input-field text-xs font-bold"
                    >
                      {PLANTS.filter((p) => p.id !== 'F37').map((p) => (
                        <option key={p.id} value={p.id}>
                          🏭 {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {formSelectableMaterials.length === 0 ? (
                  <div className="py-8 text-center bg-gray-50 rounded-xl border border-dashed border-gray-300 space-y-3 px-4">
                    <p className="text-sm font-semibold text-gray-700">
                      No materials created yet for {entryPlant} Plant.
                    </p>
                    <p className="text-xs text-gray-500">
                      Create parts like Motor, Pump, Cooler Body, Honeycomb Pad, Carton, Roll, or Glue first.
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowCreateModal(true)}
                      className="btn-primary text-xs py-2 px-4"
                    >
                      ➕ Create First Material ({entryPlant})
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleSubmitEntry} className="space-y-4">
                    {/* Bill / Source Metadata & Bill Image Upload (for Coming In) */}
                    {entryMode === 'add_stock' && (
                      <div className="space-y-3 p-3.5 rounded-xl bg-emerald-50/50 border border-emerald-200">
                        <div className="grid grid-cols-2 gap-1.5 bg-white p-1 rounded-lg border border-emerald-100">
                          <button
                            type="button"
                            onClick={() => setSourceType('vendor')}
                            className={`py-1.5 rounded-md text-[11px] font-bold transition-colors ${
                              sourceType === 'vendor'
                                ? 'bg-emerald-600 text-white'
                                : 'text-gray-600 hover:bg-gray-100'
                            }`}
                          >
                            🏪 Vendor / Purchase Bill
                          </button>
                          <button
                            type="button"
                            onClick={() => setSourceType('plant_transfer')}
                            className={`py-1.5 rounded-md text-[11px] font-bold transition-colors ${
                              sourceType === 'plant_transfer'
                                ? 'bg-emerald-600 text-white'
                                : 'text-gray-600 hover:bg-gray-100'
                            }`}
                          >
                            🏭 From F37 / Other Plant
                          </button>
                        </div>

                        {sourceType === 'vendor' ? (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div className="sm:col-span-2">
                              <label className="label text-[11px]">Supplier / Party Name</label>
                              <input
                                type="text"
                                value={vendorName}
                                onChange={(e) => setVendorName(e.target.value)}
                                placeholder="e.g., Laxmi Motors Pvt Ltd / ABC Traders"
                                className="input-field text-xs bg-white"
                              />
                            </div>
                            <div>
                              <label className="label text-[11px]">Bill / Invoice No.</label>
                              <input
                                type="text"
                                value={billNumber}
                                onChange={(e) => setBillNumber(e.target.value)}
                                placeholder="e.g., INV-1042"
                                className="input-field text-xs bg-white"
                              />
                            </div>
                            <div>
                              <label className="label text-[11px]">Bill Date</label>
                              <input
                                type="date"
                                value={billDate}
                                onChange={(e) => setBillDate(e.target.value)}
                                className="input-field text-xs bg-white"
                              />
                            </div>
                            <div>
                              <label className="label text-[11px]">Vehicle / Tempo No.</label>
                              <input
                                type="text"
                                value={vehicleNumber}
                                onChange={(e) => setVehicleNumber(e.target.value.toUpperCase())}
                                placeholder="e.g., DL1L AB 1234"
                                className="input-field text-xs uppercase bg-white"
                              />
                            </div>
                            <div>
                              <label className="label text-[11px]">Bill Amount (₹ Optional)</label>
                              <input
                                type="number"
                                min="0"
                                step="1"
                                value={billAmount}
                                onChange={(e) => setBillAmount(e.target.value)}
                                placeholder="e.g., 45000"
                                className="input-field text-xs bg-white"
                              />
                            </div>
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div>
                              <label className="label text-[11px]">Sent From Plant</label>
                              <select
                                value={sourcePlant}
                                onChange={(e) => setSourcePlant(e.target.value)}
                                className="input-field text-xs font-bold bg-white"
                              >
                                {PLANTS.filter((p) => p.id !== entryPlant).map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.id === 'F37' ? '🍯 F37 Honeycomb Plant' : `🏭 ${p.name}`}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label className="label text-[11px]">Slip / Challan No.</label>
                              <input
                                type="text"
                                value={billNumber}
                                onChange={(e) => setBillNumber(e.target.value)}
                                placeholder="e.g., F37-882"
                                className="input-field text-xs bg-white"
                              />
                            </div>
                            <div>
                              <label className="label text-[11px]">Receipt Date</label>
                              <input
                                type="date"
                                value={billDate}
                                onChange={(e) => setBillDate(e.target.value)}
                                className="input-field text-xs bg-white"
                              />
                            </div>
                            <div>
                              <label className="label text-[11px]">Short / Damage Note</label>
                              <input
                                type="text"
                                value={shortNote}
                                onChange={(e) => setShortNote(e.target.value)}
                                placeholder="e.g., 4 pads torn"
                                className="input-field text-xs bg-white"
                              />
                            </div>
                          </div>
                        )}

                        {/* BILL / CHALLAN PHOTO UPLOAD BOX */}
                        <div className="pt-1">
                          <label className="label text-[11px] flex items-center justify-between">
                            <span>📸 Bill / Challan Photo or PDF</span>
                            {uploadingBill && (
                              <span className="text-emerald-700 font-bold animate-pulse">
                                Uploading bill...
                              </span>
                            )}
                          </label>

                          {!uploadedBillPath && !billPreviewUrl ? (
                            <div className="grid grid-cols-2 gap-2">
                              <label className="cursor-pointer flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl border border-dashed border-emerald-400 bg-white hover:bg-emerald-50 text-xs font-bold text-emerald-800 transition-colors">
                                <span>📷 Camera Photo</span>
                                <input
                                  type="file"
                                  accept="image/*"
                                  capture="environment"
                                  onChange={handleSelectBillFile}
                                  className="hidden"
                                />
                              </label>
                              <label className="cursor-pointer flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl border border-dashed border-emerald-400 bg-white hover:bg-emerald-50 text-xs font-bold text-emerald-800 transition-colors">
                                <span>📁 Upload Bill / PDF</span>
                                <input
                                  type="file"
                                  accept="image/*,application/pdf"
                                  onChange={handleSelectBillFile}
                                  className="hidden"
                                />
                              </label>
                            </div>
                          ) : (
                            <div className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-white border border-emerald-300">
                              <div className="flex items-center gap-2.5 min-w-0">
                                {billPreviewUrl ? (
                                  <img
                                    src={billPreviewUrl}
                                    alt="Bill preview"
                                    className="w-12 h-12 rounded-lg object-cover border border-gray-200 shrink-0"
                                  />
                                ) : (
                                  <div className="w-12 h-12 rounded-lg bg-emerald-100 flex items-center justify-center text-lg shrink-0">
                                    📄
                                  </div>
                                )}
                                <div className="min-w-0">
                                  <p className="text-xs font-bold text-emerald-900 truncate">
                                    {billFile?.name || 'Bill attached'}
                                  </p>
                                  <p className="text-[10px] font-semibold text-emerald-600">
                                    {uploadingBill ? 'Compressing & uploading...' : '✅ Uploaded & ready'}
                                  </p>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={clearSelectedBillFile}
                                className="text-xs font-bold text-red-600 hover:text-red-800 px-2 py-1"
                              >
                                ✕
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Material Items List */}
                    <div className="space-y-3">
                      {rows.map((row, idx) => {
                        const selectedMat = formSelectableMaterials.find((m) => m.id === row.material_id);
                        const qtyNum = parseInt(row.quantity, 10);
                        const validQty = !Number.isNaN(qtyNum) && qtyNum > 0;
                        const afterStock =
                          selectedMat && validQty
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
                                Material Item #{idx + 1}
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
                                  className="input-field text-xs font-semibold bg-white"
                                  required
                                >
                                  <option value="">-- Select Material --</option>
                                  {formSelectableMaterials.map((m) => (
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
                                    placeholder={entryMode === 'use_stock' ? 'Used qty' : 'Received qty'}
                                    className="input-field text-xs font-bold pr-12 bg-white"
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
                                  Current:{' '}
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
                      ➕ Add Another Material on Same {entryMode === 'add_stock' ? 'Bill' : 'Slip'}
                    </button>

                    <div>
                      <label className="label text-xs">Remarks / Gate Note (Optional)</label>
                      <input
                        type="text"
                        value={entryNotes}
                        onChange={(e) => setEntryNotes(e.target.value)}
                        placeholder={
                          entryMode === 'use_stock'
                            ? 'e.g., Damaged motor replacement / extra glue'
                            : 'e.g., Unloaded at Gate 2, checked by storekeeper'
                        }
                        className="input-field text-xs"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={submittingEntry || uploadingBill}
                      className={`w-full py-2.5 px-4 rounded-xl text-xs font-bold text-white shadow-sm transition-colors ${
                        entryMode === 'use_stock'
                          ? 'bg-amber-600 hover:bg-amber-700'
                          : 'bg-emerald-600 hover:bg-emerald-700'
                      }`}
                    >
                      {submittingEntry
                        ? 'Saving...'
                        : uploadingBill
                        ? 'Uploading Bill Photo...'
                        : entryMode === 'use_stock'
                        ? '📉 Record Used Quantity & Update Stock'
                        : '📥 Save Material Inward & Bill'}
                    </button>
                  </form>
                )}
              </div>
            </div>

            {/* RIGHT: Current Raw Material Stock Cards + Recent Logs */}
            <div className="lg:col-span-7 space-y-6">
              {/* Stock Cards */}
              <div className="card border border-gray-200 shadow-sm space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-gray-100 pb-3">
                  <div>
                    <h2 className="text-base font-bold text-gray-900">Material Stock Balance</h2>
                    <p className="text-xs text-gray-500">
                      Click any card to log inward stock or usage quickly
                    </p>
                  </div>
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="🔍 Search motor, pad, glue..."
                    className="input-field text-xs sm:w-56"
                  />
                </div>

                {loading ? (
                  <div className="py-12 flex justify-center">
                    <LoadingSpinner message="Loading materials..." size="md" />
                  </div>
                ) : filteredMaterials.length === 0 ? (
                  <div className="py-10 text-center text-gray-500 text-xs">
                    {searchQuery ? `No materials match "${searchQuery}".` : 'No materials created yet.'}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {filteredMaterials.map((m) => (
                      <div
                        key={m.id}
                        onClick={() => handleQuickAction(m, entryMode)}
                        className={`group cursor-pointer rounded-2xl border bg-white shadow-sm hover:shadow-md transition-all overflow-hidden ${
                          m.current_stock < 0
                            ? 'border-red-300 ring-1 ring-red-200'
                            : m.is_low_stock
                            ? 'border-amber-200'
                            : 'border-gray-200'
                        }`}
                      >
                        {/* Image */}
                        <div className="relative h-32 w-full overflow-hidden bg-slate-100">
                          <img
                            src={getMaterialImage(m)}
                            alt={m.name}
                            loading="lazy"
                            decoding="async"
                            className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                          />
                          {m.category && m.category !== 'General' && (
                            <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-full bg-black/65 text-white text-[10px] font-bold">
                              {m.category}
                            </span>
                          )}
                          {isConsolidated && m.plant && (
                            <span className="absolute bottom-2.5 left-2.5 px-2 py-0.5 rounded-full bg-white/95 text-indigo-900 text-[10px] font-bold shadow-xs">
                              🏭 {m.plant}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openEditModal(m);
                            }}
                            className="absolute top-2.5 right-2.5 px-2 py-1 rounded-lg bg-white/90 hover:bg-white text-gray-800 text-xs font-bold shadow-sm border border-gray-200/80 transition-colors"
                            title="Edit name & quantity"
                          >
                            ✏️ Edit
                          </button>
                        </div>

                        {/* Name and Quantity */}
                        <div className="p-3.5 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <h3 className="text-sm font-bold text-gray-900 truncate" title={m.name}>
                              {m.name}
                            </h3>
                            {m.current_stock < 0 ? (
                              <span className="text-[10px] font-bold text-red-600">
                                ⚠️ Shortage — add inward bill
                              </span>
                            ) : m.is_low_stock ? (
                              <span className="text-[10px] font-bold text-amber-600">
                                Min Alert: {m.min_stock} {m.unit}
                              </span>
                            ) : null}
                          </div>
                          <div
                            className={`text-lg font-black font-mono whitespace-nowrap ${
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
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Recent Material Movements (Inward Bills, Manual Used, BOM Backflush) */}
              <div className="card border border-gray-200 shadow-sm space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-gray-100 pb-3">
                  <div>
                    <h2 className="text-base font-bold text-gray-900">Recent Material Movements</h2>
                    <p className="text-xs text-gray-500">
                      {isF37
                        ? 'Inward vendor bills (with photo) and manual raw material usage'
                        : 'Inward bills (with image), manual usage, and automatic production BOM deductions'}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 bg-gray-100 p-1 rounded-lg text-[11px] font-bold">
                    {[
                      { id: 'all', label: 'All' },
                      { id: 'in', label: '📥 In' },
                      ...(!isF37 ? [{ id: 'bom', label: '🧩 BOM' }] : []),
                      { id: 'used', label: '📉 Used' },
                    ].map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setLogFilter(f.id)}
                        className={`px-2.5 py-1 rounded-md transition-colors ${
                          logFilter === f.id ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-600'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                {filteredLogs.length === 0 ? (
                  <div className="py-8 text-center text-xs text-gray-400">
                    No entries found in this filter yet.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full divide-y divide-gray-100 text-xs">
                      <thead>
                        <tr className="bg-gray-50 text-gray-500 uppercase text-[10px] font-bold">
                          <th className="px-3 py-2 text-left">Time</th>
                          <th className="px-3 py-2 text-left">Material &amp; Details</th>
                          <th className="px-3 py-2 text-center">Type</th>
                          <th className="px-3 py-2 text-right">Qty</th>
                          <th className="px-3 py-2 text-right">Bill / Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100 bg-white">
                        {filteredLogs.map((log) => (
                          <tr key={log.id} className="hover:bg-gray-50/70">
                            <td className="px-3 py-2 whitespace-nowrap text-gray-600">
                              <div>{formatTime(log.created_at)}</div>
                              <div className="text-[10px] text-gray-400">{log.employee_name}</div>
                            </td>
                            <td className="px-3 py-2">
                              <div className="font-semibold text-gray-900">{log.material_name}</div>
                              {(log.vendor_name || log.bill_number || log.source_plant) && (
                                <div className="text-[10px] font-semibold text-emerald-700">
                                  {log.source_plant ? `From ${log.source_plant}` : log.vendor_name}
                                  {log.bill_number ? ` • Bill #${log.bill_number}` : ''}
                                  {log.bill_amount ? ` • ₹${Number(log.bill_amount).toLocaleString()}` : ''}
                                </div>
                              )}
                              {log.notes && (
                                <div className="text-[10px] text-gray-400 italic truncate max-w-[240px]">
                                  {log.notes}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2 text-center whitespace-nowrap">
                              {log.type === 'bom' ? (
                                <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-bold">
                                  🧩 BOM{log.bom_model_code ? ` (${log.bom_model_code})` : ''}
                                </span>
                              ) : log.type === 'used' ? (
                                <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold">
                                  📉 Used
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-bold">
                                  📥 Inward
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-bold whitespace-nowrap">
                              <span
                                className={
                                  log.type === 'in'
                                    ? 'text-emerald-700'
                                    : log.type === 'bom'
                                    ? 'text-indigo-700'
                                    : 'text-amber-700'
                                }
                              >
                                {log.type === 'in' ? '+' : '-'}
                                {log.quantity.toLocaleString()} {log.unit}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-right whitespace-nowrap space-x-1.5">
                              {log.bill_url && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPreviewBillModal({
                                      bill_url: log.bill_url,
                                      vendor_name: log.vendor_name,
                                      bill_number: log.bill_number,
                                      bill_date: log.bill_date,
                                      bill_amount: log.bill_amount,
                                      source_plant: log.source_plant,
                                      vehicle_number: log.vehicle_number,
                                      plant: log.plant,
                                      items: [
                                        {
                                          material_name: log.material_name,
                                          quantity: log.quantity,
                                          unit: log.unit,
                                        },
                                      ],
                                    })
                                  }
                                  className="px-2 py-1 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 rounded border border-emerald-200 text-[11px] font-bold"
                                  title="View attached bill image"
                                >
                                  🖼️ Bill
                                </button>
                              )}
                              {log.type === 'bom' ? (
                                <span
                                  className="text-[10px] text-gray-400 italic"
                                  title="Edit or delete linked production entry to reverse BOM"
                                >
                                  Prod-linked
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setDeletingTarget({ kind: 'log', item: log })}
                                  className="px-2 py-1 bg-red-50 text-red-700 hover:bg-red-100 rounded border border-red-200 text-[11px] font-bold"
                                  title="Delete entry and reverse stock"
                                >
                                  🗑️
                                </button>
                              )}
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
        )}

        {/* TAB 2: INWARD BILLS REGISTER (WITH PHOTOS) */}
        {activeTab === 'bills' && (
          <div className="card border border-gray-200 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-gray-100 pb-3">
              <div>
                <h2 className="text-base font-bold text-gray-900">
                  🧾 Material Inward Bills &amp; Supplier Challans
                </h2>
                <p className="text-xs text-gray-500">
                  Every bill/slip entered when material arrived at the plant with attached bill photo
                </p>
              </div>
              <input
                type="text"
                value={billSearchQuery}
                onChange={(e) => setBillSearchQuery(e.target.value)}
                placeholder="🔍 Search vendor, bill no, material..."
                className="input-field text-xs sm:w-72"
              />
            </div>

            {filteredBills.length === 0 ? (
              <div className="py-12 text-center space-y-2">
                <p className="text-sm font-semibold text-gray-700">No material inward bills recorded yet.</p>
                <p className="text-xs text-gray-500">
                  Use &ldquo;📥 Coming In (+ Bill)&rdquo; to log incoming stock with bill photo &amp; invoice number.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {filteredBills.map((bill) => (
                  <div
                    key={bill.bill_key}
                    className="rounded-2xl border border-gray-200 bg-white p-4 shadow-xs flex flex-col justify-between space-y-3"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-extrabold text-gray-900 truncate">
                            {bill.source_plant
                              ? `🏭 From ${bill.source_plant} Plant`
                              : bill.vendor_name || 'Vendor Bill'}
                          </div>
                          <div className="text-[11px] font-mono text-gray-500">
                            {bill.bill_number ? `Bill #${bill.bill_number}` : 'No Bill #'} • {bill.bill_date || '—'}
                          </div>
                        </div>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-800 border border-indigo-200 shrink-0">
                          {bill.plant}
                        </span>
                      </div>

                      <div className="bg-gray-50 rounded-xl p-2.5 space-y-1 border border-gray-100">
                        {(bill.items || []).map((it, idx) => (
                          <div key={idx} className="flex items-center justify-between text-xs">
                            <span className="text-gray-700 font-medium truncate pr-2">{it.material_name}</span>
                            <span className="font-mono font-bold text-emerald-700 shrink-0">
                              +{it.quantity.toLocaleString()} {it.unit}
                            </span>
                          </div>
                        ))}
                      </div>

                      {(bill.bill_amount || bill.vehicle_number || bill.short_note || bill.notes) && (
                        <div className="text-[11px] text-gray-500 space-y-0.5">
                          {bill.bill_amount && (
                            <div className="font-bold text-gray-800">
                              Amount: ₹{Number(bill.bill_amount).toLocaleString()}
                            </div>
                          )}
                          {bill.vehicle_number && <div>🚚 Vehicle: {bill.vehicle_number}</div>}
                          {bill.short_note && <div className="text-amber-700 font-semibold">⚠️ {bill.short_note}</div>}
                          {bill.notes && <div className="italic truncate">{bill.notes}</div>}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-gray-100">
                      <span className="text-[10px] text-gray-400">By {bill.employee_name}</span>
                      {bill.bill_url ? (
                        <button
                          type="button"
                          onClick={() => setPreviewBillModal(bill)}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs"
                        >
                          🖼️ View Bill Photo
                        </button>
                      ) : (
                        <span className="text-[10px] text-gray-400 italic">No photo attached</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB 3: MODEL BOM SETUP (Cooler Plants only — Hidden for F37) */}
        {!isF37 && activeTab === 'bom' && (
          <div className="card border border-gray-200 shadow-sm space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 border-b border-gray-100 pb-3">
              <div>
                <h2 className="text-base font-bold text-gray-900">
                  🧩 Cooler Model BOM (Bill of Materials) Recipes
                </h2>
                <p className="text-xs text-gray-500">
                  Same physical models across different brands (Jospo, Turbocare, Neelkamal, Globeam) are grouped — configure once and auto-sync all brand names!
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {totalMissingBrandVariants > 0 && (
                  <button
                    type="button"
                    onClick={handleAutoSyncMissingBrands}
                    disabled={syncingBomVariants}
                    className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs"
                  >
                    {syncingBomVariants
                      ? 'Syncing...'
                      : `⚡ Auto-Sync ${totalMissingBrandVariants} Missing Brand(s)`}
                  </button>
                )}
                <div className="inline-flex bg-gray-100 p-1 rounded-lg text-[11px] font-bold">
                  <button
                    type="button"
                    onClick={() => setBomViewMode('grouped')}
                    className={`px-2.5 py-1 rounded-md ${
                      bomViewMode === 'grouped' ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-600'
                    }`}
                  >
                    🧩 Base Model Groups ({bomFamilyGroups.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setBomViewMode('individual')}
                    className={`px-2.5 py-1 rounded-md ${
                      bomViewMode === 'individual' ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-600'
                    }`}
                  >
                    📋 All Individual ({filteredBomModels.length})
                  </button>
                </div>
                <input
                  type="text"
                  value={bomSearchQuery}
                  onChange={(e) => setBomSearchQuery(e.target.value)}
                  placeholder="🔍 Search model / brand..."
                  className="input-field text-xs sm:w-56"
                />
              </div>
            </div>

            {loadingBom ? (
              <div className="py-12 flex justify-center">
                <LoadingSpinner message="Loading model BOMs..." size="md" />
              </div>
            ) : filteredBomModels.length === 0 ? (
              <div className="py-10 text-center text-xs text-gray-500">
                No models found for {resolvedPlant}.
              </div>
            ) : bomViewMode === 'grouped' ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {bomFamilyGroups.map((grp) => (
                  <div
                    key={grp.key}
                    className="rounded-2xl border border-gray-200 bg-white p-4 flex flex-col justify-between space-y-3 hover:shadow-sm transition-shadow"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="text-sm font-extrabold text-gray-900 truncate">
                            {grp.displayName}
                          </h3>
                          <span className="text-xs font-semibold text-gray-500">
                            🏭 {grp.plant} • {grp.variants.length}{' '}
                            {grp.variants.length === 1 ? 'Brand Model' : 'Brand Variants'}
                          </span>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 ${
                            grp.configuredCount === grp.variants.length
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : grp.configuredCount > 0
                              ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}
                        >
                          {grp.configuredCount === grp.variants.length
                            ? grp.sharedBom.length > 0
                              ? `${grp.sharedBom.length} parts • All synced`
                              : 'All empty'
                            : grp.configuredCount > 0
                            ? `${grp.configuredCount}/${grp.variants.length} synced`
                            : 'No BOM set'}
                        </span>
                      </div>

                      {/* Brand Variant Chips (click any individual chip to customize just that brand if needed) */}
                      <div className="flex flex-wrap gap-1.5">
                        {grp.variants.map((v) => {
                          const hasBom = (v.bom_items?.length || 0) > 0;
                          return (
                            <button
                              key={v.id}
                              type="button"
                              onClick={() => {
                                setEditingBomModel(v);
                                setEditingBomSyncIds([]);
                              }}
                              title={`Click to customize ${v.name} (${v.code}) individually`}
                              className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border transition-colors ${
                                hasBom
                                  ? 'bg-emerald-50 text-emerald-900 border-emerald-200 hover:bg-emerald-100'
                                  : 'bg-gray-50 text-gray-600 border-gray-200 hover:bg-amber-50'
                              }`}
                            >
                              {v.brandPrefix}: {v.code} {hasBom ? '✓' : '• Empty'}
                            </button>
                          );
                        })}
                      </div>

                      {grp.hasDivergence && (
                        <div className="text-[10px] font-semibold text-indigo-700 bg-indigo-50 px-2.5 py-1 rounded-lg border border-indigo-200">
                          ℹ️ Custom BOM differences exist between brands — click a brand badge above to edit individually.
                        </div>
                      )}

                      {grp.sharedBom?.length > 0 ? (
                        <div className="bg-gray-50 rounded-xl p-2.5 space-y-1 border border-gray-100">
                          {grp.sharedBom.map((b, i) => (
                            <div key={i} className="flex items-center justify-between text-xs">
                              <span className="text-gray-700 truncate pr-2">{b.material_name}</span>
                              <span className="font-mono font-bold text-gray-900 shrink-0">
                                {b.qty_per_unit} {b.unit} / unit
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-gray-400 italic py-1.5">
                          No parts linked yet — click below to set BOM once for {grp.variants.length === 1 ? 'this model' : `all ${grp.variants.length} brands`}.
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingBomModel(grp.primaryVariant);
                          setEditingBomSyncIds(
                            grp.variants
                              .filter((v) => v.id !== grp.primaryVariant.id)
                              .map((v) => v.id)
                          );
                        }}
                        className="flex-1 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 text-xs font-bold transition-colors"
                      >
                        🧩{' '}
                        {grp.variants.length > 1
                          ? `${grp.configuredCount > 0 ? 'Edit' : 'Setup'} BOM (All ${grp.variants.length} Brands)`
                          : grp.configuredCount > 0
                          ? 'Edit BOM Recipe'
                          : 'Setup BOM Recipe'}
                      </button>
                      {grp.configuredCount > 0 && grp.missingCount > 0 && (
                        <button
                          type="button"
                          onClick={() => handleSyncGroupNow(grp)}
                          disabled={syncingBomVariants}
                          className="py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shrink-0"
                          title="Copy configured BOM to empty brand variants in this group"
                        >
                          ⚡ Sync ({grp.missingCount})
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {filteredBomModels.map((m) => (
                  <div
                    key={m.id}
                    className="rounded-2xl border border-gray-200 bg-white p-4 flex flex-col justify-between space-y-3 hover:shadow-sm transition-shadow"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-bold text-gray-900">{m.name}</h3>
                          <span className="text-xs font-mono text-gray-500">
                            {m.code} • 🏭 {m.manufacturing_plant}
                          </span>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            m.bom_items?.length > 0
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}
                        >
                          {m.bom_items?.length > 0 ? `${m.bom_items.length} parts` : 'No BOM set'}
                        </span>
                      </div>

                      {m.bom_items?.length > 0 ? (
                        <div className="bg-gray-50 rounded-xl p-2.5 space-y-1 border border-gray-100">
                          {m.bom_items.map((b, i) => (
                            <div key={i} className="flex items-center justify-between text-xs">
                              <span className="text-gray-700 truncate pr-2">{b.material_name}</span>
                              <span className="font-mono font-bold text-gray-900 shrink-0">
                                {b.qty_per_unit} {b.unit} / unit
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-gray-400 italic py-2">
                          No parts linked yet — production will not auto-deduct materials until BOM is set.
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setEditingBomModel(m);
                        setEditingBomSyncIds(null);
                      }}
                      className="w-full py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 text-xs font-bold transition-colors"
                    >
                      🧩 {m.bom_items?.length > 0 ? 'Edit BOM Recipe' : 'Setup BOM Recipe'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* BILL IMAGE LIGHTBOX MODAL */}
      {previewBillModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          onClick={() => setPreviewBillModal(null)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl border border-gray-200 w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-100 bg-gray-50">
              <div>
                <h3 className="text-sm font-bold text-gray-900">
                  🧾 {previewBillModal.source_plant ? `From ${previewBillModal.source_plant}` : previewBillModal.vendor_name || 'Inward Material Bill'}
                  {previewBillModal.bill_number ? ` — Bill #${previewBillModal.bill_number}` : ''}
                </h3>
                <p className="text-[11px] text-gray-500">
                  {previewBillModal.plant} Plant • {previewBillModal.bill_date || '—'}
                  {previewBillModal.bill_amount ? ` • ₹${Number(previewBillModal.bill_amount).toLocaleString()}` : ''}
                  {previewBillModal.vehicle_number ? ` • 🚚 ${previewBillModal.vehicle_number}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={previewBillModal.bill_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-secondary text-xs py-1.5 px-3"
                >
                  ↗️ Open / Download
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewBillModal(null)}
                  className="px-2.5 py-1 rounded-lg bg-gray-200 hover:bg-gray-300 text-gray-800 text-sm font-bold"
                >
                  ✕
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto bg-slate-900 flex items-center justify-center p-4 min-h-[340px]">
              {String(previewBillModal.bill_path || previewBillModal.bill_url).toLowerCase().includes('.pdf') ? (
                <iframe
                  src={previewBillModal.bill_url}
                  title="Bill PDF"
                  className="w-full h-[65vh] rounded-lg bg-white"
                />
              ) : (
                <img
                  src={previewBillModal.bill_url}
                  alt="Supplier Bill"
                  className="max-h-[65vh] max-w-full object-contain rounded-lg shadow-lg"
                />
              )}
            </div>

            {Array.isArray(previewBillModal.items) && previewBillModal.items.length > 0 && (
              <div className="px-5 py-3 bg-gray-50 border-t border-gray-200 flex flex-wrap gap-2">
                {previewBillModal.items.map((it, idx) => (
                  <span
                    key={idx}
                    className="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-900 text-xs font-bold"
                  >
                    {it.material_name}: +{it.quantity} {it.unit}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* CREATE RAW MATERIAL MODAL */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-xl border border-gray-200 w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <h3 className="text-base font-bold text-gray-900">
                ➕ Create Raw Material / Part ({isConsolidated ? newPlant : writableDefaultPlant})
              </h3>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="text-gray-400 hover:text-gray-600 text-lg font-bold"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCreateMaterial} className="space-y-3">
              {isConsolidated && (
                <div>
                  <label className="label">Facility / Plant</label>
                  <select
                    value={newPlant}
                    onChange={(e) => setNewPlant(e.target.value)}
                    className="input-field text-sm font-bold"
                  >
                    {PLANTS.filter((p) => p.id !== 'F37').map((p) => (
                      <option key={p.id} value={p.id}>
                        🏭 {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="label">
                  Material / Component Name <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g., Cooler Motor 110W, Submersible Pump, 55L Body, Pad"
                  className="input-field text-sm"
                  required
                  autoFocus
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">Category</label>
                  <select
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value)}
                    className="input-field text-sm"
                  >
                    {CATEGORY_OPTIONS.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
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
              </div>

              <div className="grid grid-cols-2 gap-3">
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
              </div>

              <div>
                <label className="label">Notes (Optional)</label>
                <input
                  type="text"
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                  placeholder="Optional specs or preferred supplier"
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
              <h3 className="text-base font-bold text-gray-900">✏️ Edit Material ({editingMaterial.plant})</h3>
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

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="label">Category</label>
                  <select
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value)}
                    className="input-field text-xs"
                  >
                    {CATEGORY_OPTIONS.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label">Current Qty</label>
                  <input
                    type="number"
                    step="1"
                    value={editQuantity}
                    onChange={(e) => setEditQuantity(e.target.value)}
                    className="input-field text-sm font-bold"
                    required
                  />
                </div>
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
              </div>

              <div className="grid grid-cols-2 gap-3">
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
                <div>
                  <label className="label">Notes</label>
                  <input
                    type="text"
                    value={editNotes}
                    onChange={(e) => setEditNotes(e.target.value)}
                    className="input-field text-sm"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => {
                    const target = editingMaterial;
                    setEditingMaterial(null);
                    setDeletingTarget({ kind: 'material', item: target });
                  }}
                  className="px-3 py-2 rounded-xl bg-red-50 text-red-700 hover:bg-red-100 border border-red-200 text-xs font-bold"
                >
                  🗑️ Delete
                </button>
                <div className="flex items-center gap-2">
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
              {deletingTarget.kind === 'log' ? '🗑️ Delete Log Entry?' : '🗑️ Remove Material?'}
            </h3>
            <p className="text-xs text-gray-600">
              {deletingTarget.kind === 'log' ? (
                <>
                  Delete this <strong>{deletingTarget.item.type === 'used' ? 'usage' : 'inward'}</strong> entry of{' '}
                  <strong>
                    {deletingTarget.item.quantity} {deletingTarget.item.unit}
                  </strong>{' '}
                  for <strong>{deletingTarget.item.material_name}</strong>? Stock balance will automatically adjust.
                </>
              ) : (
                <>
                  Remove <strong>{deletingTarget.item.name}</strong> from the active material list?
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

      {/* BOM EDITOR MODAL */}
      {editingBomModel && (
        <BomEditorModal
          model={editingBomModel}
          allModels={bomModels}
          initialSyncModelIds={editingBomSyncIds}
          showToast={showToast}
          onClose={() => {
            setEditingBomModel(null);
            setEditingBomSyncIds(null);
          }}
          onSaved={() => {
            fetchBomData();
          }}
        />
      )}
    </AppShell>
  );
}
