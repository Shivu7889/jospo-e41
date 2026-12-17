'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import AppShell from '@/components/AppShell';
import LoadingSpinner from '@/components/LoadingSpinner';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/components/Toast';
import { getSupabase } from '@/lib/supabase';
import { getTodayIST } from '@/lib/date';
import SearchableSelect from '@/components/SearchableSelect';
import { usePlant } from '@/contexts/PlantContext';
import {
  PLANTS,
  ALL_PLANTS_ID,
  DEFAULT_PLANT_ID,
  normalizePlant,
  getPlantMeta,
  isModelManufacturableAtPlant,
  resolveModelManufacturingPlant,
  extractPadsPerSilli,
  extractModelBom,
  buildBrandPrefixedQrData,
} from '@/lib/plants';

export default function ProductionPage() {
  const { employee } = useAuth();
  const { showToast } = useToast();
  const supabase = getSupabase();
  const { activePlant, isOwner, userPlant } = usePlant();

  const getTodayStr = () => getTodayIST();

  const isAdmin = employee?.role === 'admin' || isOwner;

  // Plant selection for logging entry
  const [entryPlant, setEntryPlant] = useState(
    activePlant !== ALL_PLANTS_ID ? activePlant : (userPlant !== ALL_PLANTS_ID ? userPlant : DEFAULT_PLANT_ID)
  );

  useEffect(() => {
    if (activePlant && activePlant !== ALL_PLANTS_ID) {
      setEntryPlant(activePlant);
    }
  }, [activePlant]);

  // Form State
  const [productionDate, setProductionDate] = useState(getTodayStr());
  const [remarks, setRemarks] = useState('');
  const [manpower, setManpower] = useState('');
  const [rows, setRows] = useState([
    { id: 'item-1', model_id: '', quantity: '' },
  ]);
  const [submitting, setSubmitting] = useState(false);

  // Thekedar (Assembly Contractor) State
  const [thekedars, setThekedars] = useState([]);
  const [selectedThekedar, setSelectedThekedar] = useState('');
  const [showManageThekedarsModal, setShowManageThekedarsModal] = useState(false);
  const [newThekedarName, setNewThekedarName] = useState('');
  const [savingThekedar, setSavingThekedar] = useState(false);
  const [logThekedarFilter, setLogThekedarFilter] = useState('all');

  // Read URL query parameters on initial mount (e.g. /production?date=2026-11-20&thekedar=Ramesh)
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const urlDate = params.get('date');
      const urlThekedar = params.get('thekedar') || params.get('contractor');
      const urlPlant = params.get('plant');
      if (urlDate) setProductionDate(urlDate);
      if (urlThekedar) {
        setSelectedThekedar(urlThekedar);
        setLogThekedarFilter(urlThekedar);
      }
      if (urlPlant && urlPlant !== ALL_PLANTS_ID) setEntryPlant(normalizePlant(urlPlant));
    }
  }, []);

  // Edit & Delete Production Entry Modal State
  const [editingEntry, setEditingEntry] = useState(null);
  const [editModelId, setEditModelId] = useState('');
  const [editQuantity, setEditQuantity] = useState('');
  const [editProductionDate, setEditProductionDate] = useState('');
  const [editThekedar, setEditThekedar] = useState('');
  const [editManpower, setEditManpower] = useState('');
  const [editRemarks, setEditRemarks] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Thekedar Full Production Sheet Edit Modal State
  const [thekedarSheetEdit, setThekedarSheetEdit] = useState(null);
  const [savingSheetEdit, setSavingSheetEdit] = useState(false);

  const [deletingEntry, setDeletingEntry] = useState(null);
  const [deleting, setDeleting] = useState(false);

  // Add New Cooler Model Modal State (Empowers shop floor & production staff)
  const [showAddModelModal, setShowAddModelModal] = useState(false);
  const [addModelTargetRowId, setAddModelTargetRowId] = useState(null);
  const [addModelCallback, setAddModelCallback] = useState(null);
  const [newModelName, setNewModelName] = useState('');
  const [newModelCode, setNewModelCode] = useState('');
  const [newModelPlant, setNewModelPlant] = useState(entryPlant);
  const [newModelDesc, setNewModelDesc] = useState('');
  const [newModelQr, setNewModelQr] = useState('');
  const [savingNewModel, setSavingNewModel] = useState(false);

  // Helper to determine if an entry was created / logged today
  const isEntryFromToday = useCallback((row) => {
    if (!row) return false;
    const todayIST = getTodayIST();
    if (row.production_date === todayIST) return true;
    if (row.created_at) {
      const createdIST = new Date(row.created_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
      if (createdIST === todayIST) return true;
      const diffHours = (Date.now() - new Date(row.created_at).getTime()) / (1000 * 60 * 60);
      if (diffHours >= 0 && diffHours <= 24) return true;
    }
    return false;
  }, []);

  // Active Models & Today's Production Log State (SSR-safe defaults, hydrated post-mount)
  const [models, setModels] = useState([]);
  const [plantMaterialMap, setPlantMaterialMap] = useState({});
  const [loadingModels, setLoadingModels] = useState(true);
  const [logEntries, setLogEntries] = useState([]);
  const [loadingLog, setLoadingLog] = useState(true);

  const logReqRef = useRef(0);
  const modelsReqRef = useRef(0);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    let hasProdLogCache = false;
    let hasModelsCache = false;
    try {
      const targetPl = activePlant !== ALL_PLANTS_ID ? activePlant : entryPlant;
      const cachedThekedars = sessionStorage.getItem(`jospo_cached_thekedars_${targetPl}`);
      if (cachedThekedars) {
        const parsed = JSON.parse(cachedThekedars);
        if (Array.isArray(parsed) && parsed.length > 0) setThekedars(parsed);
      }
      const cachedModels = sessionStorage.getItem(`jospo_cached_models_${activePlant}`);
      if (cachedModels) {
        const parsed = JSON.parse(cachedModels);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setModels(parsed);
          setLoadingModels(false);
          hasModelsCache = true;
        }
      }
      const cachedLog = sessionStorage.getItem(`jospo_cached_prod_log_${activePlant}`);
      if (cachedLog) {
        const parsed = JSON.parse(cachedLog);
        if (parsed && parsed.date === getTodayIST() && Array.isArray(parsed.entries)) {
          setLogEntries(parsed.entries);
          setLoadingLog(false);
          hasProdLogCache = true;
        }
      }
    } catch (e) {}

    if (!hasModelsCache) {
      setModels([]);
      setLoadingModels(true);
    }
    if (!hasProdLogCache) {
      setLogEntries([]);
      setLoadingLog(true);
    }
  }, [activePlant]);

  // Fetch active cooler models for the dropdown (including manufacturing plant)
  const fetchModels = useCallback(async () => {
    const reqId = ++modelsReqRef.current;
    const plantAtReq = activePlant;
    try {
      const plantParam =
        plantAtReq && plantAtReq !== ALL_PLANTS_ID
          ? `&for_plant=${encodeURIComponent(plantAtReq)}&view=production`
          : '&for_plant=ALL&view=production';
      const res = await fetch(`/api/models?active_only=true${plantParam}`);
      const data = await res.json();
      if (reqId !== modelsReqRef.current) return;
      if (res.ok && data.success) {
        setModels(data.models || []);
        if (typeof window !== 'undefined' && data.models) {
          try {
            sessionStorage.setItem(`jospo_cached_models_${plantAtReq}`, JSON.stringify(data.models));
          } catch (e) {}
        }
      } else {
        throw new Error(data.error || 'Failed to load models');
      }
    } catch (err) {
      if (reqId !== modelsReqRef.current) return;
      console.error('Error fetching models:', err);
      showToast('Could not load cooler models list', 'error');
    } finally {
      if (reqId === modelsReqRef.current) {
        setLoadingModels(false);
      }
    }
  }, [activePlant, showToast]);

  // Models permitted to be manufactured at the active entry plant
  // E41 G2: only E41 G2 models
  // C116: only C116 models
  // D4: only D4 models (cannot add E41 G2 or C116 production; those arrive via transfer)
  const targetPlantForModels = activePlant !== ALL_PLANTS_ID ? activePlant : entryPlant;
  const isF37 = normalizePlant(targetPlantForModels) === 'F37';
  const manufacturableModels = useMemo(() => {
    return models.filter((m) => isModelManufacturableAtPlant(m, targetPlantForModels));
  }, [models, targetPlantForModels]);

  // Target plant for contractors
  const targetThekedarPlant = activePlant !== ALL_PLANTS_ID ? activePlant : entryPlant;
  const prevThekedarPlantRef = useRef(targetThekedarPlant);

  // Clear thekedars ONLY when plant actually switches (preserve initial SWR cache on mount)
  useEffect(() => {
    if (prevThekedarPlantRef.current !== targetThekedarPlant) {
      prevThekedarPlantRef.current = targetThekedarPlant;
      setSelectedThekedar('');
      setThekedars([]);
    }
  }, [targetThekedarPlant]);

  // Fetch contractor list from /api/contractors for the current plant
  const fetchThekedars = useCallback(async () => {
    const plantAtReq = targetThekedarPlant;
    if (normalizePlant(plantAtReq) === 'F37') {
      setThekedars([]);
      return;
    }
    try {
      const plantParam = plantAtReq ? `?plant=${encodeURIComponent(plantAtReq)}` : '';
      const res = await fetch(`/api/contractors${plantParam}`);
      const data = await res.json();
      if (res.ok && data.contractors && Array.isArray(data.contractors)) {
        setThekedars(data.contractors);
        setSelectedThekedar((curr) => (curr && data.contractors.includes(curr) ? curr : (data.contractors[0] || '')));
        if (typeof window !== 'undefined') {
          try {
            sessionStorage.setItem(`jospo_cached_thekedars_${plantAtReq}`, JSON.stringify(data.contractors));
          } catch (e) {}
        }
      }
    } catch (e) {
      console.warn('Could not fetch contractors:', e);
    }
  }, [targetThekedarPlant]);

  // Fetch production log for the selected/today date and plant
  const fetchTodayLog = useCallback(async (targetDate = productionDate) => {
    const reqId = ++logReqRef.current;
    const plantAtReq = activePlant;
    const queryDate = targetDate || getTodayStr();
    try {
      const hasCached = logEntries.length > 0 && queryDate === getTodayIST();
      if (!hasCached) setLoadingLog(true);
      const plantParam = plantAtReq && plantAtReq !== ALL_PLANTS_ID ? `&plant=${encodeURIComponent(plantAtReq)}` : '';
      const res = await fetch(`/api/production?date=${encodeURIComponent(queryDate)}${plantParam}`);
      const data = await res.json();
      if (reqId !== logReqRef.current) return;

      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to fetch production entries');
      }

      const entries = data.entries || [];
      setLogEntries(entries);
      if (typeof window !== 'undefined' && queryDate === getTodayIST()) {
        try {
          sessionStorage.setItem(`jospo_cached_prod_log_${plantAtReq}`, JSON.stringify({ date: queryDate, entries }));
        } catch (e) {}
      }

      if (data.contractors && Array.isArray(data.contractors) && data.contractors.length > 0) {
        setThekedars((prev) => Array.from(new Set([...prev, ...data.contractors])).filter(Boolean));
      }
    } catch (err) {
      if (reqId !== logReqRef.current) return;
      console.error('Error fetching production log:', err);
      showToast('Could not refresh production log', 'error');
    } finally {
      if (reqId === logReqRef.current) {
        setLoadingLog(false);
      }
    }
  }, [productionDate, activePlant, showToast, logEntries.length]);

  // Fetch plant raw materials map only when any manufacturable model has a configured BOM
  const fetchPlantMaterialsForBom = useCallback(async (forceRefresh = false) => {
    const hasAnyBom = manufacturableModels.some(
      (m) => (Array.isArray(m.bom_items) ? m.bom_items : extractModelBom(m)).length > 0
    );
    if (!hasAnyBom) {
      setPlantMaterialMap({});
      return;
    }
    try {
      const targetPl = normalizePlant(targetPlantForModels || DEFAULT_PLANT_ID);
      const res = await fetch(
        `/api/raw-materials?plant=${encodeURIComponent(targetPl)}${forceRefresh ? '&refresh=true' : ''}`
      );
      const json = await res.json();
      if (res.ok && json.success && Array.isArray(json.materials)) {
        const map = {};
        json.materials.forEach((mat) => {
          map[mat.id] = mat;
        });
        setPlantMaterialMap(map);
      }
    } catch {
      // Non-blocking BOM preview helper
    }
  }, [manufacturableModels, targetPlantForModels]);

  // Fetch models and contractors ONLY when plant changes (never on date change!)
  useEffect(() => {
    fetchModels();
    fetchThekedars();
  }, [fetchModels, fetchThekedars]);

  useEffect(() => {
    fetchPlantMaterialsForBom(false);
  }, [fetchPlantMaterialsForBom]);

  // Fetch production log when date or plant changes
  useEffect(() => {
    fetchTodayLog(productionDate);
  }, [productionDate, activePlant]);

  // Admin-only helper: Add new Thekedar
  const handleAddNewThekedar = async (e) => {
    if (e) e.preventDefault();
    if (!isAdmin) {
      showToast('Permission denied. Only Admins can add Thekedars.', 'error');
      return;
    }
    const clean = newThekedarName.trim();
    if (!clean) {
      showToast('Please enter a contractor / Thekedar name', 'warning');
      return;
    }
    const plantToSave = targetThekedarPlant || DEFAULT_PLANT_ID;
    try {
      setSavingThekedar(true);
      const res = await fetch('/api/contractors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: clean, plant: plantToSave }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to add Thekedar');

      const updated = Array.from(new Set([...thekedars, clean]));
      setThekedars(updated);
      setSelectedThekedar(clean);
      setNewThekedarName('');
      showToast(`Added Thekedar for ${plantToSave}: ${clean}`, 'success');
    } catch (err) {
      console.error('Error adding Thekedar:', err);
      showToast(err.message || 'Error adding Thekedar', 'error');
    } finally {
      setSavingThekedar(false);
    }
  };

  // Admin-only helper: Remove Thekedar
  const handleRemoveThekedar = async (nameToRemove) => {
    if (!isAdmin) {
      showToast('Permission denied. Only Admins can remove Thekedars.', 'error');
      return;
    }
    const plantTarget = targetThekedarPlant || DEFAULT_PLANT_ID;
    if (!window.confirm(`Are you sure you want to remove "${nameToRemove}" from ${plantTarget} Thekedars?`)) {
      return;
    }
    try {
      setSavingThekedar(true);
      const res = await fetch(`/api/contractors?name=${encodeURIComponent(nameToRemove)}&plant=${encodeURIComponent(plantTarget)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to remove Thekedar');

      const updated = thekedars.filter((t) => t !== nameToRemove);
      setThekedars(updated);
      if (selectedThekedar === nameToRemove) {
        setSelectedThekedar(updated[0] || '');
      }
      showToast(`Removed Thekedar from ${plantTarget}: ${nameToRemove}`, 'success');
    } catch (err) {
      console.error('Error removing Thekedar:', err);
      showToast(err.message || 'Error removing Thekedar', 'error');
    } finally {
      setSavingThekedar(false);
    }
  };

  // Open Edit Modal for a row
  const handleOpenEditModal = (row) => {
    setEditingEntry(row);
    setEditModelId(row.model_id || '');
    setEditQuantity(row.quantity || '');
    setEditProductionDate(row.production_date || productionDate || getTodayIST());
    setEditThekedar(row.contractor_name || row.thekedar_name || (thekedars[0] || ''));
    setEditManpower(row.manpower || '');
    setEditRemarks(row.display_remarks || row.remarks || '');
  };

  // Submit Edit changes
  const handleSaveEdit = async (e) => {
    if (e) e.preventDefault();
    if (!editingEntry) return;

    const qty = parseInt(editQuantity, 10);
    if (isNaN(qty) || qty <= 0) {
      showToast('Quantity must be a positive number greater than 0', 'warning');
      return;
    }
    if (!editModelId) {
      showToast('Please select a cooler model', 'warning');
      return;
    }
    if (!editProductionDate) {
      showToast('Please select a production date', 'warning');
      return;
    }

    try {
      setSavingEdit(true);
      const res = await fetch('/api/production', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingEntry.id,
          model_id: editModelId,
          quantity: qty,
          production_date: editProductionDate,
          contractor_name: (editThekedar || '').trim(),
          manpower: editManpower !== '' && !isNaN(Number(editManpower)) ? parseInt(editManpower, 10) : null,
          remarks: (editRemarks || '').trim(),
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to update entry');
      }

      showToast(data.message || 'Production entry updated successfully', 'success');
      setEditingEntry(null);
      setSavingEdit(false);
      if (typeof window !== 'undefined') {
        try {
          Object.keys(sessionStorage).forEach((k) => {
            if (k.startsWith('jospo_dashboard_cache') || k.startsWith('jospo_cached_stock_')) {
              sessionStorage.removeItem(k);
            }
          });
        } catch (e) {}
      }
      fetchTodayLog(productionDate);
    } catch (err) {
      console.error('Error saving production edit:', err);
      showToast(err.message || 'Failed to update entry', 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  // Confirm and execute entry deletion
  const handleConfirmDelete = async () => {
    if (!deletingEntry) return;

    try {
      setDeleting(true);
      const res = await fetch(`/api/production?id=${encodeURIComponent(deletingEntry.id)}`, {
        method: 'DELETE',
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to delete entry');
      }

      showToast(data.message || 'Production entry deleted successfully', 'success');
      setDeletingEntry(null);
      setDeleting(false);
      if (typeof window !== 'undefined') {
        try {
          Object.keys(sessionStorage).forEach((k) => {
            if (k.startsWith('jospo_dashboard_cache') || k.startsWith('jospo_cached_stock_')) {
              sessionStorage.removeItem(k);
            }
          });
        } catch (e) {}
      }
      fetchTodayLog(productionDate);
    } catch (err) {
      console.error('Error deleting production entry:', err);
      showToast(err.message || 'Failed to delete entry', 'error');
    } finally {
      setDeleting(false);
    }
  };

  // Open Thekedar Production Sheet with an extra blank model row ("Add Missed Model" from edit modal)
  const handleOpenAddMissedModal = (thekedarName, manpowerVal, plantVal) => {
    const cleanTh = (thekedarName || 'General Assembly').trim();
    const targetPl = plantVal || entryPlant;
    const matchingGroup = groupedByThekedar.find(
      (g) =>
        (g.thekedar || 'General Assembly') === cleanTh &&
        (!g.plant || !targetPl || normalizePlant(g.plant) === normalizePlant(targetPl))
    );
    if (matchingGroup) {
      const existingRows = (matchingGroup.entries || []).map((entry) => ({
        id: entry.id,
        tempId: `row-${entry.id}-${Math.random().toString(36).substring(2, 6)}`,
        model_id: entry.model_id,
        quantity: entry.quantity,
      }));
      setThekedarSheetEdit({
        thekedar: matchingGroup.thekedar,
        plant: matchingGroup.plant || targetPl,
        manpower: matchingGroup.manpower ?? (manpowerVal || ''),
        remarks: matchingGroup.entries?.[0]?.display_remarks || matchingGroup.entries?.[0]?.remarks || '',
        date: productionDate,
        rows: [
          ...existingRows,
          { id: null, tempId: `new-${Date.now()}`, model_id: '', quantity: '' },
        ],
        deletedIds: [],
      });
      return;
    }
    setSelectedThekedar(cleanTh === 'General Assembly' ? '' : cleanTh);
    if (manpowerVal !== undefined && manpowerVal !== null) setManpower(String(manpowerVal));
    if (plantVal) setEntryPlant(plantVal);
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Open Thekedar Production Sheet Edit Modal
  const handleOpenThekedarBatchEdit = (category) => {
    const rows = (category.entries || []).map((entry) => ({
      id: entry.id, // existing DB id
      tempId: `row-${entry.id}-${Math.random().toString(36).substring(2, 6)}`,
      model_id: entry.model_id,
      quantity: entry.quantity,
    }));

    setThekedarSheetEdit({
      thekedar: category.thekedar,
      plant: category.plant || entryPlant,
      manpower: category.manpower !== null && category.manpower !== undefined ? category.manpower : '',
      remarks: category.entries[0]?.display_remarks || category.entries[0]?.remarks || '',
      date: productionDate,
      rows: rows.length > 0 ? rows : [{ id: null, tempId: `new-${Date.now()}`, model_id: '', quantity: '' }],
      deletedIds: [],
    });
  };

  // Add another model row inside Thekedar Sheet Edit Modal (just like when adding freshly)
  const handleAddSheetRow = () => {
    if (!thekedarSheetEdit) return;
    setThekedarSheetEdit((prev) => ({
      ...prev,
      rows: [
        ...prev.rows,
        {
          id: null,
          tempId: `new-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          model_id: '',
          quantity: '',
        },
      ],
    }));
  };

  // Remove row inside Thekedar Sheet Edit Modal
  const handleRemoveSheetRow = (tempId, existingDbId) => {
    if (!thekedarSheetEdit) return;
    if (thekedarSheetEdit.rows.length <= 1) {
      showToast('Sheet must have at least one cooler model.', 'warning');
      return;
    }
    setThekedarSheetEdit((prev) => ({
      ...prev,
      rows: prev.rows.filter((r) => r.tempId !== tempId),
      deletedIds: existingDbId ? [...prev.deletedIds, existingDbId] : prev.deletedIds,
    }));
  };

  // Change row field (model_id or quantity) inside Thekedar Sheet Edit Modal
  const handleSheetRowChange = (tempId, field, value) => {
    if (!thekedarSheetEdit) return;
    setThekedarSheetEdit((prev) => ({
      ...prev,
      rows: prev.rows.map((r) => (r.tempId === tempId ? { ...r, [field]: value } : r)),
    }));
  };

  // Save changes to Thekedar Production Sheet
  const handleSaveThekedarSheet = async (e) => {
    if (e) e.preventDefault();
    if (!thekedarSheetEdit) return;

    // Validate rows
    for (let i = 0; i < thekedarSheetEdit.rows.length; i++) {
      const row = thekedarSheetEdit.rows[i];
      if (!row.model_id) {
        showToast(`Row #${i + 1}: Please select a cooler model`, 'warning');
        return;
      }
      const q = parseInt(row.quantity, 10);
      if (isNaN(q) || q <= 0) {
        showToast(`Row #${i + 1}: Quantity must be greater than 0`, 'warning');
        return;
      }
    }

    try {
      setSavingSheetEdit(true);
      const res = await fetch('/api/production', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contractor_name: thekedarSheetEdit.thekedar,
          production_date: thekedarSheetEdit.date || productionDate,
          plant: thekedarSheetEdit.plant || entryPlant,
          manpower: thekedarSheetEdit.manpower !== '' && !isNaN(Number(thekedarSheetEdit.manpower))
            ? parseInt(thekedarSheetEdit.manpower, 10)
            : null,
          remarks: (thekedarSheetEdit.remarks || '').trim() || null,
          entries: thekedarSheetEdit.rows.map((r) => ({
            id: r.id || undefined,
            model_id: r.model_id,
            quantity: parseInt(r.quantity, 10),
          })),
          deleted_ids: thekedarSheetEdit.deletedIds,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to update production sheet');
      }

      showToast(data.message || `Production sheet for ${thekedarSheetEdit.thekedar} updated successfully!`, 'success');
      setThekedarSheetEdit(null);
      setSavingSheetEdit(false);
      if (typeof window !== 'undefined') {
        try {
          Object.keys(sessionStorage).forEach((k) => {
            if (k.startsWith('jospo_dashboard_cache') || k.startsWith('jospo_cached_stock_')) {
              sessionStorage.removeItem(k);
            }
          });
        } catch (e) {}
      }
      fetchTodayLog(productionDate);
    } catch (err) {
      console.error('Error saving Thekedar production sheet:', err);
      showToast(err.message || 'Failed to update production sheet', 'error');
    } finally {
      setSavingSheetEdit(false);
    }
  };

  // Row management
  const handleAddRow = () => {
    setRows((prev) => [
      ...prev,
      { id: `item-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`, model_id: '', quantity: '' },
    ]);
  };

  const handleRemoveRow = (idToRemove) => {
    if (rows.length <= 1) return;
    setRows((prev) => prev.filter((r) => r.id !== idToRemove));
  };

  const handleRowChange = (id, field, value) => {
    setRows((prev) =>
      prev.map((r) => (r.id === id ? { ...r, [field]: value } : r))
    );
  };

  // Helper to suggest a clean model code from model name
  const generateModelCodeFromName = (nameStr) => {
    if (!nameStr) return '';
    return nameStr
      .toUpperCase()
      .replace(/^JOSPO\s+/i, '')
      .replace(/[^A-Z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  };

  // Open the Add Model modal (can be triggered by button, empty state, or dropdown search)
  const handleOpenAddModelModal = useCallback((rowId = null, initialSearch = '', callback = null) => {
    setAddModelTargetRowId(rowId);
    setAddModelCallback(() => callback);
    const searchClean = (initialSearch || '').trim();
    setNewModelName(searchClean);
    if (searchClean) {
      const code = generateModelCodeFromName(searchClean);
      setNewModelCode(code);
      setNewModelQr(code ? `JOSPO-${code.replace(/[^A-Z0-9]/g, '')}` : '');
    } else {
      setNewModelCode('');
      setNewModelQr('');
    }
    setNewModelDesc('');
    setNewModelPlant(entryPlant || DEFAULT_PLANT_ID);
    setShowAddModelModal(true);
  }, [entryPlant]);

  // Submit new model creation
  const handleCreateNewModel = async (e) => {
    e.preventDefault();
    const cleanName = newModelName.trim();
    const cleanCode = newModelCode.trim().toUpperCase();
    const targetPlant = normalizePlant(entryPlant || DEFAULT_PLANT_ID);

    if (!cleanName) {
      showToast('Model Name is required', 'error');
      return;
    }
    if (!cleanCode) {
      showToast('Model Code is required', 'error');
      return;
    }

    try {
      setSavingNewModel(true);
      const qrData = newModelQr.trim() || `JOSPO-${cleanCode.replace(/[^A-Z0-9]/g, '')}`;

      const res = await fetch('/api/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: cleanName,
          code: cleanCode,
          description: newModelDesc.trim(),
          qr_data: qrData,
          manufacturing_plant: targetPlant,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to create new model');
      }

      showToast(`Model ${cleanCode} added successfully for ${targetPlant}!`, 'success');

      // Refresh models list so the new model is available in dropdowns
      await fetchModels();

      // If opened from a specific row, select this model in that row
      if (addModelTargetRowId) {
        handleRowChange(addModelTargetRowId, 'model_id', data.model.id);
      } else if (typeof addModelCallback === 'function') {
        addModelCallback(data.model.id);
      }

      setShowAddModelModal(false);
      setNewModelName('');
      setNewModelCode('');
      setNewModelDesc('');
      setNewModelQr('');
      setAddModelTargetRowId(null);
      setAddModelCallback(null);
    } catch (err) {
      console.error('Error creating model:', err);
      showToast(err.message || 'Could not create cooler model', 'error');
    } finally {
      setSavingNewModel(false);
    }
  };

  // Calculate total quantity across all valid rows
  const totalQuantity = useMemo(() => {
    return rows.reduce((sum, r) => {
      const q = parseFloat(r.quantity);
      if (isNaN(q) || q <= 0) return sum;
      if (isF37) {
        const m = models.find((item) => item.id === r.model_id);
        const rate = extractPadsPerSilli(m);
        return sum + Math.round(q * rate);
      }
      return sum + Math.round(q);
    }, 0);
  }, [rows, isF37, models]);

  // Calculate BOM auto-consumption preview for selected models & quantities
  const bomPreview = useMemo(() => {
    const byMat = new Map();
    for (const r of rows) {
      const q = parseFloat(r.quantity);
      if (!r.model_id || isNaN(q) || q <= 0) continue;
      const m = models.find((item) => item.id === r.model_id);
      if (!m) continue;
      const units = isF37 ? Math.round(q * extractPadsPerSilli(m)) : Math.round(q);
      if (units <= 0) continue;
      const bomList = Array.isArray(m.bom_items) && m.bom_items.length > 0 ? m.bom_items : extractModelBom(m);
      for (const b of bomList) {
        const need = Math.round(units * Number(b.qty_per_unit || 0));
        if (need <= 0) continue;
        byMat.set(b.material_id, (byMat.get(b.material_id) || 0) + need);
      }
    }
    return Array.from(byMat.entries()).map(([material_id, required]) => {
      const mat = plantMaterialMap[material_id];
      const available = mat ? Number(mat.current_stock || 0) : null;
      return {
        material_id,
        name: mat?.name || 'BOM Component',
        unit: mat?.unit || 'pcs',
        required,
        available,
        remaining: available !== null ? available - required : null,
      };
    });
  }, [rows, models, isF37, plantMaterialMap]);

  // Form submission
  const handleSubmitProduction = async (e) => {
    e.preventDefault();

    // Validation
    if (!productionDate) {
      showToast('Please select a production date.', 'warning');
      return;
    }

    const validEntries = [];
    const silliNotes = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row.model_id) {
        showToast(`Please choose a model for Row #${i + 1}`, 'warning');
        return;
      }
      const rawQty = parseFloat(row.quantity);
      if (isNaN(rawQty) || rawQty <= 0) {
        showToast(`${isF37 ? 'Silli quantity' : 'Quantity'} for Row #${i + 1} must be greater than 0`, 'warning');
        return;
      }

      let finalQty = Math.round(rawQty);
      if (isF37) {
        const m = models.find((item) => item.id === row.model_id);
        const rate = extractPadsPerSilli(m);
        finalQty = Math.round(rawQty * rate);
        silliNotes.push(`${m?.name || 'Silli'}: ${rawQty} silli × ${rate} = ${finalQty} pads`);
      }

      validEntries.push({
        model_id: row.model_id,
        quantity: finalQty,
        ...(row.serial_batch_token && row.serial_start && row.serial_end
          ? {
              serial_batch_token: String(row.serial_batch_token).trim().toUpperCase(),
              serial_start: parseInt(row.serial_start, 10),
              serial_end: parseInt(row.serial_end, 10),
            }
          : {}),
      });
    }

    if (validEntries.length === 0) {
      showToast('Please add at least one model entry.', 'warning');
      return;
    }

    const finalThekedar = isF37 ? 'General Assembly' : (selectedThekedar || '').trim();
    if (!isF37 && !finalThekedar) {
      showToast('Please select or add the Thekedar (Contractor) who assembled these units.', 'warning');
      return;
    }

    const combinedRemarks = isF37 && silliNotes.length > 0
      ? [remarks.trim(), `[Silli: ${silliNotes.join('; ')}]`].filter(Boolean).join(' ')
      : (remarks.trim() || null);

    try {
      setSubmitting(true);
      const res = await fetch('/api/production', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entries: validEntries,
          production_date: productionDate,
          contractor_name: finalThekedar,
          thekedar_name: finalThekedar,
          plant: normalizePlant(activePlant !== ALL_PLANTS_ID ? activePlant : entryPlant),
          manpower: !isF37 && manpower !== '' && !isNaN(Number(manpower)) ? parseInt(manpower, 10) : null,
          remarks: combinedRemarks,
        }),
      });

      const result = await res.json();
      if (!res.ok || !result.success) {
        throw new Error(result.error || 'Failed to submit production entries');
      }

      // Persist thekedar to list and localStorage if newly typed
      if (!isF37 && finalThekedar && !thekedars.includes(finalThekedar)) {
        const updated = Array.from(new Set([...thekedars, finalThekedar]));
        setThekedars(updated);
        try {
          if (typeof window !== 'undefined') {
            localStorage.setItem(`jospo_thekedars_${targetThekedarPlant}`, JSON.stringify(updated));
          }
        } catch (e) {}
      }

      // Optimistically prepend newly created entries into local log
      if (Array.isArray(result.entries) && result.entries.length > 0) {
        setLogEntries((prev) => [...result.entries, ...prev]);
      }

      const dedSummary =
        Array.isArray(result.bom_deductions) && result.bom_deductions.length > 0
          ? ` (BOM auto-deducted: ${result.bom_deductions.map((d) => `${d.quantity} ${d.unit} ${d.material_name}`).slice(0, 3).join(', ')})`
          : '';

      showToast(
        (isF37
          ? `Successfully logged ${totalQuantity} units across ${validEntries.length} silli model(s)!`
          : `Successfully logged ${totalQuantity} units under "${finalThekedar}" across ${validEntries.length} model(s)!`) + dedSummary,
        'success'
      );

      if (Array.isArray(result.bom_warnings) && result.bom_warnings.length > 0) {
        showToast(result.bom_warnings[0], 'warning');
      }

      fetchPlantMaterialsForBom(true);

      // Reset form rows & remarks & manpower immediately (keep selected Thekedar for rapid consecutive batch logging)
      setRows([{ id: `item-${Date.now()}`, model_id: '', quantity: '' }]);
      setRemarks('');
      setManpower('');
      setSubmitting(false);

      // Purge stale cross-page SWR caches so Dashboard & Stock show updated totals
      if (typeof window !== 'undefined') {
        try {
          Object.keys(sessionStorage).forEach((k) => {
            if (k.startsWith('jospo_dashboard_cache') || k.startsWith('jospo_cached_stock_')) {
              sessionStorage.removeItem(k);
            }
          });
        } catch (e) {}
      }

      // Refresh production log in background without blocking the UI
      fetchTodayLog(productionDate);
    } catch (err) {
      console.error('Production submission error:', err);
      showToast(err.message || 'Error recording production', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // Format log timestamp
  const formatTime = (isoString) => {
    if (!isoString) return '—';
    try {
      const date = new Date(isoString);
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return isoString;
    }
  };

  // Filtered log entries based on selected contractor filter
  const displayedLogEntries = useMemo(() => {
    if (!logThekedarFilter || logThekedarFilter === 'all') return logEntries;
    return logEntries.filter(
      (item) => (item.contractor_name || 'General / Unassigned').toLowerCase() === logThekedarFilter.toLowerCase()
    );
  }, [logEntries, logThekedarFilter]);

  // Calculate sum of log
  const logTotalUnits = useMemo(() => {
    return displayedLogEntries.reduce((sum, item) => sum + (item.quantity || 0), 0);
  }, [displayedLogEntries]);

  // Group log entries by Thekedar as Category
  const groupedByThekedar = useMemo(() => {
    const groups = {};
    for (const entry of displayedLogEntries) {
      const thekedar = entry.contractor_name || 'General Assembly';
      if (!groups[thekedar]) {
        groups[thekedar] = {
          thekedar,
          entries: [],
          totalUnits: 0,
          manpower: entry.manpower || null,
          plant: entry.plant || null,
        };
      }
      groups[thekedar].entries.push(entry);
      groups[thekedar].totalUnits += entry.quantity || 0;
      if (!groups[thekedar].manpower && entry.manpower) {
        groups[thekedar].manpower = entry.manpower;
      }
      if (!groups[thekedar].plant && entry.plant) {
        groups[thekedar].plant = entry.plant;
      }
    }
    return Object.values(groups);
  }, [displayedLogEntries]);

  return (
    <AppShell allowedRoles={['admin', 'production']}>
      <div className="space-y-6">
        {/* Page Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-gray-200 pb-5">
          <div>
            <div className="flex items-center space-x-2.5">
              <span className="text-2xl">🏭</span>
              <h1 className="text-2xl sm:text-3xl font-extrabold text-gray-900 tracking-tight">
                {activePlant === ALL_PLANTS_ID ? 'Production Entry (All Plants)' : `${activePlant} Production Entry`}
              </h1>
              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold ${
                activePlant === ALL_PLANTS_ID
                  ? 'bg-purple-100 text-purple-800 border border-purple-200'
                  : 'bg-indigo-100 text-indigo-800 border border-indigo-200'
              }`}>
                {activePlant === ALL_PLANTS_ID ? '🌐 All Plants' : `🏭 ${activePlant}`}
              </span>
            </div>
            <p className="mt-1 text-sm text-gray-500">
              {activePlant === ALL_PLANTS_ID
                ? 'Record manufactured cooler units under Thekedars across manufacturing facilities.'
                : `Record manufactured cooler units under Thekedars for ${activePlant} facility.`}
            </p>
          </div>

          <div className="flex items-center space-x-3 text-sm">
            <Link
              href="/reports?tab=production"
              className="bg-white hover:bg-gray-50 text-gray-700 font-semibold px-3 py-2 rounded-xl border border-gray-200 shadow-sm flex items-center space-x-1.5 transition-colors text-xs"
            >
              <span>{isF37 ? '📊' : '👷'}</span>
              <span>{isF37 ? 'Production Reports' : 'Thekedar Reports & Settlements'}</span>
              <span className="text-gray-400">→</span>
            </Link>

            <div className="bg-white px-3.5 py-2 rounded-xl border border-gray-200 shadow-sm flex items-center space-x-2">
              <span className="text-gray-400">📅</span>
              <span className="font-semibold text-gray-800">
                {new Date(productionDate + 'T00:00:00').toLocaleDateString(undefined, {
                  weekday: 'short',
                  year: 'numeric',
                  month: 'short',
                  day: 'numeric',
                })}
              </span>
            </div>
          </div>
        </div>

        {/* Two Sections: Left = Production Form, Right = Today's Log */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* LEFT SECTION: Production Form (5 cols on lg) */}
          <div className="lg:col-span-5 space-y-4">
            <div className="card shadow-sm border border-gray-200">
              <div className="flex items-center justify-between pb-3 mb-4 border-b border-gray-100">
                <h2 className="text-base font-bold text-gray-900 flex items-center space-x-2">
                  <span>Batch Production Form</span>
                  {activePlant !== ALL_PLANTS_ID && (
                    <span className="text-xs bg-indigo-50 text-indigo-700 font-bold px-2 py-0.5 rounded border border-indigo-200">
                      🏭 {activePlant}
                    </span>
                  )}
                </h2>
                <span className="text-xs bg-primary-50 text-primary-700 font-medium px-2 py-0.5 rounded-full border border-primary-200">
                  {rows.length} {rows.length === 1 ? 'Model' : 'Models'}
                </span>
              </div>

              <form onSubmit={handleSubmitProduction} className="space-y-5">
                {/* Plant Selector - ONLY shown in Owner Consolidated Mode (All Plants) */}
                {activePlant === ALL_PLANTS_ID && isOwner && (
                  <div>
                    <label className="label text-xs font-bold text-gray-700">
                      Manufacturing Plant <span className="text-red-500">*</span>
                    </label>
                    <div className="flex rounded-lg shadow-xs overflow-hidden border border-gray-300">
                      {PLANTS.map((p) => {
                        const isSelected = normalizePlant(entryPlant) === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => setEntryPlant(p.id)}
                            className={`flex-1 py-1.5 px-2 text-xs font-bold text-center transition-colors ${
                              isSelected
                                ? 'bg-primary-600 text-white shadow-xs'
                                : 'bg-white text-gray-700 hover:bg-gray-50'
                            }`}
                          >
                            {p.icon} {p.shortName}
                          </button>
                        );
                      })}
                    </div>
                    <span className="text-[11px] text-gray-400 mt-1 block">
                      Owner consolidated view: Choose plant to add inventory stock to.
                    </span>
                  </div>
                )}
                {/* Date Picker */}
                <div>
                  <label className="label">
                    Production Date <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="date"
                    value={productionDate}
                    max={getTodayStr()}
                    onChange={(e) => setProductionDate(e.target.value)}
                    className="input-field text-sm font-medium"
                    required
                  />
                  <span className="text-[11px] text-gray-400 mt-1 block">
                    Defaults to today. Can be adjusted for prior shift logging.
                  </span>
                </div>

                {/* Thekedar / Assembly Contractor Section (Hidden for F37) */}
                {!isF37 && (
                  <div className="p-3.5 bg-amber-50/70 rounded-xl border border-amber-200/90 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-bold text-amber-950 flex items-center space-x-1.5">
                        <span>👷 Thekedar (Assembly Contractor)</span>
                        <span className="text-red-500">*</span>
                      </label>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => setShowManageThekedarsModal(true)}
                          className="text-[11px] font-semibold text-primary-700 hover:text-primary-800 hover:underline flex items-center space-x-1 bg-white px-2 py-0.5 rounded border border-gray-300 shadow-sm"
                        >
                          <span>⚙️ Manage Thekedars (Admin)</span>
                        </button>
                      )}
                    </div>

                    <div className="space-y-2">
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                        <div className="sm:col-span-8">
                          <select
                            value={selectedThekedar}
                            onChange={(e) => setSelectedThekedar(e.target.value)}
                            className="input-field text-xs bg-white font-semibold text-gray-900 border-amber-300 focus:border-amber-500"
                            required
                          >
                            <option value="">-- Select Thekedar / Contractor --</option>
                            {thekedars.map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="sm:col-span-4">
                          <input
                            type="number"
                            min="1"
                            step="1"
                            placeholder="👥 Manpower"
                            value={manpower}
                            onChange={(e) => setManpower(e.target.value)}
                            className="input-field text-xs bg-white font-semibold text-gray-900 border-amber-300 focus:border-amber-500"
                            title="Number of workers / labors deployed by this Thekedar"
                          />
                        </div>
                      </div>

                      {/* Quick chips for easy 1-click select */}
                      {thekedars.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          <span className="text-[10px] text-gray-500 font-medium">Quick Select:</span>
                          {thekedars.slice(0, 5).map((t) => (
                            <button
                              key={t}
                              type="button"
                              onClick={() => setSelectedThekedar(t)}
                              className={`px-2 py-0.5 rounded text-[11px] font-medium border transition-colors ${
                                selectedThekedar === t
                                  ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
                                  : 'bg-white text-gray-700 border-amber-200 hover:border-amber-400 hover:bg-amber-50'
                              }`}
                            >
                              {t}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <p className="text-[11px] text-amber-800/80">
                      Production entries are categorized under this Thekedar along with deployed manpower for accounting.
                    </p>
                  </div>
                )}

                {/* Dynamic Model Rows */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="label mb-0">
                      {isF37 ? 'Silli Models & Quantities' : 'Models & Quantities'} ({manufacturableModels.length} manufacturable at {entryPlant}) <span className="text-red-500">*</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => handleOpenAddModelModal()}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-primary-700 bg-primary-50 border border-primary-200 px-2.5 py-1 rounded-lg hover:bg-primary-100 transition shadow-sm"
                    >
                      <span>➕</span>
                      <span>{isF37 ? 'Add Silli Model' : 'Add New Model'}</span>
                    </button>
                  </div>

                  {/* Empty Models Notice */}
                  {!loadingModels && manufacturableModels.length === 0 && (
                    <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                      <div className="flex items-center space-x-2">
                        <span>⚠️</span>
                        <span>No models are currently designated for assembly at <strong>{entryPlant}</strong>.</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleOpenAddModelModal()}
                          className="font-bold text-xs bg-amber-600 text-white px-3 py-1 rounded-lg hover:bg-amber-700 shadow-sm"
                        >
                          ➕ Add Model for {entryPlant}
                        </button>
                        <Link href="/models" className="font-bold text-amber-800 underline hover:text-amber-950">
                          Assign in Models →
                        </Link>
                      </div>
                    </div>
                  )}

                  {rows.map((row, index) => {
                    const selectedRowModel = isF37 ? models.find((m) => m.id === row.model_id) : null;
                    const rowPadsRate = isF37 ? extractPadsPerSilli(selectedRowModel) : 1;
                    const rowSilliNum = parseFloat(row.quantity);
                    const rowActualPads =
                      isF37 && !isNaN(rowSilliNum) && rowSilliNum > 0
                        ? Math.round(rowSilliNum * rowPadsRate)
                        : 0;

                    return (
                    <div
                      key={row.id}
                      className="p-3 bg-gray-50/70 rounded-xl border border-gray-200 space-y-1.5"
                    >
                    <div className="flex items-center gap-2">
                      {/* Searchable Model Dropdown */}
                      <div className="flex-1 min-w-0">
                        <SearchableSelect
                          options={manufacturableModels}
                          value={row.model_id}
                          onChange={(val) => handleRowChange(row.id, 'model_id', val)}
                          onAddNew={(search) => handleOpenAddModelModal(row.id, search)}
                          addNewLabel={isF37 ? 'Add Silli Model' : 'Add New Model'}
                          disabled={loadingModels}
                          placeholder={
                            loadingModels
                              ? 'Loading models...'
                              : manufacturableModels.length === 0
                              ? `No models for ${entryPlant} - Click to Add`
                              : `-- Select ${isF37 ? 'Silli' : entryPlant} Model (${manufacturableModels.length} available) --`
                          }
                          required
                        />
                      </div>

                      {/* Quantity / Silli input */}
                      <div className="w-24 flex-shrink-0">
                        <input
                          type="number"
                          min={isF37 ? '0.5' : '1'}
                          step={isF37 ? '0.5' : '1'}
                          placeholder={isF37 ? 'Silli' : 'Qty'}
                          value={row.quantity}
                          onChange={(e) =>
                            handleRowChange(row.id, 'quantity', e.target.value)
                          }
                          className="input-field text-xs text-center font-bold font-mono bg-white"
                          required
                        />
                      </div>

                      {/* Remove Button */}
                      <button
                        type="button"
                        onClick={() => handleRemoveRow(row.id)}
                        disabled={rows.length <= 1}
                        className={`p-2 rounded-lg text-gray-400 hover:text-rose-600 hover:bg-rose-50 transition-colors ${
                          rows.length <= 1 ? 'opacity-30 cursor-not-allowed' : ''
                        }`}
                        title="Remove this row"
                      >
                        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth="2"
                            d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                          />
                        </svg>
                      </button>
                    </div>
                    {!isF37 && row.model_id && (
                      <div className="pt-1">
                        {!row.showSerialTag ? (
                          <button
                            type="button"
                            onClick={() => handleRowChange(row.id, 'showSerialTag', true)}
                            className="text-[11px] font-semibold text-indigo-700 hover:underline"
                          >
                            🏷️ Tag Printed QR Batch / Serial Range (Optional)
                          </button>
                        ) : (
                          <div className="p-2 rounded-lg bg-indigo-50/70 border border-indigo-200 space-y-1.5">
                            <div className="flex items-center justify-between text-[10px] font-bold text-indigo-900">
                              <span>🏷️ Link Printed QR Serials to This Thekedar</span>
                              <button
                                type="button"
                                onClick={() => {
                                  handleRowChange(row.id, 'showSerialTag', false);
                                  handleRowChange(row.id, 'serial_batch_token', '');
                                  handleRowChange(row.id, 'serial_start', '');
                                  handleRowChange(row.id, 'serial_end', '');
                                }}
                                className="text-gray-500 hover:text-red-600"
                              >
                                ✕ Clear
                              </button>
                            </div>
                            <div className="grid grid-cols-3 gap-1.5">
                              <input
                                type="text"
                                placeholder="Batch (261217-ABCD)"
                                value={row.serial_batch_token || ''}
                                onChange={(e) =>
                                  handleRowChange(row.id, 'serial_batch_token', e.target.value.toUpperCase())
                                }
                                className="input-field text-[11px] py-1 font-mono bg-white"
                              />
                              <input
                                type="number"
                                min="1"
                                placeholder="Start # (1)"
                                value={row.serial_start || ''}
                                onChange={(e) => handleRowChange(row.id, 'serial_start', e.target.value)}
                                className="input-field text-[11px] py-1 font-mono bg-white"
                              />
                              <input
                                type="number"
                                min="1"
                                placeholder="End # (50)"
                                value={row.serial_end || ''}
                                onChange={(e) => handleRowChange(row.id, 'serial_end', e.target.value)}
                                className="input-field text-[11px] py-1 font-mono bg-white"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                    {isF37 && selectedRowModel && (
                      <div className="flex items-center justify-between text-[11px] px-1">
                        <span className="text-gray-500">
                          Rate: <strong className="font-mono text-gray-800">{rowPadsRate} pads / silli</strong>
                        </span>
                        {rowActualPads > 0 && (
                          <span className="font-mono font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                            Actual Output: +{rowActualPads.toLocaleString()} pads
                          </span>
                        )}
                      </div>
                    )}
                    </div>
                    );
                  })}

                  {/* Add Another Model Button */}
                  <button
                    type="button"
                    onClick={handleAddRow}
                    className="w-full py-2 px-3 border border-dashed border-gray-300 rounded-xl text-xs font-semibold text-primary-600 hover:bg-primary-50/50 hover:border-primary-300 transition-colors flex items-center justify-center space-x-1"
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 4v16m8-8H4" />
                    </svg>
                    <span>Add Another Model</span>
                  </button>
                </div>

                {/* Optional Remarks */}
                <div>
                  <label className="label">Remarks / Shift Notes (Optional)</label>
                  <textarea
                    rows={2}
                    value={remarks}
                    onChange={(e) => setRemarks(e.target.value)}
                    placeholder="e.g. Shift 1 production, quality inspected by Supervisor"
                    className="input-field text-xs"
                  />
                </div>

                {/* Total Quantity Card */}
                <div className="bg-gradient-to-r from-primary-50 to-indigo-50/40 p-4 rounded-xl border border-primary-100 flex items-center justify-between">
                  <div>
                    <span className="text-xs uppercase font-bold tracking-wider text-primary-700">
                      Total Production
                    </span>
                    <p className="text-[11px] text-gray-500">
                      Cumulative units to be added into stock
                    </p>
                  </div>
                  <div className="text-right">
                    <span className="text-3xl font-extrabold text-primary-700 font-mono">
                      {totalQuantity.toLocaleString()}
                    </span>
                    <span className="text-xs font-medium text-gray-500 ml-1">units</span>
                  </div>
                </div>

                {/* BOM Auto-Backflush Preview */}
                {bomPreview.length > 0 && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-amber-900">
                        🧩 BOM Auto-Backflush (Components Will Deduct)
                      </span>
                      <Link
                        href="/raw-material"
                        className="text-[11px] font-bold text-amber-800 underline hover:text-amber-950"
                      >
                        Add Material Bill →
                      </Link>
                    </div>
                    <div className="space-y-1">
                      {bomPreview.map((bp) => (
                        <div
                          key={bp.material_id}
                          className="flex items-center justify-between text-xs bg-white/80 rounded-lg px-2.5 py-1.5 border border-amber-100"
                        >
                          <span className="font-semibold text-gray-800 truncate pr-2">{bp.name}</span>
                          <div className="flex items-center gap-2 shrink-0 font-mono">
                            <span className="font-bold text-amber-800">
                              -{bp.required} {bp.unit}
                            </span>
                            {bp.available !== null && (
                              <span
                                className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                  bp.remaining < 0
                                    ? 'bg-red-100 text-red-700'
                                    : 'bg-emerald-100 text-emerald-700'
                                }`}
                              >
                                {bp.remaining < 0 ? `Short ${Math.abs(bp.remaining)}` : `Left ${bp.remaining}`}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Submit Button */}
                <button
                  type="submit"
                  disabled={submitting || totalQuantity <= 0}
                  className="btn-primary w-full py-3 inline-flex items-center justify-center space-x-2 text-sm shadow-md"
                >
                  {submitting ? (
                    <>
                      <svg
                        className="animate-spin -ml-1 mr-2 h-4 w-4 text-white"
                        fill="none"
                        viewBox="0 0 24 24"
                      >
                        <circle
                          className="opacity-25"
                          cx="12"
                          cy="12"
                          r="10"
                          stroke="currentColor"
                          strokeWidth="4"
                        />
                        <path
                          className="opacity-75"
                          fill="currentColor"
                          d="M4 12a8 8 0 018-8v8H4z"
                        />
                      </svg>
                      <span>Recording Production...</span>
                    </>
                  ) : (
                    <>
                      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth="2"
                          d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
                        />
                      </svg>
                      <span>Submit Production Entry</span>
                    </>
                  )}
                </button>
              </form>
            </div>
          </div>

          {/* RIGHT SECTION: Today's Production Log (7 cols on lg) */}
          <div className="lg:col-span-7 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-white p-4 rounded-xl border border-gray-200 shadow-sm">
              <div>
                <h2 className="text-base font-bold text-gray-900 flex items-center space-x-2">
                  <span>Production Log</span>
                  <span className="text-xs font-normal text-gray-500">
                    ({productionDate === getTodayStr() ? "Today's Entries" : productionDate})
                  </span>
                </h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  Real-time log of manufactured models recorded for this date.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {!isF37 && thekedars.length > 0 && (
                  <div className="flex items-center space-x-1.5">
                    <span className="text-xs text-gray-500 font-medium">Thekedar:</span>
                    <select
                      value={logThekedarFilter}
                      onChange={(e) => setLogThekedarFilter(e.target.value)}
                      className="text-xs border border-gray-300 rounded-lg px-2.5 py-1.5 bg-gray-50 text-gray-800 font-semibold focus:ring-1 focus:ring-primary-500"
                    >
                      <option value="all">All Thekedars ({logEntries.length})</option>
                      {thekedars.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  {logTotalUnits.toLocaleString()} {isF37 ? 'pads' : 'units'} produced
                </span>

                <button
                  type="button"
                  onClick={() => fetchTodayLog(productionDate)}
                  disabled={loadingLog}
                  className="btn-secondary text-xs py-1.5 px-2.5 inline-flex items-center space-x-1"
                  title="Refresh Log"
                >
                  <svg
                    className={`w-3.5 h-3.5 ${loadingLog ? 'animate-spin' : ''}`}
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2"
                      d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                    />
                  </svg>
                  <span>Refresh</span>
                </button>
              </div>
            </div>

            {/* Log Table / List - 100% width with ZERO horizontal scroll */}
            {loadingLog ? (
              <div className="card py-16 flex justify-center">
                <LoadingSpinner message="Fetching daily production log..." size="md" />
              </div>
            ) : displayedLogEntries.length === 0 ? (
              <div className="card py-12 text-center text-gray-500 bg-white border border-gray-200 rounded-xl">
                <div className="flex flex-col items-center justify-center space-y-2">
                  <span className="text-3xl">📦</span>
                  <p className="font-semibold text-gray-700">
                    {logThekedarFilter !== 'all'
                      ? `No production entries found for Thekedar "${logThekedarFilter}" on ${productionDate}.`
                      : `No production entries recorded for ${productionDate} yet.`}
                  </p>
                  <p className="text-xs text-gray-400">
                    Use the batch form on the left to record manufactured units.
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {groupedByThekedar.map((category) => (
                  <div
                    key={category.thekedar}
                    className="rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden"
                  >
                    {/* Thekedar Category Header (Hidden for F37) */}
                    {!isF37 && (
                      <div className="bg-gradient-to-r from-amber-500/10 via-amber-100/40 to-transparent p-3 sm:px-4 sm:py-3 border-b border-amber-200/70 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                        <div className="flex items-center space-x-2.5">
                          <div className="w-8 h-8 rounded-lg bg-amber-100 text-amber-800 flex items-center justify-center text-base font-bold shadow-sm border border-amber-200">
                            👷
                          </div>
                          <div>
                            <div className="flex items-center space-x-2.5 flex-wrap gap-y-1">
                              <h3 className="text-sm font-extrabold text-amber-950 flex items-center space-x-2">
                                <span>{category.thekedar}</span>
                                <span className="text-[10px] bg-amber-100 text-amber-900 font-bold px-2 py-0.5 rounded-full border border-amber-300">
                                  {category.entries.length} {category.entries.length === 1 ? 'model' : 'models'}
                                </span>
                              </h3>

                              {/* Edit Sheet button: Admin/Owner always, Production staff only if sheet contains their own today's entries */}
                              {(isAdmin ||
                                (category.entries || []).some(
                                  (r) => isEntryFromToday(r) && (!r.employee_id || r.employee_id === employee?.id)
                                )) && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenThekedarBatchEdit(category)}
                                  className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white shadow-sm transition-colors border border-amber-700/20 active:scale-95"
                                  title={`Edit production sheet for ${category.thekedar} (change quantities, remove or add models)`}
                                >
                                  <span>✏️</span>
                                  <span>Edit Sheet</span>
                                </button>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center space-x-2 text-xs">
                          {category.manpower && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-lg text-xs font-semibold bg-white text-indigo-800 border border-indigo-200 shadow-sm">
                              👥 {category.manpower} {category.manpower === 1 ? 'worker' : 'workers'}
                            </span>
                          )}
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-lg text-xs font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-200 shadow-sm">
                            +{category.totalUnits.toLocaleString()} units
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Desktop & Tablet Table */}
                    <div className="hidden sm:block overflow-x-auto">
                      <table className="w-full table-fixed divide-y divide-gray-100 text-xs">
                        <thead>
                          <tr className="bg-gray-50/80 text-gray-500 font-semibold uppercase tracking-wider text-[10px]">
                            <th scope="col" className="px-3 py-2 text-left w-20">Time</th>
                            {activePlant === ALL_PLANTS_ID && (
                              <th scope="col" className="px-3 py-2 text-left w-20">Plant</th>
                            )}
                            <th scope="col" className="px-3 py-2 text-left">{isF37 ? 'Silli Model' : 'Cooler Model'}</th>
                            {!isF37 && (
                              <th scope="col" className="px-3 py-2 text-center w-20">Manpower</th>
                            )}
                            <th scope="col" className="px-3 py-2 text-right w-24">{isF37 ? 'Pads / Silli' : 'Quantity'}</th>
                            <th scope="col" className="px-3 py-2 text-right w-36">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100 bg-white">
                          {category.entries.map((row, idx) => {
                            const isToday = isEntryFromToday(row);
                            const isAuthor = !row.employee_id || row.employee_id === employee?.id;
                            const canModify = isAdmin || (isToday && isAuthor);
                            const matchedModel = isF37 ? models.find((m) => m.id === row.model_id) : null;
                            const rowRate = isF37 ? extractPadsPerSilli(matchedModel) : 1;
                            const rowSilliCount = isF37 ? Number((Number(row.quantity || 0) / rowRate).toFixed(2)) : 0;
                            const cleanNote = (row.display_remarks ?? row.remarks ?? '')
                              .replace(/\[(?:Plant|Manpower|Thekedar|Silli):[^\]]*\]/gi, '')
                              .trim();

                            return (
                              <tr key={row.id || idx} className="hover:bg-gray-50/60 transition-colors">
                                {/* Time & Staff */}
                                <td className="px-3 py-2.5 whitespace-nowrap">
                                  <span className="font-mono text-gray-700 font-bold block">
                                    {formatTime(row.created_at)}
                                  </span>
                                  <span className="text-[10px] text-gray-400 block truncate" title={row.employee_name}>
                                    {row.employee_name || 'Staff'}
                                  </span>
                                </td>

                                {/* Plant Badge (When viewing all plants) */}
                                {activePlant === ALL_PLANTS_ID && (
                                  <td className="px-3 py-2.5 whitespace-nowrap">
                                    <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-gray-100 text-gray-800 border border-gray-200">
                                      🏭 {normalizePlant(row.plant)}
                                    </span>
                                  </td>
                                )}

                                {/* Cooler / Silli Model & Remarks */}
                                <td className="px-3 py-2.5 overflow-hidden">
                                  <div className="flex items-center space-x-1.5 min-w-0">
                                    {!isF37 && (
                                      <span className="font-mono font-bold text-xs text-primary-700 bg-primary-50 px-1.5 py-0.5 rounded border border-primary-100 flex-shrink-0">
                                        {row.model_code}
                                      </span>
                                    )}
                                    <span className="text-xs font-semibold text-gray-900 truncate" title={row.model_name}>
                                      {row.model_name}
                                    </span>
                                  </div>
                                  {cleanNote && (
                                    <p className="text-[10px] text-gray-400 mt-0.5 italic truncate" title={cleanNote}>
                                      Note: {cleanNote}
                                    </p>
                                  )}
                                </td>

                                {/* Manpower (Hidden for F37) */}
                                {!isF37 && (
                                  <td className="px-3 py-2.5 text-center whitespace-nowrap">
                                    {row.manpower ? (
                                      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium bg-indigo-50 text-indigo-700 border border-indigo-200">
                                        👥 {row.manpower}
                                      </span>
                                    ) : (
                                      <span className="text-gray-300 text-xs">—</span>
                                    )}
                                  </td>
                                )}

                                {/* Quantity */}
                                <td className="px-3 py-2.5 text-right whitespace-nowrap">
                                  <div className="flex flex-col items-end gap-0.5">
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-extrabold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                      +{Number(row.quantity).toLocaleString()} {isF37 ? 'pads' : ''}
                                    </span>
                                    {isF37 && (
                                      <span className="text-[10px] font-bold text-amber-800 bg-amber-50 px-1.5 py-0.2 rounded border border-amber-200">
                                        {rowSilliCount} silli
                                      </span>
                                    )}
                                  </div>
                                </td>

                                {/* Actions (Always visible without clipping) */}
                                <td className="px-3 py-2.5 text-right whitespace-nowrap">
                                  {canModify ? (
                                    <div className="flex items-center justify-end gap-1.5">
                                      {isF37 && (
                                        <button
                                          type="button"
                                          onClick={() => handleOpenEditModal(row)}
                                          className="px-2 py-1 bg-indigo-50 text-indigo-700 hover:text-indigo-900 hover:bg-indigo-100 rounded transition-colors text-xs font-bold inline-flex items-center space-x-1 border border-indigo-200 shadow-sm"
                                          title="Edit entry (model, quantity, date)"
                                        >
                                          <span>✏️</span>
                                          <span>Edit</span>
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => setDeletingEntry(row)}
                                        className="px-2 py-1 bg-red-50 text-red-700 hover:text-red-900 hover:bg-red-100 rounded transition-colors text-xs font-bold inline-flex items-center space-x-1 border border-red-200 shadow-sm"
                                        title="Delete entry and deduct from stock"
                                      >
                                        <span>🗑️</span>
                                        <span>Delete</span>
                                      </button>
                                    </div>
                                  ) : (
                                    <span
                                      className="inline-flex items-center space-x-1 text-[10px] text-gray-400 bg-gray-50 px-1.5 py-0.5 rounded border border-gray-200"
                                      title={!isToday ? 'Locked: Past date entries cannot be edited/deleted' : 'Locked: Only author can edit/delete'}
                                    >
                                      <span>🔒</span>
                                      <span>Locked</span>
                                    </span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile Cards */}
                    <div className="block sm:hidden divide-y divide-gray-100">
                      {category.entries.map((row, idx) => {
                        const isToday = isEntryFromToday(row);
                        const isAuthor = !row.employee_id || row.employee_id === employee?.id;
                        const canModify = isAdmin || (isToday && isAuthor);
                        const matchedModel = isF37 ? models.find((m) => m.id === row.model_id) : null;
                        const rowRate = isF37 ? extractPadsPerSilli(matchedModel) : 1;
                        const rowSilliCount = isF37 ? Number((Number(row.quantity || 0) / rowRate).toFixed(2)) : 0;
                        const cleanNote = (row.display_remarks ?? row.remarks ?? '')
                          .replace(/\[(?:Plant|Manpower|Thekedar|Silli):[^\]]*\]/gi, '')
                          .trim();

                        return (
                          <div key={row.id || idx} className="p-3 hover:bg-gray-50/60 transition-colors space-y-2">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center space-x-1.5 flex-wrap gap-y-1">
                                  {!isF37 && (
                                    <span className="font-mono font-bold text-xs text-primary-700 bg-primary-50 px-1.5 py-0.5 rounded border border-primary-100">
                                      {row.model_code}
                                    </span>
                                  )}
                                  <span className="text-xs font-semibold text-gray-900 truncate">
                                    {row.model_name}
                                  </span>
                                </div>
                                <div className="flex items-center space-x-2 text-[11px] text-gray-500 mt-1 flex-wrap">
                                  <span>{formatTime(row.created_at)}</span>
                                  <span>•</span>
                                  <span>{row.employee_name || 'Staff'}</span>
                                  {activePlant === ALL_PLANTS_ID && (
                                    <>
                                      <span>•</span>
                                      <span className="font-bold text-gray-700 bg-gray-100 px-1 py-0.2 rounded">
                                        🏭 {normalizePlant(row.plant)}
                                      </span>
                                    </>
                                  )}
                                  {!isF37 && row.manpower && (
                                    <>
                                      <span>•</span>
                                      <span className="text-indigo-700 font-medium">👥 {row.manpower} workers</span>
                                    </>
                                  )}
                                  {isF37 && (
                                    <>
                                      <span>•</span>
                                      <span className="text-amber-800 font-bold">{rowSilliCount} silli</span>
                                    </>
                                  )}
                                </div>
                                {cleanNote && (
                                  <p className="text-[10px] text-gray-400 mt-1 italic truncate">
                                    Note: {cleanNote}
                                  </p>
                                )}
                              </div>

                              <div className="flex flex-col items-end space-y-1.5 flex-shrink-0">
                                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">
                                  +{Number(row.quantity).toLocaleString()} {isF37 ? 'pads' : 'units'}
                                </span>

                                {canModify ? (
                                  <div className="flex items-center gap-1.5">
                                    {isF37 && (
                                      <button
                                        type="button"
                                        onClick={() => handleOpenEditModal(row)}
                                        className="px-2 py-0.5 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 rounded border border-indigo-200 text-xs font-bold flex items-center space-x-1"
                                        title="Edit entry"
                                      >
                                        <span>✏️</span>
                                        <span>Edit</span>
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => setDeletingEntry(row)}
                                      className="px-2 py-0.5 bg-red-50 text-red-700 hover:bg-red-100 rounded border border-red-200 text-xs font-bold flex items-center space-x-1"
                                      title="Delete entry"
                                    >
                                      <span>🗑️</span>
                                      <span>Delete</span>
                                    </button>
                                  </div>
                                ) : (
                                  <span className="text-[10px] text-gray-400 bg-gray-50 px-1.5 py-0.5 rounded border">
                                    🔒 Locked
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* ADMIN ONLY: Manage Thekedars Modal */}
        {isAdmin && showManageThekedarsModal && (
          <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl space-y-5 animate-scaleUp">
              <div className="flex items-center justify-between border-b border-gray-100 pb-3">
                <div className="flex items-center space-x-2">
                  <span className="text-2xl">👷</span>
                  <div>
                    <h3 className="text-base font-bold text-gray-900 flex items-center space-x-2">
                      <span>Manage {targetThekedarPlant} Thekedars</span>
                      <span className="text-[10px] bg-purple-100 text-purple-800 font-bold px-2 py-0.5 rounded-full uppercase">
                        Admin Only
                      </span>
                    </h3>
                    <p className="text-xs text-gray-500">
                      Add new contractors or remove existing ones for the {targetThekedarPlant} plant.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowManageThekedarsModal(false)}
                  className="text-gray-400 hover:text-gray-600 p-1 text-base font-bold"
                >
                  ✕
                </button>
              </div>

              {/* Form: Add New Contractor */}
              <form onSubmit={handleAddNewThekedar} className="space-y-2 p-3.5 bg-gray-50 rounded-xl border border-gray-200">
                <label className="text-xs font-bold text-gray-700 block">
                  Add New Thekedar Name ({targetThekedarPlant}):
                </label>
                <div className="flex items-center space-x-2">
                  <input
                    type="text"
                    value={newThekedarName}
                    onChange={(e) => setNewThekedarName(e.target.value)}
                    placeholder="e.g. Raju Thekedar"
                    className="input-field text-xs bg-white font-medium flex-1"
                    disabled={savingThekedar}
                  />
                  <button
                    type="submit"
                    disabled={savingThekedar || !newThekedarName.trim()}
                    className="btn-primary text-xs py-2 px-3 inline-flex items-center space-x-1 shadow-sm font-bold whitespace-nowrap"
                  >
                    <span>+ Add</span>
                  </button>
                </div>
              </form>

              {/* List of Current Thekedars with Remove buttons */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-gray-700 uppercase tracking-wider">
                    {targetThekedarPlant} Thekedars ({thekedars.length})
                  </span>
                  <span className="text-[11px] text-gray-400">Click remove to delete</span>
                </div>

                <div className="max-h-60 overflow-y-auto space-y-1.5 pr-1 divide-y divide-gray-100 border border-gray-200 rounded-xl p-2 bg-white">
                  {thekedars.length === 0 ? (
                    <p className="text-xs text-gray-400 text-center py-4">No Thekedars registered.</p>
                  ) : (
                    thekedars.map((t) => (
                      <div key={t} className="flex items-center justify-between py-2 px-2 hover:bg-gray-50 rounded-lg group">
                        <div className="flex items-center space-x-2 text-xs font-semibold text-gray-800">
                          <span>👷</span>
                          <span>{t}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveThekedar(t)}
                          disabled={savingThekedar}
                          className="text-xs text-red-600 hover:text-red-800 hover:bg-red-50 px-2 py-1 rounded transition-colors font-medium flex items-center space-x-1 border border-red-200"
                          title={`Remove ${t}`}
                        >
                          <span>🗑️</span>
                          <span>Remove</span>
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-gray-100">
                <Link
                  href="/admin"
                  className="text-xs font-semibold text-primary-700 hover:underline"
                >
                  Open Admin Console →
                </Link>
                <button
                  type="button"
                  onClick={() => setShowManageThekedarsModal(false)}
                  className="btn-secondary text-xs py-2 px-4"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        )}

        {/* EDIT PRODUCTION ENTRY MODAL */}
        {editingEntry && (
          <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl space-y-4 animate-scaleUp">
              <div className="flex items-center justify-between border-b border-gray-100 pb-3">
                <div className="flex items-center space-x-2">
                  <span className="text-xl">✏️</span>
                  <div>
                    <h3 className="text-base font-bold text-gray-900">
                      Edit Production Entry
                    </h3>
                    <p className="text-xs text-gray-500">
                      Logged on {editingEntry.production_date} by {editingEntry.employee_name || 'You'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingEntry(null)}
                  disabled={savingEdit}
                  className="text-gray-400 hover:text-gray-600 p-1 text-base font-bold"
                >
                  ✕
                </button>
              </div>

              <form onSubmit={handleSaveEdit} className="space-y-4">
                {/* Model Selection */}
                <div>
                  <label className="text-xs font-bold text-gray-700 block mb-1">
                    Cooler Model <span className="text-red-500">*</span>
                  </label>
                  <SearchableSelect
                    options={(models || []).filter((m) =>
                      isModelManufacturableAtPlant(m, normalizePlant(editingEntry.plant || entryPlant))
                    )}
                    value={editModelId}
                    onChange={(val) => setEditModelId(val)}
                    onAddNew={(search) => handleOpenAddModelModal(null, search, (newId) => setEditModelId(newId))}
                    addNewLabel="Add New Model"
                    placeholder="-- Select or Search Model --"
                    required
                  />
                </div>

                {/* Quantity & Manpower */}
                <div className={`grid grid-cols-1 ${isF37 ? '' : 'sm:grid-cols-2'} gap-3`}>
                  <div>
                    <label className="text-xs font-bold text-gray-700 block mb-1">
                      {isF37 ? 'Actual Pads Quantity' : 'Quantity (Units Manufactured)'} <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={editQuantity}
                      onChange={(e) => setEditQuantity(e.target.value)}
                      className="input-field text-sm font-bold font-mono bg-white"
                      placeholder="e.g. 50"
                      required
                    />
                  </div>
                  {!isF37 && (
                    <div>
                      <label className="text-xs font-bold text-gray-700 block mb-1">
                        👥 Manpower (Workers)
                      </label>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        value={editManpower}
                        onChange={(e) => setEditManpower(e.target.value)}
                        className="input-field text-sm font-bold font-mono bg-white"
                        placeholder="e.g. 8"
                      />
                    </div>
                  )}
                </div>
                <span className="text-[11px] text-gray-400 -mt-2 block">
                  Current stock balance will automatically adjust to reflect the new count.
                </span>

                {/* Production Date & Thekedar (Contractor) */}
                <div className={`grid grid-cols-1 ${isF37 ? '' : 'sm:grid-cols-2'} gap-3`}>
                  <div>
                    <label className="text-xs font-bold text-gray-700 block mb-1">
                      📅 Production Date <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="date"
                      value={editProductionDate}
                      onChange={(e) => setEditProductionDate(e.target.value)}
                      className="input-field text-xs bg-white font-semibold text-gray-900"
                      required
                    />
                  </div>
                  {!isF37 && (
                    <div>
                      <label className="text-xs font-bold text-gray-700 block mb-1">
                        Thekedar (Assembly Contractor) <span className="text-red-500">*</span>
                      </label>
                      <select
                        value={editThekedar}
                        onChange={(e) => setEditThekedar(e.target.value)}
                        className="input-field text-xs bg-white font-semibold text-gray-900"
                        required
                      >
                        <option value="">-- Select Thekedar --</option>
                        {thekedars.map((t) => (
                          <option key={t} value={t}>
                            👷 {t}
                          </option>
                        ))}
                        {!thekedars.includes(editThekedar) && editThekedar && (
                          <option value={editThekedar}>👷 {editThekedar}</option>
                        )}
                      </select>
                    </div>
                  )}
                </div>

                {/* Remarks */}
                <div>
                  <label className="text-xs font-bold text-gray-700 block mb-1">
                    Shift Notes / Remarks
                  </label>
                  <textarea
                    rows={2}
                    value={editRemarks}
                    onChange={(e) => setEditRemarks(e.target.value)}
                    placeholder="Optional remarks"
                    className="input-field text-xs"
                  />
                </div>

                {/* Missed another model hint & quick button (Hidden for F37) */}
                {!isF37 && (
                  <div className="p-3 bg-amber-50/80 rounded-xl border border-amber-200 text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                    <div>
                      <p className="font-bold text-amber-950 flex items-center space-x-1">
                        <span>💡</span>
                        <span>Missed adding another model for {editThekedar || 'this Thekedar'}?</span>
                      </p>
                      <p className="text-[11px] text-amber-800 mt-0.5">
                        You can add any additional cooler models manufactured by this Thekedar.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const th = editThekedar;
                        const mp = editManpower;
                        const pl = editingEntry?.plant || entryPlant;
                        setEditingEntry(null);
                        handleOpenAddMissedModal(th, mp, pl);
                      }}
                      className="inline-flex items-center justify-center space-x-1 px-3 py-1.5 rounded-lg text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white shadow-sm transition-colors whitespace-nowrap active:scale-95"
                    >
                      <span>➕</span>
                      <span>Add Missed Model</span>
                    </button>
                  </div>
                )}

                <div className="flex items-center justify-end space-x-2 pt-3 border-t border-gray-100">
                  <button
                    type="button"
                    onClick={() => setEditingEntry(null)}
                    disabled={savingEdit}
                    className="btn-secondary text-xs py-2 px-3"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingEdit || !editQuantity || parseInt(editQuantity, 10) <= 0 || !editModelId}
                    className="btn-primary text-xs py-2 px-4 shadow-sm font-bold inline-flex items-center space-x-1.5"
                  >
                    {savingEdit ? (
                      <>
                        <svg className="animate-spin h-3.5 w-3.5 text-white" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                        </svg>
                        <span>Saving...</span>
                      </>
                    ) : (
                      <span>Save Changes</span>
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* DELETE CONFIRMATION MODAL */}
        {deletingEntry && (
          <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4 animate-scaleUp border-t-4 border-red-500">
              <div className="flex items-center justify-between border-b border-gray-100 pb-3">
                <div className="flex items-center space-x-2 text-red-600">
                  <span className="text-2xl">⚠️</span>
                  <h3 className="text-base font-bold text-gray-900">
                    Delete Production Entry?
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setDeletingEntry(null)}
                  disabled={deleting}
                  className="text-gray-400 hover:text-gray-600 p-1 text-base font-bold"
                >
                  ✕
                </button>
              </div>

              <div className="p-3.5 bg-red-50/60 rounded-xl text-xs space-y-1.5 border border-red-100">
                <div className="flex justify-between">
                  <span className="text-gray-500">Model:</span>
                  <span className="font-bold text-gray-900">
                    {deletingEntry.model_code} - {deletingEntry.model_name}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Quantity to Deduct:</span>
                  <span className="font-extrabold text-red-600">
                    -{deletingEntry.quantity} units
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Thekedar:</span>
                  <span className="font-semibold text-amber-800">
                    {deletingEntry.contractor_name || 'General Assembly'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Date:</span>
                  <span className="font-medium text-gray-700">{deletingEntry.production_date}</span>
                </div>
              </div>

              <p className="text-xs text-gray-600">
                Are you sure you want to delete this production entry? This will automatically reverse the stock ledger and reduce current stock by <strong className="text-red-700">{deletingEntry.quantity} units</strong>.
              </p>

              <div className="flex items-center justify-end space-x-2 pt-2 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setDeletingEntry(null)}
                  disabled={deleting}
                  className="btn-secondary text-xs py-2 px-3"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDelete}
                  disabled={deleting}
                  className="bg-red-600 hover:bg-red-700 text-white font-bold text-xs py-2 px-4 rounded-xl shadow-sm inline-flex items-center space-x-1.5 transition-colors"
                >
                  {deleting ? (
                    <>
                      <svg className="animate-spin h-3.5 w-3.5 text-white" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                      </svg>
                      <span>Deleting...</span>
                    </>
                  ) : (
                    <span>Yes, Delete Entry</span>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ADD NEW COOLER MODEL MODAL (Empowers production employee to register new models on the fly) */}
        {showAddModelModal && (
          <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl space-y-4 animate-scaleUp border-t-4 border-primary-600">
              <div className="flex items-center justify-between border-b border-gray-100 pb-3">
                <div className="flex items-center space-x-2.5">
                  <span className="text-2xl">❄️</span>
                  <div>
                    <h3 className="text-base font-bold text-gray-900">
                      Add New Cooler Model
                    </h3>
                    <p className="text-xs text-gray-500">
                      Register a new cooler model to manufacture at <strong>{newModelPlant || entryPlant}</strong>
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAddModelModal(false)}
                  disabled={savingNewModel}
                  className="text-gray-400 hover:text-gray-600 p-1 text-base font-bold"
                >
                  ✕
                </button>
              </div>

              <form onSubmit={handleCreateNewModel} className="space-y-4">
                {/* Model Name */}
                <div>
                  <label className="text-xs font-bold text-gray-700 block mb-1">
                    Model Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={newModelName}
                    onChange={(e) => {
                      const val = e.target.value;
                      setNewModelName(val);
                      const autoCode = generateModelCodeFromName(val);
                      setNewModelCode(autoCode);
                      setNewModelQr(autoCode ? buildBrandPrefixedQrData({ name: val, code: autoCode }) : '');
                    }}
                    placeholder="e.g. Jospo Icecool 65 NCG WG"
                    className="input-field text-xs bg-white font-medium"
                    required
                    autoFocus
                  />
                  <span className="text-[10px] text-gray-400 mt-0.5 block">
                    Full commercial name of the cooler
                  </span>
                </div>

                {/* Model Code & Plant Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-bold text-gray-700 block mb-1">
                      Model Code <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={newModelCode}
                      onChange={(e) => {
                        const codeVal = e.target.value.toUpperCase();
                        setNewModelCode(codeVal);
                        setNewModelQr(codeVal ? buildBrandPrefixedQrData({ name: newModelName, code: codeVal }) : '');
                      }}
                      placeholder="e.g. ICECOOL-65-NCG-WG"
                      className="input-field text-xs font-mono font-bold bg-white"
                      required
                    />
                    <span className="text-[10px] text-gray-400 mt-0.5 block">
                      Barcode code & stock identifier
                    </span>
                  </div>

                  <div>
                    <label className="text-xs font-bold text-gray-700 block mb-1">
                      Manufacturing Plant <span className="text-red-500">*</span>
                    </label>
                    <div className="flex items-center justify-between px-3 py-2 bg-gray-50 border border-gray-300 rounded-lg text-xs font-bold text-gray-900 min-h-[38px]">
                      <div className="flex items-center space-x-2">
                        <span className="text-base">{getPlantMeta(entryPlant)?.icon || '🏭'}</span>
                        <span className="text-gray-900 font-extrabold">{entryPlant}</span>
                        <span className="text-gray-500 font-normal">({getPlantMeta(entryPlant)?.name || `${entryPlant} Plant`})</span>
                      </div>
                      <span className="text-[10px] bg-primary-100 text-primary-800 font-bold px-2 py-0.5 rounded-full border border-primary-200">
                        Selected Plant
                      </span>
                    </div>
                    <span className="text-[10px] text-gray-500 mt-0.5 block">
                      New model will be registered exclusively for <strong>{entryPlant}</strong>
                    </span>
                  </div>
                </div>

                {/* Description / Specs */}
                <div>
                  <label className="text-xs font-bold text-gray-700 block mb-1">
                    Description / Specifications <span className="text-gray-400 font-normal">(Optional)</span>
                  </label>
                  <input
                    type="text"
                    value={newModelDesc}
                    onChange={(e) => setNewModelDesc(e.target.value)}
                    placeholder="e.g. 65L Desert Cooler, Honeycomb Pad, CG/WG"
                    className="input-field text-xs bg-white"
                  />
                </div>

                {/* QR Data Preview */}
                <div className="p-2.5 bg-blue-50/70 border border-blue-200 rounded-xl text-xs text-blue-900 flex items-center justify-between">
                  <div className="flex items-center space-x-2">
                    <span>🏷️</span>
                    <div>
                      <span className="font-semibold">QR Code Data: </span>
                      <span className="font-mono font-bold text-primary-700">
                        {newModelQr || (newModelCode ? `JOSPO-${newModelCode.replace(/[^A-Z0-9]/g, '')}` : 'Auto-generated')}
                      </span>
                    </div>
                  </div>
                  <span className="text-[10px] bg-blue-100 text-blue-800 font-bold px-2 py-0.5 rounded-full">
                    Auto-generated
                  </span>
                </div>

                <div className="flex items-center justify-end space-x-2 pt-3 border-t border-gray-100">
                  <button
                    type="button"
                    onClick={() => setShowAddModelModal(false)}
                    disabled={savingNewModel}
                    className="btn-secondary text-xs py-2 px-3"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingNewModel || !newModelName.trim() || !newModelCode.trim()}
                    className="btn-primary text-xs py-2 px-4 shadow-sm font-bold inline-flex items-center space-x-1.5"
                  >
                    {savingNewModel ? (
                      <>
                        <svg className="animate-spin h-3.5 w-3.5 text-white" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                        </svg>
                        <span>Creating Model...</span>
                      </>
                    ) : (
                      <>
                        <span>➕</span>
                        <span>Add Model & Select</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* EDIT THEKEDAR FULL PRODUCTION SHEET MODAL */}
        {thekedarSheetEdit && (
          <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
            <div className="bg-white rounded-2xl max-w-2xl w-full p-5 sm:p-6 shadow-2xl space-y-4 animate-scaleUp my-8 max-h-[90vh] flex flex-col">
              {/* Header */}
              <div className="flex items-center justify-between border-b border-gray-100 pb-3 flex-shrink-0">
                <div className="flex items-center space-x-2">
                  <span className="text-2xl">📋</span>
                  <div>
                    <h3 className="text-base sm:text-lg font-bold text-gray-900 flex items-center space-x-2">
                      <span>Edit Production Sheet: {thekedarSheetEdit.thekedar}</span>
                    </h3>
                    <p className="text-xs text-gray-500">
                      Date: {thekedarSheetEdit.date} • Plant: {thekedarSheetEdit.plant}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setThekedarSheetEdit(null)}
                  disabled={savingSheetEdit}
                  className="text-gray-400 hover:text-gray-600 p-1 text-lg font-bold"
                >
                  ✕
                </button>
              </div>

              {/* Scrollable Form Content */}
              <form onSubmit={handleSaveThekedarSheet} className="space-y-4 overflow-y-auto pr-1 flex-1">
                {/* Meta details: Production Date, Manpower & Shift Remarks */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 bg-amber-50/50 rounded-xl border border-amber-200/70">
                  <div>
                    <label className="text-xs font-bold text-gray-700 block mb-1">
                      📅 Production Date
                    </label>
                    <input
                      type="date"
                      value={thekedarSheetEdit.date || ''}
                      onChange={(e) =>
                        setThekedarSheetEdit((prev) => ({ ...prev, date: e.target.value }))
                      }
                      className="input-field text-xs bg-white font-semibold"
                      required
                    />
                  </div>
                  <div>
                    <label className="text-xs font-bold text-gray-700 block mb-1">
                      👥 Manpower (Workers)
                    </label>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={thekedarSheetEdit.manpower}
                      onChange={(e) =>
                        setThekedarSheetEdit((prev) => ({ ...prev, manpower: e.target.value }))
                      }
                      placeholder="e.g. 8"
                      className="input-field text-xs bg-white font-semibold"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-bold text-gray-700 block mb-1">
                      Shift Notes / Remarks
                    </label>
                    <input
                      type="text"
                      value={thekedarSheetEdit.remarks}
                      onChange={(e) =>
                        setThekedarSheetEdit((prev) => ({ ...prev, remarks: e.target.value }))
                      }
                      placeholder="Optional shift notes"
                      className="input-field text-xs bg-white"
                    />
                  </div>
                </div>

                {/* Models List Header */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-xs font-bold text-gray-900 uppercase tracking-wider">
                        Models & Quantities ({thekedarSheetEdit.rows.length})
                      </h4>
                      <p className="text-[11px] text-gray-500">
                        Change quantity, switch models, or add missed models below.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleOpenAddModelModal()}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary-700 bg-primary-50 border border-primary-200 px-2 py-1 rounded-lg hover:bg-primary-100 transition shadow-sm"
                    >
                      <span>➕</span>
                      <span>New Model to Catalog</span>
                    </button>
                  </div>

                  {/* List of Models (Dynamic rows, just like fresh entry) */}
                  <div className="space-y-2.5">
                    {thekedarSheetEdit.rows.map((row, index) => (
                      <div
                        key={row.tempId}
                        className="flex items-center gap-2 p-2.5 sm:p-3 bg-gray-50 rounded-xl border border-gray-200 hover:border-gray-300 transition-colors"
                      >
                        <span className="text-xs font-mono font-bold text-gray-400 w-5 text-center flex-shrink-0">
                          #{index + 1}
                        </span>

                        {/* Searchable Model Dropdown */}
                        <div className="flex-1 min-w-0">
                          <SearchableSelect
                            options={models.filter((m) =>
                              isModelManufacturableAtPlant(m, thekedarSheetEdit.plant || targetPlantForModels)
                            )}
                            value={row.model_id}
                            onChange={(val) => handleSheetRowChange(row.tempId, 'model_id', val)}
                            onAddNew={(search) =>
                              handleOpenAddModelModal(null, search, (newId) =>
                                handleSheetRowChange(row.tempId, 'model_id', newId)
                              )
                            }
                            addNewLabel="Add New Model"
                            placeholder="-- Select Cooler Model --"
                            required
                          />
                        </div>

                        {/* Quantity input */}
                        <div className="w-24 sm:w-28 flex-shrink-0">
                          <input
                            type="number"
                            min="1"
                            step="1"
                            placeholder="Qty"
                            value={row.quantity}
                            onChange={(e) => handleSheetRowChange(row.tempId, 'quantity', e.target.value)}
                            className="input-field text-xs text-center font-bold font-mono bg-white"
                            required
                          />
                        </div>

                        {/* Remove / Delete Row Button */}
                        <button
                          type="button"
                          onClick={() => handleRemoveSheetRow(row.tempId, row.id)}
                          disabled={thekedarSheetEdit.rows.length <= 1}
                          className={`p-2 rounded-lg text-gray-400 hover:text-rose-600 hover:bg-rose-50 transition-colors ${
                            thekedarSheetEdit.rows.length <= 1 ? 'opacity-30 cursor-not-allowed' : ''
                          }`}
                          title="Remove this model row from sheet"
                        >
                          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth="2"
                              d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                            />
                          </svg>
                        </button>
                      </div>
                    ))}
                  </div>

                  {/* Add Another Model Button (just like fresh entry!) */}
                  <button
                    type="button"
                    onClick={handleAddSheetRow}
                    className="w-full py-2.5 px-3 border border-dashed border-primary-300 bg-primary-50/40 rounded-xl text-xs font-bold text-primary-700 hover:bg-primary-100/60 hover:border-primary-400 transition-colors flex items-center justify-center space-x-1.5"
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 4v16m8-8H4" />
                    </svg>
                    <span>➕ Add Another Model (Missed Model)</span>
                  </button>
                </div>

                {/* Footer Total & Actions */}
                <div className="pt-3 border-t border-gray-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="flex items-center space-x-2">
                    <span className="text-xs text-gray-500 font-semibold">Total Sheet Production:</span>
                    <span className="text-sm font-mono font-extrabold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-lg border border-emerald-200">
                      {thekedarSheetEdit.rows
                        .reduce((sum, r) => sum + (parseInt(r.quantity, 10) || 0), 0)
                        .toLocaleString()}{' '}
                      units
                    </span>
                  </div>

                  <div className="flex items-center justify-end space-x-2">
                    <button
                      type="button"
                      onClick={() => setThekedarSheetEdit(null)}
                      disabled={savingSheetEdit}
                      className="btn-secondary text-xs py-2 px-3"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={savingSheetEdit}
                      className="btn-primary text-xs py-2 px-4 shadow-sm font-bold inline-flex items-center space-x-1.5"
                    >
                      {savingSheetEdit ? (
                        <>
                          <svg className="animate-spin h-3.5 w-3.5 text-white" fill="none" viewBox="0 0 24 24">
                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                          </svg>
                          <span>Saving Sheet...</span>
                        </>
                      ) : (
                        <span>💾 Save Production Sheet</span>
                      )}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
