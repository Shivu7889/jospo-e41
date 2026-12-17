'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import AppShell from '@/components/AppShell';
import LoadingSpinner from '@/components/LoadingSpinner';
import StatsCard from '@/components/StatsCard';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/components/Toast';
import { getSupabase } from '@/lib/supabase';
import { getTodayIST } from '@/lib/date';
import dynamic from 'next/dynamic';
import { exportToExcel } from '@/lib/exportExcel';

const DeliveryChallanModal = dynamic(() => import('@/components/DeliveryChallanModal'), { ssr: false });
const CoLoadingModal = dynamic(() => import('@/components/CoLoadingModal'), { ssr: false });
import {
  resolveDispatchType,
  getDispatchTypeMeta,
  cleanDispatchRemarks,
  isCoLoadingDispatch,
  resolveCoLoadingStatus,
  resolveNextLoadingPlant,
  resolveSecondPlant,
  resolveItemLoadedPlant,
  getCoLoadingBadge,
  isDispatchRelevantToPlant,
  isOutwardDispatchForPlant,
  getDispatchLoadedPlants,
  formatCoLoadingRoute,
  resolveDispatchChallanNumber,
  resolveDispatchLogistics,
  resolveDispatchSerialsList,
  resolveInwardPlant,
  resolveInwardSource,
  resolveInwardSerialsList,
} from '@/lib/dispatch';
import { usePlant } from '@/contexts/PlantContext';
import {
  PLANTS,
  ALL_PLANTS_ID,
  normalizePlant,
  getOtherPlants,
  resolveDestinationPlant,
  getPlantMeta,
} from '@/lib/plants';

export default function DispatchListPage() {
  const router = useRouter();
  const { employee } = useAuth();
  const { showToast } = useToast();
  const supabase = getSupabase();
  const { activePlant, isOwner } = usePlant();

  // SSR-safe default state, hydrated post-mount from sessionStorage
  const [dispatches, setDispatches] = useState([]);
  const [loading, setLoading] = useState(true);

  const [refreshing, setRefreshing] = useState(false);
  const [hasMoreDispatches, setHasMoreDispatches] = useState(false);
  const [nextDispatchOffset, setNextDispatchOffset] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const cached = sessionStorage.getItem('jospo_cached_dispatches');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setDispatches(parsed);
          setLoading(false);
        }
      }
    } catch (e) {}
  }, []);

  const clearDispatchClientCaches = useCallback(() => {
    if (typeof window === 'undefined') return;
    try {
      sessionStorage.removeItem('jospo_cached_dispatches');
      sessionStorage.removeItem('jospo_dashboard_cache');
      Object.keys(sessionStorage).forEach((k) => {
        if (k.startsWith('jospo_cached_stock_')) {
          sessionStorage.removeItem(k);
        }
      });
    } catch (e) {}
  }, []);

  // Tabs: 'outward' (dispatches from this plant) vs 'inward' (Vehicle Inward / Gadi Aayi)
  const [activeTab, setActiveTab] = useState('outward');
  const isInwardSupported = normalizePlant(activePlant) !== 'F37';

  // Automatically switch back to 'outward' if current view is F37
  useEffect(() => {
    if (!isInwardSupported && activeTab === 'inward') {
      setActiveTab('outward');
    }
  }, [isInwardSupported, activeTab]);

  // Support ?tab=inward URL parameter (and legacy ?tab=inbound redirect cleanly)
  useEffect(() => {
    if (typeof window !== 'undefined' && isInwardSupported) {
      const params = new URLSearchParams(window.location.search);
      const tabParam = params.get('tab');
      if (tabParam === 'inward' || tabParam === 'inbound') {
        setActiveTab('inward');
      }
    }
  }, [isInwardSupported]);

  // Vehicle Inward state
  const [inwardReceipts, setInwardReceipts] = useState([]);
  const [loadingInward, setLoadingInward] = useState(false);
  const [expandedInwardRows, setExpandedInwardRows] = useState(() => new Set());
  const [deleteInwardModal, setDeleteInwardModal] = useState(null);
  const [deletingInward, setDeletingInward] = useState(false);
  const [viewInwardModal, setViewInwardModal] = useState(null);

  // Filters
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'draft' | 'confirmed' | 'cancelled'
  const [typeFilter, setTypeFilter] = useState('all'); // 'all' | 'party' | 'local'
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchTerm.trim());
    }, 350);
    return () => clearTimeout(t);
  }, [searchTerm]);

  // Row expansion state (Set of dispatch ids)
  const [expandedRows, setExpandedRows] = useState(new Set());

  // Confirm Modal state
  const [confirmModalData, setConfirmModalData] = useState(null); // dispatch object
  const [confirming, setConfirming] = useState(false);

  // Cancel Modal state
  const [cancelModalData, setCancelModalData] = useState(null); // dispatch object
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);

  // Delete Draft Modal state
  const [deleteModalData, setDeleteModalData] = useState(null);
  const [deleting, setDeleting] = useState(false);

  // View Details Modal state
  const [viewDetailsModal, setViewDetailsModal] = useState(null);

  // Delivery Challan & Gate Pass Modal state
  const [challanModalDispatch, setChallanModalDispatch] = useState(null);

  // Multi-Plant Co-Loading Modal State
  const [coLoadingModalData, setCoLoadingModalData] = useState(null);
  const [coLoadingTargetPlant, setCoLoadingTargetPlant] = useState(null);

  // Route Confirmed Party Dispatch to Next Plant (Multi-Part Co-Loading)
  const [sendToNextPlantModal, setSendToNextPlantModal] = useState(null);
  const [nextPlantSelected, setNextPlantSelected] = useState('D4');
  const [routingToNextPlant, setRoutingToNextPlant] = useState(false);

  // Edit Dispatch Modal state (Admin & Dispatch can edit dispatch items & co-loading status)
  const [editDispatchModal, setEditDispatchModal] = useState(null);
  const [editDispatchType, setEditDispatchType] = useState('party');
  const [editVehicleNumber, setEditVehicleNumber] = useState('');
  const [editDestination, setEditDestination] = useState('');
  const [editFromLocation, setEditFromLocation] = useState('E41 G2');
  const [editDispatchDate, setEditDispatchDate] = useState('');
  const [editRemarks, setEditRemarks] = useState('');
  const [editIsCoLoading, setEditIsCoLoading] = useState(false);
  const [editCoLoadingStatus, setEditCoLoadingStatus] = useState('not_applicable');
  const [editNextLoadingPlant, setEditNextLoadingPlant] = useState('D4');
  const [editSecondPlant, setEditSecondPlant] = useState('');
  const [editThirdPlant, setEditThirdPlant] = useState('');
  const [editDriverName, setEditDriverName] = useState('');
  const [editDriverPhone, setEditDriverPhone] = useState('');
  const [editTransporterName, setEditTransporterName] = useState('');
  const [editLrNumber, setEditLrNumber] = useState('');
  const [editEwayBillNo, setEditEwayBillNo] = useState('');
  const [editInvoiceNumber, setEditInvoiceNumber] = useState('');
  const [editSealNumber, setEditSealNumber] = useState('');
  const [editItems, setEditItems] = useState([]);
  const [availableModels, setAvailableModels] = useState([]);
  const [newItemModelId, setNewItemModelId] = useState('');
  const [newItemQty, setNewItemQty] = useState(1);
  const [newItemPlant, setNewItemPlant] = useState('E41 G2');
  const [savingDispatchEdit, setSavingDispatchEdit] = useState(false);

  // Batch 2: Box Serial Number Traceability Lookup Modal
  const [showSerialLookupModal, setShowSerialLookupModal] = useState(false);
  const [serialLookupQuery, setSerialLookupQuery] = useState('');
  const [serialLookupResults, setSerialLookupResults] = useState([]);
  const [serialLookupLoading, setSerialLookupLoading] = useState(false);
  const [serialLookupSearched, setSerialLookupSearched] = useState(false);

  const handleSerialLookup = async (e) => {
    if (e) e.preventDefault();
    const q = serialLookupQuery.trim();
    if (!q) return;
    try {
      setSerialLookupLoading(true);
      setSerialLookupSearched(true);
      const res = await fetch(`/api/dispatch/serials?q=${encodeURIComponent(q)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Serial lookup failed');
      setSerialLookupResults(json.results || []);
    } catch (err) {
      showToast(err.message || 'Could not search serial number', 'error');
      setSerialLookupResults([]);
    } finally {
      setSerialLookupLoading(false);
    }
  };

  // Defer cooler models catalog preload (uses lightweight view=catalog to skip stock calculations)
  useEffect(() => {
    if (availableModels.length > 0) return;
    if (typeof window !== 'undefined') {
      try {
        const cached = sessionStorage.getItem('jospo_cached_catalog_models');
        if (cached) {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed) && parsed.length > 0) {
            setAvailableModels(parsed);
            return;
          }
        }
      } catch (e) {}
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch('/api/models?active_only=true&view=catalog&for_plant=ALL');
        if (res.ok) {
          const json = await res.json();
          const list = json.models || json.data || (Array.isArray(json) ? json : []);
          if (Array.isArray(list) && list.length > 0) {
            setAvailableModels(list);
            if (typeof window !== 'undefined') {
              try {
                sessionStorage.setItem('jospo_cached_catalog_models', JSON.stringify(list));
              } catch (e) {}
            }
            return;
          }
        }
        if (supabase) {
          const { data } = await supabase.from('cooler_models').select('id, name, code, is_active').eq('is_active', true).order('code');
          if (data) setAvailableModels(data);
        }
      } catch (err) {
        console.warn('Failed to preload models for edit modal:', err);
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [supabase, availableModels.length]);

  const buildDispatchQueryString = useCallback(
    (offset = 0, limit = 80, isRefresh = false) => {
      const p = new URLSearchParams();
      p.set('limit', String(limit));
      p.set('offset', String(offset));
      if (activePlant && activePlant !== ALL_PLANTS_ID) p.set('plant', activePlant);
      if (statusFilter && statusFilter !== 'all') p.set('status', statusFilter);
      if (typeFilter && typeFilter !== 'all') p.set('type', typeFilter);
      if (dateFrom) p.set('date_from', dateFrom);
      if (dateTo) p.set('date_to', dateTo);
      if (debouncedSearch) p.set('search', debouncedSearch);
      if (isRefresh) p.set('refresh', 'true');
      return p.toString();
    },
    [activePlant, statusFilter, typeFilter, dateFrom, dateTo, debouncedSearch]
  );

  // Fetch dispatches via server-side filtered & plant-aware endpoint (+ Load More pagination)
  const fetchDispatches = useCallback(async (isRefresh = false) => {
    try {
      const hasCached = dispatches.length > 0;
      if (isRefresh || hasCached) setRefreshing(true);
      else setLoading(true);

      const qs = buildDispatchQueryString(0, 80, isRefresh);
      const res = await fetch(`/api/dispatch?${qs}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load dispatches');

      const data = json.data || [];
      setDispatches(data);
      setNextDispatchOffset(Number.isFinite(json.nextOffset) ? json.nextOffset : data.length);
      setHasMoreDispatches(Boolean(json.hasMore));
      if (typeof window !== 'undefined' && !debouncedSearch && !dateFrom && !dateTo && statusFilter === 'all' && typeFilter === 'all') {
        try {
          sessionStorage.setItem('jospo_cached_dispatches', JSON.stringify(data));
        } catch (e) {}
      }
    } catch (err) {
      console.error('Error fetching dispatches:', err);
      showToast(err.message || 'Failed to load dispatches', 'error');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [showToast, dispatches.length, buildDispatchQueryString, debouncedSearch, dateFrom, dateTo, statusFilter, typeFilter]);

  const loadMoreDispatches = async () => {
    if (loadingMore || !hasMoreDispatches) return;
    try {
      setLoadingMore(true);
      const qs = buildDispatchQueryString(nextDispatchOffset || dispatches.length, 80, false);
      const res = await fetch(`/api/dispatch?${qs}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load older dispatches');
      const nextRows = json.data || [];
      setDispatches((prev) => {
        const seen = new Set(prev.map((d) => d.id));
        const merged = [...prev];
        nextRows.forEach((r) => {
          if (!seen.has(r.id)) merged.push(r);
        });
        return merged;
      });
      if (Number.isFinite(json.nextOffset)) setNextDispatchOffset(json.nextOffset);
      else setNextDispatchOffset((prev) => prev + nextRows.length);
      setHasMoreDispatches(Boolean(json.hasMore));
    } catch (err) {
      showToast(err.message || 'Could not load older dispatches', 'error');
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    fetchDispatches(false);
  }, [buildDispatchQueryString]); // eslint-disable-line react-hooks/exhaustive-deps

  // Toggle row expansion
  const toggleRowExpansion = (dispatchId) => {
    setExpandedRows((prev) => {
      const next = new Set(prev);
      if (next.has(dispatchId)) {
        next.delete(dispatchId);
      } else {
        next.add(dispatchId);
      }
      return next;
    });
  };

  // Helper to calculate total quantity for a dispatch
  const calculateTotalQty = (items = []) => {
    return items.reduce((acc, item) => acc + (Number(item.quantity) || 0), 0);
  };

  // Helper: checks if dispatch originated from or co-loaded stock at the target plant
  const isOutwardOrCoLoadedForPlant = useCallback((d, plant) => {
    if (!d) return false;
    if (plant === ALL_PLANTS_ID) return true;
    if (isOutwardDispatchForPlant(d, plant)) return true;
    if (isCoLoadingDispatch(d)) {
      const pNorm = normalizePlant(plant);
      if (normalizePlant(d.second_plant) === pNorm || normalizePlant(d.third_plant) === pNorm) return true;
      if ((d.dispatch_items || []).some((it) => resolveItemLoadedPlant(it, d) === pNorm)) return true;
    }
    return false;
  }, []);

  // Filtered dispatches (scoped to activePlant)
  const filteredDispatches = useMemo(() => {
    return dispatches.filter((d) => {
      // Plant scope: outward or co-loaded from activePlant
      if (activePlant !== ALL_PLANTS_ID) {
        if (!isOutwardOrCoLoadedForPlant(d, activePlant)) return false;
      }
      // Status filter
      if (statusFilter !== 'all' && d.status !== statusFilter) {
        return false;
      }
      // Type filter (local vs party)
      const dType = resolveDispatchType(d);
      if (typeFilter !== 'all' && dType !== typeFilter) {
        return false;
      }
      // Date from filter
      if (dateFrom && d.dispatch_date < dateFrom) {
        return false;
      }
      // Date to filter
      if (dateTo && d.dispatch_date > dateTo) {
        return false;
      }
      // Search term (vehicle number, challan, LR, driver, destination, remarks, serials, model)
      if (searchTerm.trim()) {
        const query = searchTerm.toLowerCase();
        const challan = resolveDispatchChallanNumber(d).toLowerCase();
        const log = resolveDispatchLogistics(d);
        const matchVehicle = d.vehicle_number?.toLowerCase().includes(query);
        const matchChallan = challan.includes(query);
        const matchLr = log.lr_number?.toLowerCase().includes(query);
        const matchDriver = log.driver_name?.toLowerCase().includes(query);
        const matchDest = d.destination?.toLowerCase().includes(query);
        const matchFrom = d.from_location?.toLowerCase().includes(query);
        const matchRemarks = cleanDispatchRemarks(d.remarks).toLowerCase().includes(query);
        const matchEmployee = d.employees?.name?.toLowerCase().includes(query);
        const matchSerial = (d.dispatch_serials || []).some(
          (s) =>
            s.serial_number?.toLowerCase().includes(query) ||
            s.unique_key?.toLowerCase().includes(query)
        );
        const matchType = dType === 'local'
          ? ('local plant inter-plant'.includes(query))
          : ('party customer client'.includes(query));
        const matchModel = d.dispatch_items?.some(
          (di) =>
            di.cooler_models?.code?.toLowerCase().includes(query) ||
            di.cooler_models?.name?.toLowerCase().includes(query)
        );

        return (
          matchVehicle ||
          matchChallan ||
          matchLr ||
          matchDriver ||
          matchDest ||
          matchFrom ||
          matchRemarks ||
          matchEmployee ||
          matchSerial ||
          matchModel ||
          matchType
        );
      }
      return true;
    });
  }, [dispatches, activePlant, statusFilter, typeFilter, dateFrom, dateTo, searchTerm, isOutwardOrCoLoadedForPlant]);

  // Incoming vehicles waiting for secondary co-loading at this plant (active for cooler plants & All Plants)
  const incomingCoLoadVehicles = useMemo(() => {
    if (activePlant === 'F37') return [];

    return dispatches.filter((d) => {
      if (d.status !== 'confirmed') return false;
      if (!isCoLoadingDispatch(d)) return false;
      const status = resolveCoLoadingStatus(d);
      if (status !== 'part_loaded') return false;

      const nextPlant = resolveNextLoadingPlant(d);
      if (!nextPlant || nextPlant === 'F37') return false;

      if (activePlant !== ALL_PLANTS_ID) {
        if (nextPlant !== activePlant) return false;
      }
      return true;
    });
  }, [dispatches, activePlant]);

  const fetchInwardReceipts = useCallback(async (isRefresh = false) => {
    if (normalizePlant(activePlant) === 'F37') {
      setInwardReceipts([]);
      return;
    }
    try {
      setLoadingInward(true);
      const plantQ = activePlant === ALL_PLANTS_ID ? 'ALL' : encodeURIComponent(activePlant);
      const res = await fetch(`/api/dispatch/inward?plant=${plantQ}${isRefresh ? '&refresh=true' : ''}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to load Vehicle Inward history');
      setInwardReceipts(json.data || []);
    } catch (err) {
      console.error('Error fetching inward receipts:', err);
      showToast(err.message || 'Failed to load Vehicle Inward entries', 'error');
    } finally {
      setLoadingInward(false);
    }
  }, [activePlant, showToast]);

  useEffect(() => {
    if (isInwardSupported) {
      fetchInwardReceipts();
    }
  }, [isInwardSupported, fetchInwardReceipts]);

  const filteredInwardReceipts = useMemo(() => {
    if (!isInwardSupported) return [];
    return (inwardReceipts || []).filter((r) => {
      const recvPlant = r.receiving_plant || resolveInwardPlant(r);
      if (activePlant !== ALL_PLANTS_ID && recvPlant !== activePlant) return false;
      if (dateFrom && r.dispatch_date < dateFrom) return false;
      if (dateTo && r.dispatch_date > dateTo) return false;
      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase();
        const src = resolveInwardSource(r);
        const matchV = r.vehicle_number?.toLowerCase().includes(q);
        const matchSrc = src.sourceName?.toLowerCase().includes(q);
        const matchNotes = (r.clean_notes || '').toLowerCase().includes(q);
        const matchModel = (r.dispatch_items || []).some(
          (it) => it.cooler_models?.code?.toLowerCase().includes(q) || it.cooler_models?.name?.toLowerCase().includes(q)
        );
        const matchSerial = (r.inward_serials || []).some((s) => s.serial_number?.toLowerCase().includes(q));
        return matchV || matchSrc || matchNotes || matchModel || matchSerial;
      }
      return true;
    });
  }, [inwardReceipts, isInwardSupported, activePlant, dateFrom, dateTo, searchTerm]);

  const toggleInwardRowExpansion = (id) => {
    setExpandedInwardRows((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleDeleteInward = async () => {
    if (!deleteInwardModal) return;
    try {
      setDeletingInward(true);
      const res = await fetch(`/api/dispatch/inward/${encodeURIComponent(deleteInwardModal.id)}`, {
        method: 'DELETE',
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to delete Vehicle Inward entry');
      }
      showToast(json.message || 'Vehicle Inward deleted & stock reversed', 'success');
      setDeleteInwardModal(null);
      clearDispatchClientCaches();
      await fetchInwardReceipts(true);
    } catch (err) {
      console.error('Delete inward error:', err);
      showToast(err.message || 'Error deleting inward entry', 'error');
    } finally {
      setDeletingInward(false);
    }
  };

  const handleExportInwardExcel = async () => {
    if (!filteredInwardReceipts.length) {
      showToast('No Vehicle Inward records to export matching current filters.', 'warning');
      return;
    }
    const rows = filteredInwardReceipts.map((r, idx) => {
      const src = resolveInwardSource(r);
      const itemsSummary = (r.dispatch_items || [])
        .map((it) => `${it.cooler_models?.code || 'Cooler'}: ${it.quantity} pcs`)
        .join(', ');
      return {
        'S.No': idx + 1,
        'Inward Date': r.dispatch_date || '',
        'Vehicle Number': r.vehicle_number || '',
        'Receiving Plant': r.receiving_plant || resolveInwardPlant(r),
        'Came From (Source)': src.sourceName || '',
        'Source Type': src.sourceType === 'plant' ? 'Other Plant' : src.sourceType === 'party_return' ? 'Party Return' : 'Vendor / Other',
        'Total Qty (+pcs)': calculateTotalQty(r.dispatch_items),
        'Models Breakdown': itemsSummary,
        'Scanned Serials': (r.inward_serials || []).map((s) => `#${s.serial_number}`).join(', '),
        'Entered By': r.employees?.name || 'Staff',
        'Remarks': r.clean_notes || '',
      };
    });
    const dateStr = getTodayIST();
    await exportToExcel(rows, `Jospo_Vehicle_Inward_${dateStr}`, 'Vehicle_Inward');
    showToast(`Exported ${rows.length} Vehicle Inward records to Excel`, 'success');
  };

  // Aggregate stats (scoped to activePlant)
  const stats = useMemo(() => {
    const todayStr = getTodayIST();
    const relevant = activePlant === ALL_PLANTS_ID
      ? dispatches
      : dispatches.filter((d) => isOutwardOrCoLoadedForPlant(d, activePlant));

    const total = relevant.length;
    const drafts = relevant.filter((d) => d.status === 'draft').length;
    const confirmedToday = relevant.filter(
      (d) => d.status === 'confirmed' && d.dispatch_date === todayStr
    ).length;
    const totalUnitsDispatched = relevant
      .filter((d) => d.status === 'confirmed')
      .reduce((sum, d) => {
        if (activePlant === ALL_PLANTS_ID) {
          return sum + calculateTotalQty(d.dispatch_items);
        }
        const plantItems = (d.dispatch_items || []).filter(
          (it) => resolveItemLoadedPlant(it, d) === activePlant
        );
        return sum + calculateTotalQty(plantItems);
      }, 0);

    return { total, drafts, confirmedToday, totalUnitsDispatched };
  }, [dispatches, activePlant, isOutwardOrCoLoadedForPlant]);

  // Handle Confirm Dispatch (supports negative stock / advance dispatch)
  const handleConfirmDispatch = async () => {
    if (!confirmModalData || !employee?.id) return;
    try {
      setConfirming(true);
      const res = await fetch(`/api/dispatch/${confirmModalData.id}/confirm`, {
        method: 'POST',
      });
      const data = await res.json();

      if (!res.ok || data.success === false) {
        throw new Error(data.error || 'Failed to confirm dispatch');
      }

      showToast(`Dispatch ${confirmModalData.vehicle_number} successfully confirmed and stock deducted!`, 'success');
      setConfirmModalData(null);
      clearDispatchClientCaches();
      await fetchDispatches(true);
    } catch (err) {
      console.error('Error confirming dispatch:', err);
      showToast(err.message || 'Failed to confirm dispatch', 'error');
    } finally {
      setConfirming(false);
    }
  };

  // Handle Cancel Dispatch via authenticated server API (Admin/Owner Only)
  const handleCancelDispatch = async () => {
    if (!cancelModalData || !employee?.id) return;
    if (!cancelReason.trim()) {
      showToast('Please provide a reason for cancelling this dispatch.', 'warning');
      return;
    }
    try {
      setCancelling(true);
      const res = await fetch(`/api/dispatch/${cancelModalData.id}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: cancelReason.trim() }),
      });
      const data = await res.json();

      if (!res.ok || data.success === false) {
        throw new Error(data.error || 'Failed to cancel dispatch');
      }

      showToast(data.message || `Dispatch ${cancelModalData.vehicle_number} cancelled and stock reversed.`, 'success');
      setCancelModalData(null);
      setCancelReason('');
      clearDispatchClientCaches();
      await fetchDispatches(true);
    } catch (err) {
      console.error('Error cancelling dispatch:', err);
      showToast(err.message || 'Failed to cancel dispatch', 'error');
    } finally {
      setCancelling(false);
    }
  };

  // Handle Delete Dispatch (Admin can delete any dispatch; dispatch staff can delete drafts)
  const handleDeleteDraft = async () => {
    if (!deleteModalData) return;
    try {
      setDeleting(true);
      const res = await fetch(`/api/dispatch/${deleteModalData.id}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to delete dispatch');
      }

      showToast(data.message || `Dispatch for ${deleteModalData.vehicle_number} deleted.`, 'success');
      setDeleteModalData(null);
      clearDispatchClientCaches();
      await fetchDispatches(true);
    } catch (err) {
      console.error('Error deleting dispatch:', err);
      showToast(err.message || 'Failed to delete dispatch', 'error');
    } finally {
      setDeleting(false);
    }
  };

  // Open Edit Dispatch Modal (for Admin & Dispatch staff)
  const handleOpenEditDispatch = (dispatch) => {
    setEditDispatchModal(dispatch);
    const dType = resolveDispatchType(dispatch);
    setEditDispatchType(dType);
    setEditVehicleNumber(dispatch.vehicle_number || '');
    const origin = normalizePlant(dispatch.from_location || 'E41 G2');
    setEditFromLocation(origin);
    let dest = dispatch.destination || '';
    if (dType === 'local' && normalizePlant(dest) === origin) {
      const others = getOtherPlants(origin);
      dest = others[0]?.id || 'D4';
    }
    setEditDestination(dest);
    setEditDispatchDate(dispatch.dispatch_date || getTodayIST());
    const cleanRem = cleanDispatchRemarks(dispatch.remarks || '');
    setEditRemarks(cleanRem.split('Verified Box Serials:')[0].trim());

    const log = resolveDispatchLogistics(dispatch);
    setEditDriverName(log.driver_name || '');
    setEditDriverPhone(log.driver_phone || '');
    setEditTransporterName(log.transporter_name || '');
    setEditLrNumber(log.lr_number || '');
    setEditEwayBillNo(log.eway_bill_no || '');
    setEditInvoiceNumber(log.invoice_number || '');
    setEditSealNumber(log.seal_number || '');

    // Co-loading status
    const isCoLoad = isCoLoadingDispatch(dispatch);
    setEditIsCoLoading(isCoLoad);
    const coStatus = resolveCoLoadingStatus(dispatch);
    setEditCoLoadingStatus(coStatus === 'not_applicable' ? (isCoLoad ? 'part_loaded' : 'not_applicable') : coStatus);
    const nextPlant = resolveNextLoadingPlant(dispatch) || (origin === 'E41 G2' ? 'C116' : (origin === 'C116' ? 'D4' : 'E41 G2'));
    setEditNextLoadingPlant(nextPlant);
    setEditSecondPlant(resolveSecondPlant(dispatch) || '');
    setEditThirdPlant(dispatch.third_plant || '');

    // Map existing line items
    const existingSerials = resolveDispatchSerialsList(dispatch);
    const serialsByCode = {};
    for (const s of existingSerials) {
      const codeKey = String(s.model_code || '').trim().toUpperCase();
      if (!codeKey) continue;
      if (!serialsByCode[codeKey]) serialsByCode[codeKey] = [];
      serialsByCode[codeKey].push(s);
    }

    const mappedItems = (dispatch.dispatch_items || []).map((di, idx) => {
      const plant = resolveItemLoadedPlant(di, dispatch);
      const modelCode = di.cooler_models?.code || '';
      const codeKey = modelCode.trim().toUpperCase();
      const bucket = serialsByCode[codeKey] || [];
      const rowSerialObjs = bucket.splice(0, di.quantity || bucket.length);
      return {
        tempId: di.id || `item-${idx}-${Date.now()}`,
        id: di.id,
        model_id: di.model_id,
        model_name: di.cooler_models?.name || 'Cooler Model',
        model_code: modelCode,
        qr_data: di.cooler_models?.qr_data || rowSerialObjs[0]?.qr_data || '',
        quantity: di.quantity,
        loaded_plant: plant,
        scanned_serials: rowSerialObjs.map((s) => s.serial_number).filter(Boolean),
        scanned_qrs: rowSerialObjs.map((s) => ({
          serial_number: s.serial_number,
          qr_data: s.qr_data || di.cooler_models?.qr_data || '',
          raw_qr: s.raw_qr || '',
        })),
      };
    });
    setEditItems(mappedItems);

    // Reset new item inputs
    setNewItemModelId('');
    setNewItemQty(1);
    const targetItemPlant = activePlant !== ALL_PLANTS_ID ? activePlant : (resolveNextLoadingPlant(dispatch) || origin);
    setNewItemPlant(targetItemPlant);
  };

  // Update item quantity (allow empty string mid-keystroke; clamp & trim serials when valid int provided)
  const handleUpdateItemQty = (index, deltaOrVal) => {
    setEditItems((prev) => {
      const next = [...prev];
      const item = { ...next[index] };
      if (deltaOrVal === '' || deltaOrVal === undefined) {
        item.quantity = '';
        next[index] = item;
        return next;
      }
      let newQty = typeof deltaOrVal === 'number' ? (parseInt(item.quantity, 10) || 0) + deltaOrVal : parseInt(deltaOrVal, 10);
      if (isNaN(newQty)) return prev;
      if (newQty < 1) newQty = 1;
      item.quantity = newQty;
      if (typeof deltaOrVal === 'number' && Array.isArray(item.scanned_serials) && item.scanned_serials.length > newQty) {
        item.scanned_serials = item.scanned_serials.slice(0, newQty);
      }
      if (typeof deltaOrVal === 'number' && Array.isArray(item.scanned_qrs) && item.scanned_qrs.length > newQty) {
        item.scanned_qrs = item.scanned_qrs.slice(0, newQty);
      }
      next[index] = item;
      return next;
    });
  };

  const handleBlurItemQty = (index) => {
    setEditItems((prev) => {
      const next = [...prev];
      const item = { ...next[index] };
      let qty = parseInt(item.quantity, 10);
      if (isNaN(qty) || qty < 1) qty = 1;
      item.quantity = qty;
      if (Array.isArray(item.scanned_serials) && item.scanned_serials.length > qty) {
        item.scanned_serials = item.scanned_serials.slice(0, qty);
      }
      if (Array.isArray(item.scanned_qrs) && item.scanned_qrs.length > qty) {
        item.scanned_qrs = item.scanned_qrs.slice(0, qty);
      }
      next[index] = item;
      return next;
    });
  };

  // Update item plant attribution
  const handleUpdateItemPlant = (index, newPlant) => {
    setEditItems((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], loaded_plant: normalizePlant(newPlant) };
      return next;
    });
  };

  // Remove item from edit list
  const handleRemoveItem = (index) => {
    setEditItems((prev) => prev.filter((_, i) => i !== index));
  };

  // Add new cooler model to edit list
  const handleAddEditItem = () => {
    if (!newItemModelId) {
      showToast('Please select a cooler model to add', 'warning');
      return;
    }
    const qty = parseInt(newItemQty, 10);
    if (!qty || qty <= 0) {
      showToast('Quantity must be at least 1', 'warning');
      return;
    }
    const selectedModel = availableModels.find((m) => m.id === newItemModelId);
    const targetPlant = normalizePlant(newItemPlant || editFromLocation || 'E41 G2');

    setEditItems((prev) => {
      const existingIdx = prev.findIndex(
        (it) => it.model_id === newItemModelId && it.loaded_plant === targetPlant
      );
      if (existingIdx >= 0) {
        const next = [...prev];
        next[existingIdx] = {
          ...next[existingIdx],
          quantity: next[existingIdx].quantity + qty,
        };
        return next;
      }
      return [
        ...prev,
        {
          tempId: `new-${Date.now()}`,
          model_id: newItemModelId,
          model_name: selectedModel?.name || 'Cooler Model',
          model_code: selectedModel?.code || '',
          quantity: qty,
          loaded_plant: targetPlant,
        },
      ];
    });

    setNewItemModelId('');
    setNewItemQty(1);
  };

  // Save Dispatch Edit
  const handleSaveDispatchEdit = async (e) => {
    if (e) e.preventDefault();
    if (!editDispatchModal) return;

    const vNum = editVehicleNumber.trim().toUpperCase();
    const dest = editDestination.trim();
    if (!vNum) {
      showToast('Vehicle number is required', 'warning');
      return;
    }
    if (!dest) {
      showToast('Destination is required', 'warning');
      return;
    }

    if (editDispatchType === 'local' && normalizePlant(dest) === normalizePlant(editFromLocation)) {
      showToast(`Invalid Destination: Transfer cannot be sent to the same plant (${normalizePlant(editFromLocation)}). Please select a different receiving plant.`, 'error');
      return;
    }

    if (!editItems || editItems.length === 0) {
      showToast('Dispatch must contain at least one cooler model.', 'warning');
      return;
    }

    for (let i = 0; i < editItems.length; i++) {
      const it = editItems[i];
      if (!it.model_id) {
        showToast(`Item #${i + 1}: Please select a valid cooler model`, 'warning');
        return;
      }
      const q = parseInt(it.quantity, 10);
      if (isNaN(q) || q <= 0) {
        showToast(`Item #${i + 1}: Quantity must be at least 1`, 'warning');
        return;
      }
    }

    try {
      setSavingDispatchEdit(true);

      const serialLines = editItems
        .filter((it) => Array.isArray(it.scanned_serials) && it.scanned_serials.length > 0 && it.model_code)
        .map((it) => {
          const cap = Math.max(0, parseInt(it.quantity, 10) || 0);
          const serials = it.scanned_serials.slice(0, cap);
          const qrEntries = Array.isArray(it.scanned_qrs) ? it.scanned_qrs.slice(0, cap) : [];
          const headerQr = qrEntries.find((q) => q?.qr_data)?.qr_data || it.qr_data || '';
          const header = headerQr ? `${it.model_code} | ${headerQr}` : it.model_code;
          const tokens = serials.map((sn, idx) => {
            const rawQr = qrEntries[idx]?.raw_qr || '';
            return rawQr ? `#${sn} (${rawQr})` : `#${sn}`;
          });
          return tokens.length > 0 ? `${header}: ${tokens.join(', ')}` : '';
        })
        .filter(Boolean);

      const finalRemarks = serialLines.length > 0
        ? [editRemarks.trim(), `Verified Box Serials:\n${serialLines.join('\n')}`].filter(Boolean).join('\n\n')
        : editRemarks.trim();

      const payload = {
        dispatch_type: editDispatchType,
        vehicle_number: vNum,
        destination: dest,
        from_location: editFromLocation.trim(),
        dispatch_date: editDispatchDate,
        driver_name: editDriverName,
        driver_phone: editDriverPhone,
        transporter_name: editTransporterName,
        lr_number: editLrNumber,
        eway_bill_no: editEwayBillNo,
        invoice_number: editInvoiceNumber,
        seal_number: editSealNumber,
        remarks: finalRemarks,
        is_coloading: editIsCoLoading,
        coloading_status: editIsCoLoading ? editCoLoadingStatus : 'not_applicable',
        next_loading_plant: (editIsCoLoading && editCoLoadingStatus === 'part_loaded') ? editNextLoadingPlant : null,
        second_plant: editIsCoLoading ? (editSecondPlant || null) : null,
        third_plant: editIsCoLoading ? (editThirdPlant || null) : null,
        items: editItems.map((it) => {
          const cap = Math.max(1, parseInt(it.quantity, 10) || 1);
          const serials = Array.isArray(it.scanned_serials) ? it.scanned_serials.slice(0, cap) : [];
          const qrs = Array.isArray(it.scanned_qrs) ? it.scanned_qrs.slice(0, cap) : [];
          return {
            model_id: it.model_id,
            quantity: cap,
            loaded_plant: it.loaded_plant,
            scanned_serials: serials,
            scanned_qrs: qrs,
          };
        }),
      };

      const res = await fetch(`/api/dispatch/${editDispatchModal.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || 'Failed to update dispatch');
      }

      showToast(`Dispatch ${vNum} & warehouse inventory updated successfully!`, 'success');
      setEditDispatchModal(null);
      clearDispatchClientCaches();
      await fetchDispatches(true);
    } catch (err) {
      console.error('Error updating dispatch:', err);
      showToast(err.message || 'Error updating dispatch', 'error');
    } finally {
      setSavingDispatchEdit(false);
    }
  };

  // Handle Routing Confirmed Party Dispatch to Next Plant (Multi-Part Co-Loading)
  const handleRouteToNextPlant = async () => {
    if (!sendToNextPlantModal) return;
    try {
      setRoutingToNextPlant(true);
      const targetPlant = normalizePlant(nextPlantSelected);
      const res = await fetch(`/api/dispatch/${sendToNextPlantModal.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          is_coloading: true,
          coloading_status: 'part_loaded',
          next_loading_plant: targetPlant,
          second_plant: targetPlant,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to route vehicle to next plant');
      showToast(`Vehicle ${sendToNextPlantModal.vehicle_number} routed to ${targetPlant} Plant!`, 'success');

      const updatedDispatch = {
        ...sendToNextPlantModal,
        is_coloading: true,
        coloading_status: 'part_loaded',
        next_loading_plant: targetPlant,
        second_plant: targetPlant,
      };

      setSendToNextPlantModal(null);
      await fetchDispatches(true);

      // If user is at target plant or admin, open CoLoadingModal immediately
      if (activePlant === ALL_PLANTS_ID || activePlant === targetPlant || employee?.role === 'admin') {
        setCoLoadingTargetPlant(targetPlant);
        setCoLoadingModalData(updatedDispatch);
      }
    } catch (err) {
      console.error('Route to next plant error:', err);
      showToast(err.message || 'Error routing vehicle to next plant', 'error');
    } finally {
      setRoutingToNextPlant(false);
    }
  };

  // Export filtered dispatches to Excel (.xlsx)
  const handleExportExcel = async () => {
    if (!filteredDispatches.length) {
      showToast('No dispatches to export matching current filters.', 'warning');
      return;
    }

    const rows = filteredDispatches.map((d, idx) => {
      const dType = resolveDispatchType(d);
      const log = resolveDispatchLogistics(d);
      const serials = resolveDispatchSerialsList(d);
      const itemsSummary = (d.dispatch_items || [])
        .map((it) => `${it.cooler_models?.code || 'Cooler'}: ${it.quantity} pcs`)
        .join(', ');
      return {
        'S.No': idx + 1,
        'Challan No': log.challan_number || '',
        'Dispatch Date': d.dispatch_date || '',
        'Dispatch Category': dType === 'local' ? 'Local Dispatch (Other Plant)' : 'Party Dispatch',
        'Vehicle Number': d.vehicle_number || '',
        'Status': (d.status || '').toUpperCase(),
        'Destination': d.destination || '',
        'Origin Location': d.from_location || 'Jospo E41',
        'Total Quantity (pcs)': calculateTotalQty(d.dispatch_items),
        'Models Breakdown': itemsSummary,
        'Driver': log.driver_name ? `${log.driver_name}${log.driver_phone ? ` (${log.driver_phone})` : ''}` : '',
        'Transporter': log.transporter_name || '',
        'LR / Bilty No': log.lr_number || '',
        'E-Way Bill No': log.eway_bill_no || '',
        'Invoice No': log.invoice_number || '',
        'Verified Serials': serials.map((s) => `#${s.serial_number}`).join(', '),
        'Created By': d.employees?.name || 'Staff',
        'Remarks': cleanDispatchRemarks(d.remarks || '').split('Verified Box Serials:')[0].trim(),
      };
    });

    const dateStr = getTodayIST();
    await exportToExcel(rows, `Jospo_Dispatches_${dateStr}`, 'Dispatches');
    showToast(`Exported ${rows.length} dispatch records to Excel`, 'success');
  };

  // Status Badge Component
  const renderStatusBadge = (status) => {
    switch (status) {
      case 'confirmed':
        return <span className="badge-success">Confirmed</span>;
      case 'draft':
        return <span className="badge-warning">Draft</span>;
      case 'cancelled':
        return <span className="badge-danger">Cancelled</span>;
      default:
        return <span className="badge-info">{status}</span>;
    }
  };

  const isAdmin = employee?.role === 'admin' || isOwner;

  return (
    <AppShell allowedRoles={['admin', 'dispatch']}>
      <div className={challanModalDispatch ? 'space-y-6 print:hidden' : 'space-y-6'}>
        {/* Top Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <div className="flex items-center space-x-2.5">
              <h1 className="text-2xl sm:text-3xl font-extrabold text-gray-900 tracking-tight">
                {activePlant === ALL_PLANTS_ID ? 'Dispatches & Transfers (All Plants)' : `${activePlant} Dispatches & Transfers`}
              </h1>
              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold ${
                activePlant === ALL_PLANTS_ID
                  ? 'bg-purple-100 text-purple-800 border border-purple-200'
                  : 'bg-indigo-100 text-indigo-800 border border-indigo-200'
              }`}>
                {activePlant === ALL_PLANTS_ID ? '🌐 All Plants' : `🏭 ${activePlant}`}
              </span>
            </div>
            <p className="mt-1 text-sm text-gray-600">
              {activePlant === ALL_PLANTS_ID
                ? 'Overview of outward dispatches and vehicle inward entries across all facilities.'
                : isInwardSupported
                  ? `Outward dispatches and incoming vehicle inward entries for ${activePlant} facility.`
                  : `Outward shipments for ${activePlant} facility.`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => {
                setSerialLookupQuery('');
                setSerialLookupResults([]);
                setSerialLookupSearched(false);
                setShowSerialLookupModal(true);
              }}
              className="btn-secondary text-sm inline-flex items-center space-x-1.5 border-indigo-200 text-indigo-700 bg-indigo-50/70 hover:bg-indigo-100"
              title="Find which truck & party received a specific cooler serial number"
            >
              <span>🔍</span>
              <span>Serial Lookup</span>
            </button>
            <button
              type="button"
              onClick={() => {
                fetchDispatches(true);
                if (isInwardSupported) fetchInwardReceipts(true);
              }}
              disabled={refreshing || loading || loadingInward}
              className="btn-secondary text-sm inline-flex items-center space-x-1.5"
              title="Refresh dispatches and vehicle inward records"
            >
              <svg
                className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`}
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
              <span className="hidden sm:inline">Refresh</span>
            </button>
            {isInwardSupported && (
              <Link
                href="/dispatch/inward"
                className="btn-secondary text-sm inline-flex items-center space-x-1.5 border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 font-bold shadow-xs"
              >
                <span>📥</span>
                <span>+ Vehicle Inward (Gadi Aayi)</span>
              </Link>
            )}
            <Link
              href="/dispatch/new"
              className="btn-primary text-sm inline-flex items-center space-x-2 shadow-sm"
            >
              <span className="text-base">📦</span>
              <span>+ New Dispatch</span>
            </Link>
          </div>
        </div>

        {/* Stats Row */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <StatsCard
            title={activePlant === ALL_PLANTS_ID ? 'Total Dispatches' : `${activePlant} Dispatches`}
            value={stats.total}
            icon="🚚"
            color="indigo"
            subtitle={activePlant === ALL_PLANTS_ID ? 'Across all plants' : `From ${activePlant} Plant`}
          />
          <StatsCard
            title="Today's Confirmed"
            value={stats.confirmedToday}
            icon="✅"
            color="green"
            subtitle="Dispatched today"
          />
          <StatsCard
            title="Pending Drafts"
            value={stats.drafts}
            icon="⏳"
            color="yellow"
            subtitle="Awaiting confirmation"
          />
          <StatsCard
            title="Confirmed Units"
            value={stats.totalUnitsDispatched}
            icon="❄️"
            color="blue"
            subtitle="Coolers dispatched"
          />
        </div>

        {/* Incoming Co-Loading Vehicles Alert Banner */}
        {incomingCoLoadVehicles.length > 0 && (
          <div className="bg-gradient-to-r from-amber-500/10 via-amber-50 to-orange-500/10 border-2 border-amber-300 rounded-2xl p-4 sm:p-5 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-3">
              <div className="flex items-center space-x-2.5">
                <span className="text-2xl">🚚</span>
                <div>
                  <h3 className="text-base font-extrabold text-amber-950 flex items-center space-x-2">
                    <span>Part-Loaded Vehicles Arriving for Co-Loading</span>
                    <span className="px-2 py-0.5 rounded-full text-xs font-black bg-amber-500 text-white shadow-xs">
                      {incomingCoLoadVehicles.length} {incomingCoLoadVehicles.length === 1 ? 'Vehicle' : 'Vehicles'}
                    </span>
                  </h3>
                  <p className="text-xs text-amber-800">
                    {activePlant === ALL_PLANTS_ID
                      ? 'Partially loaded vehicles awaiting secondary loading at their designated next plant.'
                      : `These vehicles are arriving at ${activePlant} to load remaining items for party dispatch.`}
                  </p>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {incomingCoLoadVehicles.map((v) => {
                const originPlant = normalizePlant(v.from_location);
                const nextPlant = resolveNextLoadingPlant(v) || 'Second Plant';
                const loadedQty = calculateTotalQty(v.dispatch_items);
                return (
                  <div
                    key={v.id}
                    className="bg-white/90 backdrop-blur-xs border border-amber-200 rounded-xl p-3.5 shadow-xs flex flex-col justify-between"
                  >
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <span className="font-mono font-black text-sm bg-gray-100 px-2 py-0.5 rounded text-gray-900 border border-gray-200">
                          {v.vehicle_number}
                        </span>
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                          ⏳ Part Loaded
                        </span>
                      </div>
                      <div className="text-xs space-y-1 text-gray-600 mb-3">
                        <div className="flex items-center justify-between">
                          <span className="text-gray-500">Route:</span>
                          <span className="font-semibold text-gray-800 truncate max-w-[170px]" title={`${getDispatchLoadedPlants(v).join(' ➔ ')} ➔ ${nextPlant}`}>
                            {getDispatchLoadedPlants(v).join(' ➔ ')} ➔ {nextPlant}
                          </span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-gray-500">Destination Party:</span>
                          <span className="font-bold text-gray-900 truncate max-w-[150px]">{v.destination}</span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-gray-500">Loaded Prior Stops:</span>
                          <span className="font-extrabold text-indigo-700">{loadedQty} pcs</span>
                        </div>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-amber-100 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setViewDetailsModal(v)}
                        className="text-xs text-gray-600 hover:text-gray-900 underline font-medium"
                      >
                        View Items
                      </button>
                      <button
                        type="button"
                        onClick={() => setCoLoadingModalData(v)}
                        className="btn-primary text-xs py-1.5 px-3 bg-amber-600 hover:bg-amber-700 text-white font-bold inline-flex items-center space-x-1.5 shadow-sm"
                      >
                        <span>➕ Load Models</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Main Tabs: Outward Dispatches vs Vehicle Inward (Gadi Aayi) */}
        <div className="flex border-b border-gray-200 gap-3 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('outward')}
            className={`pb-3 px-3 text-sm font-bold border-b-2 flex items-center space-x-2 whitespace-nowrap transition-all ${
              activeTab === 'outward'
                ? 'border-primary-600 text-primary-700 font-extrabold'
                : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            <span className="text-base">🚚</span>
            <span>Outward Dispatches ({filteredDispatches.length})</span>
          </button>

          {isInwardSupported && (
            <button
              type="button"
              onClick={() => setActiveTab('inward')}
              className={`pb-3 px-3 text-sm font-bold border-b-2 flex items-center space-x-2 whitespace-nowrap transition-all ${
                activeTab === 'inward'
                  ? 'border-emerald-600 text-emerald-700 font-extrabold'
                  : 'border-transparent text-gray-500 hover:text-gray-700'
              }`}
            >
              <span className="text-base">📥</span>
              <span>Vehicle Inward (Gadi Aayi)</span>
              <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800">
                {filteredInwardReceipts.length}
              </span>
            </button>
          )}
        </div>

        {/* OUTWARD DISPATCHES TAB */}
        {activeTab === 'outward' && (
          <>
            {/* Filters and Controls Card */}
            <div className="card space-y-4">
          {/* Status & Category Tabs & Search */}
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {/* Status Filter Tabs */}
              <div className="inline-flex p-1 bg-gray-100 rounded-xl space-x-1 overflow-x-auto max-w-full">
                {[
                  { id: 'all', label: 'All Dispatches' },
                  { id: 'draft', label: 'Drafts' },
                  { id: 'confirmed', label: 'Confirmed' },
                  { id: 'cancelled', label: 'Cancelled' },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setStatusFilter(tab.id)}
                    className={`px-3 py-1.5 text-xs sm:text-sm font-semibold rounded-lg transition-colors whitespace-nowrap ${
                      statusFilter === tab.id
                        ? 'bg-white text-primary-700 shadow-sm'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Category Filter Tabs */}
              <div className="inline-flex p-1 bg-gray-100 rounded-xl space-x-1 overflow-x-auto">
                {[
                  { id: 'all', label: 'All Categories' },
                  { id: 'party', label: '🏢 Party' },
                  { id: 'local', label: '🏭 Local Plant' },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setTypeFilter(tab.id)}
                    className={`px-3 py-1.5 text-xs sm:text-sm font-semibold rounded-lg transition-colors whitespace-nowrap ${
                      typeFilter === tab.id
                        ? 'bg-white text-primary-700 shadow-sm'
                        : 'text-gray-600 hover:text-gray-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Search Input */}
            <div className="relative flex-1 md:max-w-xs">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-gray-400">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
              </div>
              <input
                type="text"
                placeholder="Search vehicle, destination, party, plant..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="input-field pl-9 text-xs sm:text-sm py-1.5"
              />
            </div>
          </div>

          {/* Date Range Picker */}
          <div className="pt-3 border-t border-gray-100 flex flex-wrap items-center gap-3 text-xs sm:text-sm">
            <span className="font-medium text-gray-700">Filter by Date:</span>
            <div className="flex items-center space-x-2">
              <label htmlFor="dateFrom" className="text-gray-500">From:</label>
              <input
                id="dateFrom"
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="px-2.5 py-1 text-xs border border-gray-300 rounded-md focus:ring-1 focus:ring-primary-500"
              />
            </div>
            <div className="flex items-center space-x-2">
              <label htmlFor="dateTo" className="text-gray-500">To:</label>
              <input
                id="dateTo"
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="px-2.5 py-1 text-xs border border-gray-300 rounded-md focus:ring-1 focus:ring-primary-500"
              />
            </div>
            <div className="ml-auto flex items-center space-x-3">
              {(dateFrom || dateTo || searchTerm || statusFilter !== 'all' || typeFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setDateFrom('');
                    setDateTo('');
                    setSearchTerm('');
                    setStatusFilter('all');
                    setTypeFilter('all');
                  }}
                  className="text-xs text-primary-600 hover:text-primary-800 font-semibold underline"
                >
                  Clear all filters
                </button>
              )}
              <button
                type="button"
                onClick={handleExportExcel}
                disabled={loading || !filteredDispatches.length}
                className="btn-success text-xs py-1.5 px-3 inline-flex items-center space-x-1 shadow-xs font-semibold"
                title="Download filtered dispatches as Excel spreadsheet"
              >
                <span>📥</span>
                <span>Export Excel</span>
              </button>
            </div>
          </div>
        </div>

        {/* Dispatches Table */}
        <div className="card overflow-hidden p-0 border border-gray-200">
          {loading ? (
            <div className="py-16 text-center">
              <LoadingSpinner message="Loading dispatch records..." size="md" />
            </div>
          ) : filteredDispatches.length === 0 ? (
            <div className="py-16 text-center px-4">
              <div className="w-14 h-14 rounded-2xl bg-gray-100 text-gray-400 flex items-center justify-center text-2xl mx-auto mb-3">
                🚚
              </div>
              <h3 className="text-base font-bold text-gray-900 mb-1">No Dispatches Found</h3>
              <p className="text-xs text-gray-500 max-w-sm mx-auto mb-5">
                {searchTerm || dateFrom || dateTo || statusFilter !== 'all'
                  ? 'No dispatches match your current filter settings. Try clearing the filters.'
                  : 'No dispatch records have been created yet. Create a new dispatch with QR scanning.'}
              </p>
              <Link href="/dispatch/new" className="btn-primary text-xs py-2 px-4 inline-flex items-center space-x-2">
                <span>+ Create First Dispatch</span>
              </Link>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200 text-sm">
                <thead className="bg-gray-50/80">
                  <tr>
                    <th scope="col" className="w-10 px-3 py-3 text-center text-xs font-semibold text-gray-500 uppercase tracking-wider">
                      {/* Expansion chevron */}
                    </th>
                    <th scope="col" className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                      Date
                    </th>
                    <th scope="col" className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                      Vehicle Number
                    </th>
                    <th scope="col" className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                      Route
                    </th>
                    <th scope="col" className="px-4 py-3 text-center text-xs font-semibold text-gray-600 uppercase tracking-wider">
                      Total Qty
                    </th>
                    <th scope="col" className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase tracking-wider">
                      Status
                    </th>
                    <th scope="col" className="px-4 py-3 text-right text-xs font-semibold text-gray-600 uppercase tracking-wider">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 bg-white">
                  {filteredDispatches.map((dispatch) => {
                    const isExpanded = expandedRows.has(dispatch.id);
                    const totalQty = calculateTotalQty(dispatch.dispatch_items);
                    const itemCount = dispatch.dispatch_items?.length || 0;

                    return (
                      <React.Fragment key={dispatch.id}>
                        <tr
                          className={`hover:bg-primary-50/30 transition-colors cursor-pointer ${
                            isExpanded ? 'bg-primary-50/20' : ''
                          }`}
                          onClick={() => toggleRowExpansion(dispatch.id)}
                        >
                          {/* Expansion arrow */}
                          <td className="px-3 py-3.5 text-center text-gray-400">
                            <span
                              className={`inline-block transition-transform duration-200 text-xs ${
                                isExpanded ? 'transform rotate-90 text-primary-600 font-bold' : ''
                              }`}
                            >
                              ▶
                            </span>
                          </td>

                          {/* Date */}
                          <td className="whitespace-nowrap px-4 py-3.5 text-gray-900 font-medium">
                            <div>{dispatch.dispatch_date}</div>
                            <div className="text-[11px] text-gray-500">
                              by {dispatch.employees?.name || 'Staff'}
                            </div>
                          </td>

                          {/* Vehicle Number */}
                          <td className="whitespace-nowrap px-4 py-3.5">
                            <span className="font-mono font-bold text-gray-900 bg-gray-100 px-2 py-0.5 rounded border border-gray-200">
                              {dispatch.vehicle_number}
                            </span>
                            <div className="text-[10px] font-mono text-gray-500 mt-1">
                              {resolveDispatchChallanNumber(dispatch)}
                            </div>
                          </td>

                          {/* Route: From -> Destination */}
                          <td className="px-4 py-3.5 text-gray-700">
                            <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 font-medium">
                              {resolveDispatchType(dispatch) === 'local' ? (
                                <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200 w-fit">
                                  🏭 Local Plant
                                </span>
                              ) : (
                                <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200 w-fit">
                                  🏢 Party
                                </span>
                              )}
                              {(() => {
                                const cl = getCoLoadingBadge(dispatch);
                                if (!cl) return null;
                                return (
                                  <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold border w-fit ${cl.badgeClass}`}>
                                    <span>{cl.icon}</span>
                                    <span className="ml-1">{cl.shortLabel}</span>
                                  </span>
                                );
                              })()}
                              <div className="flex items-center space-x-1.5 text-xs">
                                <span className="text-gray-500">{dispatch.from_location}</span>
                                <span className="text-primary-600">→</span>
                                <span className="text-gray-900 font-semibold">{dispatch.destination}</span>
                              </div>
                            </div>
                            {(() => {
                              const noteText = cleanDispatchRemarks(dispatch.remarks).split('Verified Box Serials:')[0].trim();
                              return noteText ? (
                                <p className="text-xs text-gray-500 truncate max-w-xs mt-1">
                                  Note: {noteText}
                                </p>
                              ) : null;
                            })()}
                          </td>

                          {/* Total Quantity */}
                          <td className="whitespace-nowrap px-4 py-3.5 text-center">
                            <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-gray-100 text-gray-800 border border-gray-200">
                              {totalQty} pcs
                            </span>
                            <span className="block text-[10px] text-gray-500 mt-0.5">
                              {itemCount} model{itemCount !== 1 ? 's' : ''}
                            </span>
                          </td>

                          {/* Status */}
                          <td className="whitespace-nowrap px-4 py-3.5">
                            {renderStatusBadge(dispatch.status)}
                          </td>

                          {/* Action Buttons (Stop propagation so row click toggles expansion) */}
                          <td
                            className="whitespace-nowrap px-4 py-3.5 text-right text-xs"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="flex items-center justify-end space-x-2">
                              {/* Co-Loading action for secondary/tertiary plant */}
                              {dispatch.status === 'confirmed' &&
                                isCoLoadingDispatch(dispatch) &&
                                (resolveCoLoadingStatus(dispatch) === 'part_loaded' ? (
                                  (activePlant === ALL_PLANTS_ID || resolveNextLoadingPlant(dispatch) === activePlant) && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setCoLoadingTargetPlant(resolveNextLoadingPlant(dispatch));
                                        setCoLoadingModalData(dispatch);
                                      }}
                                      className="px-2.5 py-1 text-xs font-bold text-amber-900 bg-amber-100 hover:bg-amber-200 border border-amber-300 rounded-md transition-colors inline-flex items-center space-x-1 shadow-xs"
                                      title={`Complete secondary loading at ${resolveNextLoadingPlant(dispatch) || 'second plant'}`}
                                    >
                                      <span>➕ Load Models</span>
                                    </button>
                                  )
                                ) : (
                                  (activePlant === ALL_PLANTS_ID || activePlant !== normalizePlant(dispatch.from_location)) && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const target = activePlant !== ALL_PLANTS_ID ? activePlant : (resolveSecondPlant(dispatch) || 'D4');
                                        setCoLoadingTargetPlant(target);
                                        setCoLoadingModalData(dispatch);
                                      }}
                                      className="px-2 py-1 text-xs font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-md transition-colors inline-flex items-center space-x-1"
                                      title="Edit models loaded at this plant or offload coolers"
                                    >
                                      <span>✏️ Edit {activePlant !== ALL_PLANTS_ID ? activePlant : 'Stop'} Load</span>
                                    </button>
                                  )
                                ))}

                              {/* Details button always available */}
                              <button
                                type="button"
                                onClick={() => setViewDetailsModal(dispatch)}
                                className="px-2.5 py-1 text-xs font-medium text-gray-700 hover:text-gray-900 bg-gray-100 hover:bg-gray-200 rounded-md transition-colors"
                              >
                                Details
                              </button>

                              {/* Gate Pass button */}
                              <button
                                type="button"
                                onClick={() => setChallanModalDispatch(dispatch)}
                                className="px-2.5 py-1 text-xs font-semibold text-primary-700 hover:text-primary-800 bg-primary-50 hover:bg-primary-100 rounded-md transition-colors border border-primary-200 inline-flex items-center space-x-1"
                                title="Print Delivery Challan & Gate Pass"
                              >
                                <span>🖨️ Gate Pass</span>
                              </button>

                              {/* Draft actions: Edit, Confirm, Delete */}
                              {dispatch.status === 'draft' && (
                                <>
                                  <Link
                                    href={`/dispatch/new?id=${dispatch.id}`}
                                    className="px-2.5 py-1 text-xs font-medium text-primary-700 hover:text-primary-800 bg-primary-50 hover:bg-primary-100 rounded-md transition-colors"
                                  >
                                    Edit
                                  </Link>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmModalData(dispatch)}
                                    className="px-2.5 py-1 text-xs font-medium text-emerald-700 hover:text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-md transition-colors border border-emerald-200"
                                  >
                                    Confirm
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setDeleteModalData(dispatch)}
                                    className="px-2 py-1 text-xs font-medium text-rose-700 hover:text-rose-800 bg-rose-50 hover:bg-rose-100 rounded-md transition-colors"
                                    title="Delete Draft"
                                  >
                                    🗑️
                                  </button>
                                </>
                              )}

                              {/* Confirmed actions: Admin Edit, Cancel & Delete */}
                              {dispatch.status === 'confirmed' && isAdmin && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleOpenEditDispatch(dispatch)}
                                    className="px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:text-indigo-900 bg-indigo-50 hover:bg-indigo-100 rounded-md transition-colors border border-indigo-200 inline-flex items-center space-x-1"
                                    title="Edit dispatch details or loaded items"
                                  >
                                    <span>✏️</span>
                                    <span>Edit</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setCancelModalData(dispatch);
                                      setCancelReason('');
                                    }}
                                    className="px-2.5 py-1 text-xs font-semibold text-amber-800 hover:text-amber-950 bg-amber-50 hover:bg-amber-100 rounded-md transition-colors border border-amber-200 inline-flex items-center space-x-1"
                                    title="Cancel confirmed dispatch & reverse stock"
                                  >
                                    <span>🚫 Cancel</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setDeleteModalData(dispatch)}
                                    className="px-2.5 py-1 text-xs font-semibold text-rose-700 hover:text-rose-800 bg-rose-50 hover:bg-rose-100 rounded-md transition-colors border border-rose-200 inline-flex items-center space-x-1"
                                    title="Delete Confirmed Dispatch"
                                  >
                                    <span>🗑️</span>
                                    <span>Delete Dispatch</span>
                                  </button>
                                </>
                              )}

                              {/* Cancelled actions: Admin Delete only (cancelled dispatches cannot be edited) */}
                              {dispatch.status === 'cancelled' && isAdmin && (
                                <button
                                  type="button"
                                  onClick={() => setDeleteModalData(dispatch)}
                                  className="px-2.5 py-1 text-xs font-semibold text-rose-700 hover:text-rose-800 bg-rose-50 hover:bg-rose-100 rounded-md transition-colors border border-rose-200 inline-flex items-center space-x-1"
                                  title="Delete Cancelled Dispatch"
                                >
                                  <span>🗑️</span>
                                  <span>Delete Dispatch</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>

                        {/* Collapsible Row: Model-wise Item Breakdown */}
                        {isExpanded && (
                          <tr className="bg-gray-50/70 border-b border-gray-200 animate-fadeIn">
                            <td colSpan={7} className="px-6 py-4">
                              <div className="bg-white rounded-lg border border-gray-200 p-4 shadow-sm">
                                <div className="flex items-center justify-between mb-3 border-b border-gray-100 pb-2">
                                  <h4 className="text-xs font-bold uppercase tracking-wider text-gray-700 flex items-center space-x-1.5">
                                    <span>📦 Dispatch Items Breakdown</span>
                                    <span className="text-gray-400 font-normal">
                                      ({dispatch.dispatch_items?.length || 0} unique models)
                                    </span>
                                  </h4>
                                  <span className="text-xs font-bold text-gray-900">
                                    Total: {totalQty} Units
                                  </span>
                                </div>

                                {isCoLoadingDispatch(dispatch) && (
                                  <div className="mb-3 p-2.5 rounded-lg bg-amber-50/80 border border-amber-200 text-xs flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex items-center space-x-2">
                                      <span className="font-bold text-amber-900">Multi-Plant Route:</span>
                                      <span className="font-semibold text-gray-800">
                                        {formatCoLoadingRoute(dispatch)}
                                      </span>
                                    </div>
                                    <div>
                                      {resolveCoLoadingStatus(dispatch) === 'part_loaded' ? (
                                        <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-200 text-amber-900 border border-amber-300">
                                          ⏳ Part Loaded
                                        </span>
                                      ) : (
                                        <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                                          ✅ Fully Loaded
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                )}

                                {(!dispatch.dispatch_items || dispatch.dispatch_items.length === 0) ? (
                                  <p className="text-xs text-gray-500 italic py-2">
                                    No items recorded for this dispatch yet.
                                  </p>
                                ) : (
                                  <div className="overflow-x-auto">
                                    <table className="min-w-full divide-y divide-gray-100 text-xs">
                                      <thead>
                                        <tr className="text-gray-500 text-left">
                                          <th className="py-1.5 px-3 font-semibold uppercase">Model Code</th>
                                          <th className="py-1.5 px-3 font-semibold uppercase">Model Name</th>
                                          <th className="py-1.5 px-3 font-semibold uppercase">Loaded At Plant</th>
                                          <th className="py-1.5 px-3 font-semibold uppercase text-right">Quantity</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-gray-100">
                                        {dispatch.dispatch_items.map((item, idx) => (
                                          <tr key={item.id || idx} className="hover:bg-gray-50">
                                            <td className="py-2 px-3 font-mono font-bold text-primary-700">
                                              {item.cooler_models?.code || '—'}
                                            </td>
                                            <td className="py-2 px-3">
                                              <span className="font-bold text-gray-900 block">{item.cooler_models?.name || 'Cooler Model'}</span>
                                              <span className="font-mono text-gray-400 text-[10px]">{item.cooler_models?.code}</span>
                                            </td>
                                            <td className="py-2 px-3">
                                              <span className="inline-flex items-center px-2 py-0.5 rounded text-[11px] font-bold bg-gray-100 text-gray-800 border border-gray-200">
                                                🏭 {resolveItemLoadedPlant(item, dispatch)}
                                              </span>
                                            </td>
                                            <td className="py-2 px-3 text-right font-extrabold text-gray-900">
                                              {item.quantity} pcs
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                )}

                                {dispatch.cancellation_reason && (
                                  <div className="mt-3 p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                                    <span className="font-bold">Cancellation Reason:</span> {dispatch.cancellation_reason}
                                    {dispatch.cancelled_by_employee?.name && (
                                      <span className="block text-[11px] text-rose-600 mt-0.5">
                                        Cancelled by: {dispatch.cancelled_by_employee.name}
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {hasMoreDispatches && !loading && (
            <div className="pt-4 border-t border-gray-100 flex justify-center">
              <button
                type="button"
                onClick={loadMoreDispatches}
                disabled={loadingMore}
                className="btn-secondary text-xs py-2 px-5 inline-flex items-center space-x-2"
              >
                <span>{loadingMore ? 'Loading older dispatches...' : 'Load Older Dispatches'}</span>
              </button>
            </div>
          )}
        </div>
      </>
    )}

    {/* VEHICLE INWARD (GADI AAYI) TAB */}
    {activeTab === 'inward' && (
      <div className="space-y-4">
        <div className="card space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-gray-100">
            <div>
              <h2 className="text-base font-bold text-gray-900 flex items-center space-x-2">
                <span>📥 Vehicle Inward History (Gadi Aayi — Manual / Scan)</span>
                {activePlant !== ALL_PLANTS_ID && (
                  <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                    Plant: {activePlant}
                  </span>
                )}
              </h2>
              <p className="text-xs text-gray-500 mt-0.5">
                Jo gadiyan plant par aayi hain unka record aur +stock history yahan dikhega. Edit ya Delete karne par warehouse stock automatically update hoga.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportInwardExcel}
                disabled={filteredInwardReceipts.length === 0}
                className="btn-secondary text-xs py-1.5 px-3"
              >
                📊 Excel Export
              </button>
              <button
                type="button"
                onClick={() => fetchInwardReceipts(true)}
                disabled={loadingInward}
                className="btn-secondary text-xs py-1.5 px-3"
              >
                {loadingInward ? 'Refreshing...' : '🔄 Refresh'}
              </button>
              <Link
                href="/dispatch/inward"
                className="btn-success text-xs py-2 px-3.5 font-bold shadow-xs"
              >
                📥 + Add Gadi (Scan / Manual)
              </Link>
            </div>
          </div>

          {/* Filter Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
            <input
              type="text"
              placeholder="🔍 Vehicle no, source, model, serial..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="input-field text-xs sm:col-span-2"
            />
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="input-field text-xs"
              title="From date"
            />
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="input-field text-xs"
              title="To date"
            />
          </div>

          {loadingInward && filteredInwardReceipts.length === 0 ? (
            <div className="py-10 text-center">
              <LoadingSpinner message="Loading Vehicle Inward records..." size="md" />
            </div>
          ) : filteredInwardReceipts.length === 0 ? (
            <div className="text-center py-12 px-4 border-2 border-dashed border-gray-200 rounded-xl bg-gray-50">
              <div className="w-14 h-14 mx-auto mb-3 rounded-full bg-emerald-100 flex items-center justify-center text-2xl text-emerald-700">
                📥
              </div>
              <h3 className="text-sm font-bold text-gray-900">Abhi koi Vehicle Inward record nahi hai</h3>
              <p className="text-xs text-gray-500 mt-1 max-w-md mx-auto">
                Jab kisi plant par koi gadi aaye, upar &quot;+ Add Gadi (Scan / Manual)&quot; button dabakar QR scan ya manual models se stock add karein.
              </p>
              <Link
                href="/dispatch/inward"
                className="btn-success text-xs py-2 px-4 mt-4 inline-flex items-center space-x-1.5 font-bold"
              >
                <span>📥 + Record First Vehicle Inward</span>
              </Link>
            </div>
          ) : (
            <div className="overflow-x-auto -mx-4 sm:mx-0">
              <table className="min-w-full divide-y divide-gray-200 text-xs">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="w-8 px-3 py-3"></th>
                    <th className="px-3.5 py-3 text-left font-bold text-gray-500 uppercase">Date</th>
                    <th className="px-3.5 py-3 text-left font-bold text-gray-500 uppercase">Vehicle No</th>
                    <th className="px-3.5 py-3 text-left font-bold text-gray-500 uppercase">From ➔ Receiving Plant</th>
                    <th className="px-3.5 py-3 text-center font-bold text-gray-500 uppercase">Qty Added</th>
                    <th className="px-3.5 py-3 text-right font-bold text-gray-500 uppercase">Actions</th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-100">
                  {filteredInwardReceipts.map((entry) => {
                    const isExpanded = expandedInwardRows.has(entry.id);
                    const src = resolveInwardSource(entry);
                    const recvPlant = entry.receiving_plant || resolveInwardPlant(entry);
                    const totalQty = calculateTotalQty(entry.dispatch_items);
                    const serials = entry.inward_serials || resolveInwardSerialsList(entry);
                    return (
                      <React.Fragment key={entry.id}>
                        <tr
                          onClick={() => toggleInwardRowExpansion(entry.id)}
                          className="hover:bg-emerald-50/30 cursor-pointer transition-colors"
                        >
                          <td className="px-3 py-3 text-center text-gray-400">
                            <span className={`inline-block transition-transform ${isExpanded ? 'rotate-90 text-emerald-700 font-bold' : ''}`}>
                              ▶
                            </span>
                          </td>
                          <td className="px-3.5 py-3 whitespace-nowrap">
                            <div className="font-bold text-gray-900">{entry.dispatch_date}</div>
                            <div className="text-[10px] text-gray-500">by {entry.employees?.name || 'Staff'}</div>
                          </td>
                          <td className="px-3.5 py-3 whitespace-nowrap font-mono font-bold text-gray-900">
                            <span className="bg-gray-100 px-2 py-0.5 rounded border border-gray-200">
                              {entry.vehicle_number}
                            </span>
                          </td>
                          <td className="px-3.5 py-3">
                            <div className="flex flex-wrap items-center gap-1.5 font-bold">
                              <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[11px]">
                                {src.sourceType === 'plant' ? `🏭 ${src.sourceName}` : src.sourceType === 'party_return' ? `🔄 ${src.sourceName}` : `🚛 ${src.sourceName}`}
                              </span>
                              <span className="text-emerald-600">➔</span>
                              <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 border border-emerald-200 text-[11px]">
                                📥 {recvPlant}
                              </span>
                            </div>
                            {entry.clean_notes && (
                              <div className="text-[11px] text-gray-500 truncate max-w-xs mt-1">
                                Note: {entry.clean_notes}
                              </div>
                            )}
                          </td>
                          <td className="px-3.5 py-3 text-center whitespace-nowrap">
                            <span className="px-2.5 py-1 rounded-full font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-200">
                              +{totalQty} pcs
                            </span>
                            <div className="text-[10px] text-gray-500 mt-0.5">
                              {(entry.dispatch_items || []).length} model{(entry.dispatch_items || []).length !== 1 ? 's' : ''}
                            </div>
                          </td>
                          <td className="px-3.5 py-3 whitespace-nowrap text-right space-x-1.5" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => setViewInwardModal(entry)}
                              className="px-2 py-1 text-xs font-semibold text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-md"
                            >
                              Details
                            </button>
                            <Link
                              href={`/dispatch/inward?id=${entry.id}`}
                              className="px-2 py-1 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-md inline-flex items-center"
                            >
                              ✏️ Edit
                            </Link>
                            <button
                              type="button"
                              onClick={() => setDeleteInwardModal(entry)}
                              className="px-2 py-1 text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 rounded-md"
                              title="Delete Vehicle Inward & reverse added stock"
                            >
                              🗑️
                            </button>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="bg-emerald-50/20">
                            <td colSpan={6} className="px-6 py-3">
                              <div className="bg-white border border-emerald-200 rounded-xl p-3 space-y-2">
                                <div className="text-[11px] font-bold uppercase text-emerald-900">
                                  Models Received in {entry.vehicle_number} (+{totalQty} pcs to {recvPlant})
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                  {(entry.dispatch_items || []).map((item, idx) => (
                                    <div key={item.id || idx} className="flex items-center justify-between p-2 rounded-lg bg-gray-50 border border-gray-200">
                                      <div>
                                        <span className="font-mono font-bold text-indigo-700 mr-1.5">{item.cooler_models?.code}</span>
                                        <span className="text-gray-800 font-medium">{item.cooler_models?.name}</span>
                                      </div>
                                      <span className="font-extrabold text-emerald-700">+{item.quantity} pcs</span>
                                    </div>
                                  ))}
                                </div>
                                {serials.length > 0 && (
                                  <div className="pt-1 border-t border-gray-100">
                                    <span className="text-[10px] font-bold text-gray-600 uppercase">Scanned Serials ({serials.length}): </span>
                                    <span className="font-mono text-[10px] text-indigo-700">
                                      {serials.map((s) => `${s.model_code ? `${s.model_code} ` : ''}#${s.serial_number}`).join(', ')}
                                    </span>
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    )}

    {/* Modal: Vehicle Inward Details */}
    {viewInwardModal && (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-fadeIn">
        <div className="card max-w-lg w-full p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
          <div className="flex items-center justify-between border-b border-gray-100 pb-3">
            <div>
              <h3 className="text-lg font-bold text-gray-900">📥 Vehicle Inward Details</h3>
              <p className="text-xs text-gray-500">
                {viewInwardModal.vehicle_number} · {viewInwardModal.dispatch_date}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setViewInwardModal(null)}
              className="text-gray-400 hover:text-gray-600 font-bold p-1"
            >
              ✕
            </button>
          </div>
          <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-3 text-xs space-y-1.5">
            <div className="flex justify-between">
              <span className="text-gray-600">Source:</span>
              <span className="font-bold text-gray-900">{resolveInwardSource(viewInwardModal).sourceName}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-600">Added To Plant:</span>
              <span className="font-extrabold text-emerald-800">🏭 {viewInwardModal.receiving_plant || resolveInwardPlant(viewInwardModal)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-600">Entered By:</span>
              <span className="font-semibold text-gray-900">{viewInwardModal.employees?.name || 'Staff'}</span>
            </div>
            {viewInwardModal.clean_notes && (
              <div className="pt-1 border-t border-emerald-200/70">
                <span className="text-gray-600">Remarks: </span>
                <span className="font-medium text-gray-900">{viewInwardModal.clean_notes}</span>
              </div>
            )}
          </div>
          <div className="border border-gray-200 rounded-xl overflow-hidden text-xs">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50 font-bold text-gray-600">
                <tr>
                  <th className="px-3 py-2 text-left">Model</th>
                  <th className="px-3 py-2 text-right">Added Qty</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 bg-white">
                {(viewInwardModal.dispatch_items || []).map((it, i) => (
                  <tr key={it.id || i}>
                    <td className="px-3 py-2">
                      <span className="font-mono font-bold text-indigo-700 mr-1.5">{it.cooler_models?.code}</span>
                      <span className="text-gray-800">{it.cooler_models?.name}</span>
                    </td>
                    <td className="px-3 py-2 text-right font-extrabold text-emerald-700">+{it.quantity} pcs</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(viewInwardModal.inward_serials || []).length > 0 && (
            <div className="p-3 bg-indigo-50/60 border border-indigo-200 rounded-xl text-xs">
              <div className="font-bold text-indigo-900 mb-1">
                📦 Scanned Box Serials ({viewInwardModal.inward_serials.length})
              </div>
              <div className="font-mono text-[11px] text-indigo-800 flex flex-wrap gap-1.5">
                {viewInwardModal.inward_serials.map((s, idx) => (
                  <span key={`${s.serial_number}-${idx}`} className="bg-white px-2 py-0.5 rounded border border-indigo-200">
                    {s.model_code ? `${s.model_code} ` : ''}#{s.serial_number}
                  </span>
                ))}
              </div>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Link href={`/dispatch/inward?id=${viewInwardModal.id}`} className="btn-primary text-xs py-2 px-4">
              ✏️ Edit Entry
            </Link>
            <button type="button" onClick={() => setViewInwardModal(null)} className="btn-secondary text-xs py-2 px-4">
              Close
            </button>
          </div>
        </div>
      </div>
    )}

    {/* Modal: Delete Vehicle Inward Confirmation */}
    {deleteInwardModal && (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-fadeIn">
        <div className="card max-w-md w-full p-6 shadow-2xl space-y-4">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center text-xl">
              🗑️
            </div>
            <div>
              <h3 className="text-base font-bold text-gray-900">Delete Vehicle Inward?</h3>
              <p className="text-xs text-gray-500">Added stock will be reversed from warehouse inventory</p>
            </div>
          </div>
          <div className="bg-rose-50 border border-rose-200 rounded-xl p-3 text-xs space-y-1">
            <div><strong>Vehicle:</strong> {deleteInwardModal.vehicle_number}</div>
            <div><strong>Receiving Plant:</strong> {deleteInwardModal.receiving_plant || resolveInwardPlant(deleteInwardModal)}</div>
            <div><strong>Stock Reversal:</strong> -{calculateTotalQty(deleteInwardModal.dispatch_items)} coolers</div>
          </div>
          <div className="flex justify-end space-x-2">
            <button
              type="button"
              onClick={() => setDeleteInwardModal(null)}
              disabled={deletingInward}
              className="btn-secondary text-xs py-2 px-4"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleDeleteInward}
              disabled={deletingInward}
              className="btn-primary bg-rose-600 hover:bg-rose-700 text-xs py-2 px-4 font-bold"
            >
              {deletingInward ? 'Deleting...' : 'Delete & Reverse Stock'}
            </button>
          </div>
        </div>
      </div>
    )}

        {/* Modal: Confirm Dispatch */}
        {confirmModalData && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-fadeIn">
            <div className="card max-w-md w-full p-6 shadow-2xl animate-scaleUp">
              <div className="flex items-center space-x-3 mb-4">
                <div className="w-10 h-10 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center text-xl">
                  ✓
                </div>
                <div>
                  <h3 className="text-lg font-bold text-gray-900">Confirm Dispatch</h3>
                  <p className="text-xs text-gray-500">Atomic Stock Deduction</p>
                </div>
              </div>

              <div className="bg-gray-50 rounded-xl p-3.5 mb-4 border border-gray-200 text-xs space-y-2">
                <div className="flex justify-between">
                  <span className="text-gray-500">Vehicle:</span>
                  <span className="font-mono font-bold text-gray-900">{confirmModalData.vehicle_number}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Destination:</span>
                  <span className="font-semibold text-gray-900">{confirmModalData.destination}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Total Coolers:</span>
                  <span className="font-bold text-primary-700">
                    {calculateTotalQty(confirmModalData.dispatch_items)} pcs
                  </span>
                </div>
              </div>

              <p className="text-xs text-gray-600 mb-6 leading-relaxed">
                Confirming will lock this dispatch and immediately deduct all item quantities from active inventory.
                Are you sure you want to proceed?
              </p>

              <div className="flex justify-end space-x-3">
                <button
                  type="button"
                  onClick={() => setConfirmModalData(null)}
                  disabled={confirming}
                  className="btn-secondary text-xs py-2 px-4"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmDispatch}
                  disabled={confirming}
                  className="btn-success text-xs py-2 px-4 shadow-sm"
                >
                  {confirming ? 'Deducting Stock...' : 'Confirm & Deduct Stock'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal: Cancel Dispatch (Admin Only) */}
        {cancelModalData && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-fadeIn">
            <div className="card max-w-md w-full p-6 shadow-2xl animate-scaleUp">
              <div className="flex items-center space-x-3 mb-4">
                <div className="w-10 h-10 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center text-xl">
                  ⚠️
                </div>
                <div>
                  <h3 className="text-lg font-bold text-gray-900">Cancel Confirmed Dispatch</h3>
                  <p className="text-xs text-rose-600 font-semibold">Stock Reversal Audit</p>
                </div>
              </div>

              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800 mb-4">
                <strong>Attention:</strong> Cancelling this confirmed dispatch will automatically return{' '}
                <strong>{calculateTotalQty(cancelModalData.dispatch_items)} pcs</strong> back to inventory as a{' '}
                <em>dispatch_reversal</em> audit entry.
              </div>

              <div className="mb-4">
                <label className="label text-xs">
                  Reason for Cancellation <span className="text-red-500">*</span>
                </label>
                <textarea
                  rows={3}
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="e.g., Vehicle mechanical failure, wrong order shipment, client cancelled..."
                  className="input-field text-xs"
                />
              </div>

              <div className="flex justify-end space-x-3">
                <button
                  type="button"
                  onClick={() => {
                    setCancelModalData(null);
                    setCancelReason('');
                  }}
                  disabled={cancelling}
                  className="btn-secondary text-xs py-2 px-4"
                >
                  Abort
                </button>
                <button
                  type="button"
                  onClick={handleCancelDispatch}
                  disabled={cancelling || !cancelReason.trim()}
                  className="btn-danger text-xs py-2 px-4 shadow-sm"
                >
                  {cancelling ? 'Reversing Stock...' : 'Cancel Dispatch & Return Stock'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal: Delete Dispatch */}
        {deleteModalData && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-fadeIn">
            <div className="card max-w-sm w-full p-6 shadow-2xl animate-scaleUp text-center">
              <div className="w-12 h-12 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center text-2xl mx-auto mb-3">
                🗑️
              </div>
              <h3 className="text-base font-bold text-gray-900 mb-1">
                {deleteModalData.status === 'confirmed'
                  ? 'Delete Confirmed Dispatch'
                  : deleteModalData.status === 'cancelled'
                  ? 'Delete Cancelled Dispatch'
                  : 'Delete Draft Dispatch'}
              </h3>

              {deleteModalData.status === 'confirmed' ? (
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-900 text-left mb-4 leading-relaxed">
                  <p className="font-bold mb-1">⚠️ Restores Warehouse Inventory</p>
                  Deleting this confirmed dispatch for vehicle{' '}
                  <strong className="font-mono text-gray-900">{deleteModalData.vehicle_number}</strong> will permanently remove the dispatch record and{' '}
                  <strong>automatically return {calculateTotalQty(deleteModalData.dispatch_items)} pcs</strong> back to warehouse stock.
                </div>
              ) : (
                <p className="text-xs text-gray-500 mb-5 leading-relaxed">
                  Are you sure you want to permanently remove dispatch for vehicle{' '}
                  <strong className="font-mono text-gray-800">{deleteModalData.vehicle_number}</strong>? This action cannot be undone.
                </p>
              )}

              <div className="flex justify-center space-x-3">
                <button
                  type="button"
                  onClick={() => setDeleteModalData(null)}
                  disabled={deleting}
                  className="btn-secondary text-xs py-2 px-4"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleDeleteDraft}
                  disabled={deleting}
                  className="btn-danger text-xs py-2 px-4 shadow-sm font-semibold"
                >
                  {deleting
                    ? 'Deleting...'
                    : deleteModalData.status === 'confirmed'
                    ? 'Delete & Return Stock'
                    : 'Delete Dispatch'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal: Edit Dispatch (Admin & Dispatch Staff) */}
        {editDispatchModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-fadeIn">
            <div className="card max-w-3xl w-full p-6 shadow-2xl animate-scaleUp max-h-[92vh] overflow-y-auto">
              <div className="flex items-center justify-between border-b border-gray-100 pb-3 mb-4 sticky top-0 bg-white z-10">
                <div className="flex items-center space-x-2.5">
                  <div className="w-9 h-9 rounded-xl bg-indigo-100 text-indigo-700 flex items-center justify-center text-lg font-bold">
                    ✏️
                  </div>
                  <div>
                    <div className="flex items-center space-x-2">
                      <h3 className="text-base font-bold text-gray-900">
                        Edit Dispatch {editDispatchModal.vehicle_number}
                      </h3>
                      <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                        editDispatchModal.status === 'confirmed'
                          ? 'bg-emerald-100 text-emerald-800'
                          : editDispatchModal.status === 'cancelled'
                          ? 'bg-rose-100 text-rose-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}>
                        {editDispatchModal.status}
                      </span>
                    </div>
                    <p className="text-xs text-gray-500">
                      Origin: <span className="font-semibold text-gray-700">{editFromLocation}</span> • Update vehicle details, adjust loaded coolers, or edit routing
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setEditDispatchModal(null)}
                  className="text-gray-400 hover:text-gray-600 p-1.5 rounded-lg hover:bg-gray-100 transition-colors"
                >
                  ✕
                </button>
              </div>

              <form onSubmit={handleSaveDispatchEdit} className="space-y-5 text-xs">
                {/* Section 1: Vehicle & Route Header */}
                <div className="bg-gray-50/70 p-3.5 rounded-xl border border-gray-200/80 space-y-3">
                  <h4 className="font-bold text-gray-800 text-xs flex items-center space-x-1.5">
                    <span>🚛</span>
                    <span>Vehicle &amp; Dispatch Information</span>
                  </h4>

                  {/* Dispatch Category Selector */}
                  <div>
                    <label className="label text-[11px] mb-1 font-semibold text-gray-700">Dispatch Category <span className="text-red-500">*</span></label>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setEditDispatchType('party')}
                        className={`p-2 rounded-xl border text-left text-xs transition-all flex items-center space-x-2 ${
                          editDispatchType === 'party'
                            ? 'border-blue-500 bg-blue-50 text-blue-900 font-bold ring-1 ring-blue-500'
                            : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                        }`}
                      >
                        <span className="text-base">🏢</span>
                        <div>
                          <div className="font-semibold text-gray-900">Party Dispatch</div>
                          <div className="text-[10px] font-normal text-gray-500">Commercial sale to party / dealer</div>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setEditDispatchType('local');
                          const others = getOtherPlants(editFromLocation);
                          if (normalizePlant(editDestination) === normalizePlant(editFromLocation) || !editDestination) {
                            setEditDestination(others[0]?.id || 'D4');
                          }
                        }}
                        className={`p-2 rounded-xl border text-left text-xs transition-all flex items-center space-x-2 ${
                          editDispatchType === 'local'
                            ? 'border-amber-500 bg-amber-50 text-amber-900 font-bold ring-1 ring-amber-500'
                            : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                        }`}
                      >
                        <span className="text-base">🏭</span>
                        <div>
                          <div className="font-semibold text-gray-900">Local Dispatch</div>
                          <div className="text-[10px] font-normal text-gray-500">Internal transfer between plants</div>
                        </div>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="label text-[11px]">Vehicle Number <span className="text-red-500">*</span></label>
                      <input
                        type="text"
                        value={editVehicleNumber}
                        onChange={(e) => setEditVehicleNumber(e.target.value.toUpperCase())}
                        placeholder="e.g. MP-09-AB-1234"
                        className="input-field text-xs uppercase font-mono font-bold"
                        required
                      />
                    </div>

                    <div>
                      <label className="label text-[11px]">
                        {editDispatchType === 'local' ? 'Destination Plant (Receiving Unit)' : 'Destination Party / City'}{' '}
                        <span className="text-red-500">*</span>
                      </label>
                      {editDispatchType === 'local' ? (
                        <select
                          value={normalizePlant(editDestination)}
                          onChange={(e) => setEditDestination(e.target.value)}
                          className="input-field text-xs font-semibold"
                          required
                        >
                          {getOtherPlants(editFromLocation).map((p) => (
                            <option key={p.id} value={p.id}>
                              🏭 {p.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          value={editDestination}
                          onChange={(e) => setEditDestination(e.target.value)}
                          placeholder="e.g. Jaipur Depot, Client Warehouse"
                          className="input-field text-xs"
                          required
                        />
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="label text-[11px]">Origin Location / Plant</label>
                      <select
                        value={editFromLocation}
                        onChange={(e) => {
                          const newFrom = e.target.value;
                          setEditFromLocation(newFrom);
                          if (editDispatchType === 'local') {
                            const others = getOtherPlants(newFrom);
                            if (normalizePlant(editDestination) === normalizePlant(newFrom) || !editDestination) {
                              setEditDestination(others[0]?.id || 'D4');
                            }
                          }
                        }}
                        className="input-field text-xs font-medium"
                      >
                        {PLANTS.filter((p) => p.id !== 'F37' || editFromLocation === 'F37').map((p) => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="label text-[11px]">Dispatch Date <span className="text-red-500">*</span></label>
                      <input
                        type="date"
                        value={editDispatchDate}
                        onChange={(e) => setEditDispatchDate(e.target.value)}
                        className="input-field text-xs"
                        required
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-2 border-t border-gray-200/70">
                    <div>
                      <label className="label text-[11px]">Driver Name</label>
                      <input
                        type="text"
                        value={editDriverName}
                        onChange={(e) => setEditDriverName(e.target.value)}
                        placeholder="Driver name"
                        className="input-field text-xs py-1.5"
                      />
                    </div>
                    <div>
                      <label className="label text-[11px]">Driver Phone</label>
                      <input
                        type="tel"
                        value={editDriverPhone}
                        onChange={(e) => setEditDriverPhone(e.target.value)}
                        placeholder="9876543210"
                        className="input-field text-xs py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="label text-[11px]">Transporter</label>
                      <input
                        type="text"
                        value={editTransporterName}
                        onChange={(e) => setEditTransporterName(e.target.value)}
                        placeholder="Transporter name"
                        className="input-field text-xs py-1.5"
                      />
                    </div>
                    <div>
                      <label className="label text-[11px]">LR / Bilty No.</label>
                      <input
                        type="text"
                        value={editLrNumber}
                        onChange={(e) => setEditLrNumber(e.target.value.toUpperCase())}
                        placeholder="LR No."
                        className="input-field text-xs py-1.5 font-mono uppercase"
                      />
                    </div>
                    <div>
                      <label className="label text-[11px]">E-Way Bill No.</label>
                      <input
                        type="text"
                        value={editEwayBillNo}
                        onChange={(e) => setEditEwayBillNo(e.target.value)}
                        placeholder="E-Way Bill"
                        className="input-field text-xs py-1.5 font-mono"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <div>
                        <label className="label text-[11px]">Invoice</label>
                        <input
                          type="text"
                          value={editInvoiceNumber}
                          onChange={(e) => setEditInvoiceNumber(e.target.value)}
                          placeholder="INV"
                          className="input-field text-xs py-1.5 font-mono"
                        />
                      </div>
                      <div>
                        <label className="label text-[11px]">Seal No.</label>
                        <input
                          type="text"
                          value={editSealNumber}
                          onChange={(e) => setEditSealNumber(e.target.value)}
                          placeholder="Seal"
                          className="input-field text-xs py-1.5 font-mono"
                        />
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="label text-[11px]">Remarks / Additional Notes</label>
                    <input
                      type="text"
                      value={editRemarks}
                      onChange={(e) => setEditRemarks(e.target.value)}
                      placeholder="Additional notes..."
                      className="input-field text-xs"
                    />
                  </div>
                </div>

                {/* Section 2: Multi-Plant Co-Loading & Routing (Accidental Confirmation Fix) */}
                <div className="bg-amber-50/50 p-3.5 rounded-xl border border-amber-200 space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="font-bold text-gray-900 text-xs flex items-center space-x-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editIsCoLoading}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setEditIsCoLoading(checked);
                          if (checked && editCoLoadingStatus === 'not_applicable') {
                            setEditCoLoadingStatus('part_loaded');
                          }
                        }}
                        className="w-4 h-4 text-amber-600 rounded border-gray-300 focus:ring-amber-500"
                      />
                      <span>🔄 Multi-Plant Co-Loading (Shared Vehicle Route)</span>
                    </label>
                    {editIsCoLoading && (
                      <span className="text-[11px] font-mono font-bold text-amber-800 bg-amber-100 px-2 py-0.5 rounded">
                        E41 ➔ C116 ➔ D4 Route
                      </span>
                    )}
                  </div>

                  {editIsCoLoading && (
                    <div className="space-y-3 pt-1 border-t border-amber-200/60 animate-fadeIn">
                      <div>
                        <label className="label text-[11px] font-semibold text-gray-700">Vehicle Loading &amp; Route Status</label>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-1">
                          <button
                            type="button"
                            onClick={() => setEditCoLoadingStatus('part_loaded')}
                            className={`p-2.5 rounded-xl border text-left text-xs transition-all flex items-start space-x-2.5 ${
                              editCoLoadingStatus === 'part_loaded'
                                ? 'border-amber-500 bg-amber-100/70 text-amber-950 font-bold ring-1 ring-amber-500'
                                : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                            }`}
                          >
                            <span className="text-base mt-0.5">⏳</span>
                            <div>
                              <div className="font-bold">Part-Loaded (Send to Next Plant)</div>
                              <div className="text-[10px] font-normal text-amber-800">Vehicle still has more coolers to load at another plant</div>
                            </div>
                          </button>

                          <button
                            type="button"
                            onClick={() => setEditCoLoadingStatus('fully_loaded')}
                            className={`p-2.5 rounded-xl border text-left text-xs transition-all flex items-start space-x-2.5 ${
                              editCoLoadingStatus === 'fully_loaded'
                                ? 'border-emerald-500 bg-emerald-50 text-emerald-950 font-bold ring-1 ring-emerald-500'
                                : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                            }`}
                          >
                            <span className="text-base mt-0.5">✅</span>
                            <div>
                              <div className="font-bold">Fully Loaded (Dispatched)</div>
                              <div className="text-[10px] font-normal text-emerald-800">All coolers loaded. Vehicle heading to customer destination</div>
                            </div>
                          </button>
                        </div>
                      </div>

                      {editCoLoadingStatus === 'part_loaded' && (
                        <div className="bg-amber-100/60 p-3 rounded-lg border border-amber-300 space-y-2">
                          <div className="flex items-center space-x-2">
                            <span className="text-base">📍</span>
                            <span className="font-bold text-amber-950 text-xs">Next Loading Stop / Plant:</span>
                            <select
                              value={editNextLoadingPlant}
                              onChange={(e) => setEditNextLoadingPlant(e.target.value)}
                              className="input-field text-xs py-1 px-2.5 font-bold bg-white max-w-xs"
                            >
                              {PLANTS.filter((p) => p.id !== 'F37' && p.id !== normalizePlant(editFromLocation)).map((p) => (
                                <option key={p.id} value={p.id}>{p.name} ({p.id})</option>
                              ))}
                            </select>
                          </div>
                          <p className="text-[11px] text-amber-900 leading-relaxed">
                            💡 <strong>Accidentally confirmed vehicle or plan changed?</strong> Setting this status to <em>Part-Loaded</em> with Next Plant <strong>{editNextLoadingPlant}</strong> will immediately reopen the trip and send this vehicle into {editNextLoadingPlant}&apos;s incoming dispatch queue with the &ldquo;➕ Load Models&rdquo; button enabled!
                          </p>
                        </div>
                      )}

                      {editCoLoadingStatus === 'fully_loaded' && (
                        <div className="bg-emerald-50 p-2.5 rounded-lg border border-emerald-200 text-emerald-900 text-[11px]">
                          ✓ Vehicle is fully loaded across all plants and dispatched to final destination.
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Section 3: Coolers Loaded on Vehicle (Item Editor & Live Inventory Sync) */}
                <div className="bg-blue-50/50 p-3.5 rounded-xl border border-blue-200 space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="font-bold text-gray-900 text-xs flex items-center space-x-1.5">
                      <span>📦</span>
                      <span>Coolers Loaded on Vehicle ({editItems.reduce((sum, it) => sum + Number(it.quantity || 0), 0)} Total)</span>
                    </h4>
                    <span className="text-[10px] font-medium text-blue-800 bg-blue-100 px-2 py-0.5 rounded">
                      Live Warehouse Inventory Sync
                    </span>
                  </div>

                  <p className="text-[11px] text-blue-900 leading-relaxed bg-blue-100/60 p-2 rounded-lg border border-blue-200/80">
                    🔄 <strong>Stock Synchronization:</strong> If you reduce quantity or remove an item, coolers are automatically returned to that plant&apos;s warehouse inventory. If you add or increase coolers, stock is verified and deducted from that plant.
                  </p>

                  {/* Plant Subtotal Bar */}
                  {(() => {
                    const plantCounts = editItems.reduce((acc, it) => {
                      const p = it.loaded_plant || 'E41 G2';
                      acc[p] = (acc[p] || 0) + Number(it.quantity || 0);
                      return acc;
                    }, {});
                    const totalQty = editItems.reduce((sum, it) => sum + Number(it.quantity || 0), 0);
                    return (
                      <div className="flex flex-wrap items-center gap-2 text-xs bg-white border border-gray-200 rounded-lg p-2.5">
                        <span className="font-semibold text-gray-700">Vehicle Breakdown:</span>
                        {Object.entries(plantCounts).map(([plantName, count]) => (
                          <span
                            key={plantName}
                            className="inline-flex items-center px-2 py-0.5 rounded font-mono font-bold bg-gray-100 border border-gray-300 text-gray-800"
                          >
                            🏭 {plantName}: {count} pcs
                          </span>
                        ))}
                        <span className="ml-auto font-bold text-primary-700">
                          Total on Truck: {totalQty} coolers
                        </span>
                      </div>
                    );
                  })()}

                  {/* Items List Table */}
                  <div className="bg-white rounded-xl border border-gray-200 overflow-hidden shadow-xs">
                    {editItems.length === 0 ? (
                      <div className="p-4 text-center text-gray-500 text-xs">
                        No coolers currently recorded on vehicle. Add coolers below.
                      </div>
                    ) : (
                      <table className="min-w-full divide-y divide-gray-200 text-xs">
                        <thead className="bg-gray-50 text-gray-600 font-semibold">
                          <tr>
                            <th className="px-3 py-2 text-left">Cooler Model</th>
                            <th className="px-3 py-2 text-left">Loaded At Plant</th>
                            <th className="px-3 py-2 text-center w-36">Quantity</th>
                            <th className="px-3 py-2 text-right w-16">Remove</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {editItems.map((item, idx) => (
                            <tr key={item.tempId || idx} className="hover:bg-gray-50/60 transition-colors">
                              <td className="px-3 py-2.5">
                                <div className="font-bold text-gray-900">{item.model_name}</div>
                                <div className="text-[10px] font-mono text-gray-500">{item.model_code || item.model_id}</div>
                              </td>
                              <td className="px-3 py-2.5">
                                <select
                                  value={item.loaded_plant}
                                  onChange={(e) => handleUpdateItemPlant(idx, e.target.value)}
                                  className="input-field text-xs py-1 px-2 font-semibold bg-gray-50"
                                >
                                  {PLANTS.map((p) => (
                                    <option key={p.id} value={p.id}>{p.name}</option>
                                  ))}
                                </select>
                              </td>
                              <td className="px-3 py-2.5 text-center">
                                <div className="inline-flex items-center space-x-1.5">
                                  <button
                                    type="button"
                                    onClick={() => handleUpdateItemQty(idx, -1)}
                                    className="w-6 h-6 rounded bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold flex items-center justify-center transition-colors"
                                  >
                                    -
                                  </button>
                                  <input
                                    type="number"
                                    min="1"
                                    value={item.quantity}
                                    onChange={(e) => handleUpdateItemQty(idx, e.target.value)}
                                    onBlur={() => handleBlurItemQty(idx)}
                                    className="w-16 input-field text-xs text-center font-bold py-1 px-1 font-mono"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => handleUpdateItemQty(idx, 1)}
                                    className="w-6 h-6 rounded bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold flex items-center justify-center transition-colors"
                                  >
                                    +
                                  </button>
                                </div>
                              </td>
                              <td className="px-3 py-2.5 text-right">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveItem(idx)}
                                  className="text-rose-600 hover:text-rose-800 p-1 rounded hover:bg-rose-50 transition-colors font-bold"
                                  title="Remove cooler from vehicle"
                                >
                                  🗑️
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>

                  {/* Add Cooler Row */}
                  <div className="bg-gray-50 p-3 rounded-xl border border-gray-200/90 space-y-2">
                    <div className="font-semibold text-gray-800 text-xs flex items-center space-x-1">
                      <span>➕</span>
                      <span>Add Cooler to Vehicle</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                      <div className="sm:col-span-5">
                        <select
                          value={newItemModelId}
                          onChange={(e) => setNewItemModelId(e.target.value)}
                          className="input-field text-xs font-medium"
                        >
                          <option value="">-- Select Cooler Model --</option>
                          {availableModels.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.code ? `[${m.code}] ` : ''}{m.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="sm:col-span-3">
                        <select
                          value={newItemPlant}
                          onChange={(e) => setNewItemPlant(e.target.value)}
                          className="input-field text-xs font-medium"
                        >
                          {PLANTS.map((p) => (
                            <option key={p.id} value={p.id}>{p.name}</option>
                          ))}
                        </select>
                      </div>

                      <div className="sm:col-span-2">
                        <input
                          type="number"
                          min="1"
                          value={newItemQty}
                          onChange={(e) => setNewItemQty(Math.max(1, parseInt(e.target.value, 10) || 1))}
                          placeholder="Qty"
                          className="input-field text-xs font-bold text-center"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <button
                          type="button"
                          onClick={handleAddEditItem}
                          className="w-full btn-primary text-xs py-2 px-2 font-bold shadow-xs whitespace-nowrap"
                        >
                          + Add Item
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-3 border-t border-gray-100">
                  <div className="text-gray-500 text-[11px]">
                    Vehicle: <span className="font-mono font-bold text-gray-800">{editVehicleNumber || '—'}</span>
                  </div>
                  <div className="flex items-center space-x-2">
                    <button
                      type="button"
                      onClick={() => setEditDispatchModal(null)}
                      disabled={savingDispatchEdit}
                      className="btn-secondary text-xs py-2 px-4"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={savingDispatchEdit}
                      className="btn-primary text-xs py-2 px-5 font-bold shadow-md inline-flex items-center space-x-1.5"
                    >
                      {savingDispatchEdit ? (
                        <>
                          <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                          <span>Saving &amp; Syncing Stock...</span>
                        </>
                      ) : (
                        <>
                          <span>💾</span>
                          <span>Save &amp; Sync Changes</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Modal: View Details */}
        {viewDetailsModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-fadeIn">
            <div className="card max-w-lg w-full p-6 shadow-2xl animate-scaleUp max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between border-b border-gray-100 pb-3 mb-4">
                <div>
                  <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                    <span>Dispatch Details</span>
                    {renderStatusBadge(viewDetailsModal.status)}
                  </h3>
                  <p className="text-xs text-primary-700 font-mono font-bold mt-0.5">
                    Challan: {resolveDispatchChallanNumber(viewDetailsModal)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setViewDetailsModal(null)}
                  className="text-gray-400 hover:text-gray-600 p-1 rounded-lg"
                >
                  ✕
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3 bg-gray-50 p-3.5 rounded-xl text-xs mb-4">
                <div className="col-span-2 flex items-center justify-between pb-2 border-b border-gray-200">
                  <span className="text-gray-500 font-medium">Dispatch Category:</span>
                  <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold ${
                    resolveDispatchType(viewDetailsModal) === 'local'
                      ? 'bg-amber-100 text-amber-800 border border-amber-300'
                      : 'bg-blue-100 text-blue-800 border border-blue-300'
                  }`}>
                    {resolveDispatchType(viewDetailsModal) === 'local' ? '🏭 Local Dispatch (Other Plant)' : '🏢 Party Dispatch'}
                  </span>
                </div>
                <div>
                  <span className="text-gray-500 block">Vehicle Number:</span>
                  <span className="font-mono font-bold text-gray-900">{viewDetailsModal.vehicle_number}</span>
                </div>
                <div>
                  <span className="text-gray-500 block">Dispatch Date:</span>
                  <span className="font-medium text-gray-900">{viewDetailsModal.dispatch_date}</span>
                </div>
                <div>
                  <span className="text-gray-500 block">Origin Location:</span>
                  <span className="font-medium text-gray-900">{viewDetailsModal.from_location}</span>
                </div>
                <div>
                  <span className="text-gray-500 block">
                    {resolveDispatchType(viewDetailsModal) === 'local' ? 'Destination Plant:' : 'Destination:'}
                  </span>
                  <span className="font-medium text-gray-900">{viewDetailsModal.destination}</span>
                </div>
                <div>
                  <span className="text-gray-500 block">Created By:</span>
                  <span className="font-medium text-gray-900">{viewDetailsModal.employees?.name || 'Staff'}</span>
                </div>
                <div>
                  <span className="text-gray-500 block">Total Quantity:</span>
                  <span className="font-bold text-primary-700">
                    {calculateTotalQty(viewDetailsModal.dispatch_items)} pcs
                  </span>
                </div>
              </div>

              {(() => {
                const log = resolveDispatchLogistics(viewDetailsModal);
                const hasLog =
                  log.driver_name ||
                  log.driver_phone ||
                  log.transporter_name ||
                  log.lr_number ||
                  log.eway_bill_no ||
                  log.invoice_number ||
                  log.seal_number;
                if (!hasLog) return null;
                return (
                  <div className="mb-4 bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs grid grid-cols-2 gap-2">
                    {(log.driver_name || log.driver_phone) && (
                      <div>
                        <span className="text-gray-500 block text-[10px]">Driver:</span>
                        <span className="font-semibold text-gray-900">
                          {log.driver_name || '—'} {log.driver_phone ? `(${log.driver_phone})` : ''}
                        </span>
                      </div>
                    )}
                    {log.transporter_name && (
                      <div>
                        <span className="text-gray-500 block text-[10px]">Transporter:</span>
                        <span className="font-semibold text-gray-900">{log.transporter_name}</span>
                      </div>
                    )}
                    {log.lr_number && (
                      <div>
                        <span className="text-gray-500 block text-[10px]">LR / Bilty No:</span>
                        <span className="font-mono font-bold text-gray-900">{log.lr_number}</span>
                      </div>
                    )}
                    {log.eway_bill_no && (
                      <div>
                        <span className="text-gray-500 block text-[10px]">E-Way Bill:</span>
                        <span className="font-mono font-bold text-gray-900">{log.eway_bill_no}</span>
                      </div>
                    )}
                    {log.invoice_number && (
                      <div>
                        <span className="text-gray-500 block text-[10px]">Invoice No:</span>
                        <span className="font-mono font-semibold text-gray-900">{log.invoice_number}</span>
                      </div>
                    )}
                    {log.seal_number && (
                      <div>
                        <span className="text-gray-500 block text-[10px]">Seal No:</span>
                        <span className="font-mono font-semibold text-gray-900">{log.seal_number}</span>
                      </div>
                    )}
                  </div>
                );
              })()}

              {(() => {
                const serials = resolveDispatchSerialsList(viewDetailsModal);
                if (!serials.length) return null;
                return (
                  <div className="mb-4 bg-emerald-50/70 border border-emerald-200 rounded-xl p-3 text-xs">
                    <div className="font-bold text-emerald-900 mb-1.5">
                      📦 Verified Box Serials ({serials.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                      {serials.map((s, idx) => (
                        <span
                          key={`${s.unique_key}-${idx}`}
                          title={s.raw_qr || s.qr_data || s.unique_key}
                          className="px-2 py-0.5 rounded bg-white border border-emerald-200 font-mono text-[10px] font-semibold text-emerald-800"
                        >
                          {s.model_code ? `${s.model_code} ` : ''}
                          {s.qr_data && s.qr_data !== s.model_code ? `(${s.qr_data}) ` : ''}#{s.serial_number}
                        </span>
                      ))}
                    </div>
                  </div>
                );
              })()}

              {cleanDispatchRemarks(viewDetailsModal.remarks).split('Verified Box Serials:')[0].trim() && (
                <div className="mb-4 bg-blue-50 border border-blue-200 rounded-lg p-2.5 text-xs text-blue-900">
                  <span className="font-bold">Remarks:</span>{' '}
                  {cleanDispatchRemarks(viewDetailsModal.remarks).split('Verified Box Serials:')[0].trim()}
                </div>
              )}

              {viewDetailsModal.cancellation_reason && (
                <div className="mb-4 bg-rose-50 border border-rose-200 rounded-lg p-2.5 text-xs text-rose-900">
                  <span className="font-bold">Cancelled:</span> {viewDetailsModal.cancellation_reason}
                  {viewDetailsModal.cancelled_by_employee?.name && (
                    <div className="text-[11px] text-rose-700 mt-0.5">
                      Cancelled by {viewDetailsModal.cancelled_by_employee.name}
                    </div>
                  )}
                </div>
              )}

              {/* Co-Loading Multi-Plant Route Summary */}
              {isCoLoadingDispatch(viewDetailsModal) && (
                <div className="mb-4 bg-gradient-to-r from-amber-50 to-orange-50 border border-amber-300 rounded-xl p-3.5 text-xs text-amber-950">
                  <div className="flex items-center justify-between mb-2">
                    <span className="font-bold flex items-center space-x-1.5 text-amber-900">
                      <span>🚚</span>
                      <span>Multi-Plant Co-Loading Chain (साझा गाड़ी लोडिंग)</span>
                    </span>
                    {resolveCoLoadingStatus(viewDetailsModal) === 'part_loaded' ? (
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-200 text-amber-900 border border-amber-300">
                        ⏳ Part Loaded (In Progress)
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                        ✅ Fully Loaded (All Stops Complete)
                      </span>
                    )}
                  </div>

                  <div className="bg-white/80 p-2.5 rounded-lg border border-amber-200/60 mb-2">
                    <span className="text-gray-500 block text-[11px] font-semibold mb-1">
                      Multi-Stop Loading Route:
                    </span>
                    <div className="font-bold text-gray-900 flex flex-wrap items-center gap-1.5 text-[11px]">
                      {getDispatchLoadedPlants(viewDetailsModal).map((plantName, pIdx) => (
                        <React.Fragment key={plantName}>
                          <span className="bg-amber-100 border border-amber-200 px-2 py-0.5 rounded text-amber-900">
                            Stop {pIdx + 1}: 🏭 {plantName}
                          </span>
                          <span className="text-amber-600 font-bold">➔</span>
                        </React.Fragment>
                      ))}
                      {resolveCoLoadingStatus(viewDetailsModal) === 'part_loaded' && resolveNextLoadingPlant(viewDetailsModal) && (
                        <>
                          <span className="bg-orange-100 border border-orange-300 text-orange-900 px-2 py-0.5 rounded animate-pulse font-extrabold">
                            Next Stop: 🏭 {resolveNextLoadingPlant(viewDetailsModal)}
                          </span>
                          <span className="text-amber-600 font-bold">➔</span>
                        </>
                      )}
                      <span className="bg-blue-50 border border-blue-200 text-blue-900 px-2 py-0.5 rounded font-extrabold">
                        🏢 {viewDetailsModal.destination}
                      </span>
                    </div>
                  </div>

                  {resolveCoLoadingStatus(viewDetailsModal) === 'part_loaded' ? (
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-amber-800 text-[11px]">
                        Arriving at {resolveNextLoadingPlant(viewDetailsModal) || 'Next Plant'} to continue loading.
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const d = viewDetailsModal;
                          const nextP = resolveNextLoadingPlant(d);
                          setViewDetailsModal(null);
                          setCoLoadingTargetPlant(nextP);
                          setCoLoadingModalData(d);
                        }}
                        className="btn-primary text-xs py-1 px-3 bg-amber-600 hover:bg-amber-700 text-white font-bold"
                      >
                        ➕ Load Models Now
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-emerald-800 text-[11px]">
                        Vehicle fully loaded. Need to edit items loaded at secondary plant?
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const d = viewDetailsModal;
                          const target = activePlant !== ALL_PLANTS_ID ? activePlant : (d.second_plant || 'D4');
                          setViewDetailsModal(null);
                          setCoLoadingTargetPlant(target);
                          setCoLoadingModalData(d);
                        }}
                        className="btn-secondary text-xs py-1 px-3 text-indigo-700 font-bold border border-indigo-200 hover:bg-indigo-50"
                      >
                        ✏️ Edit {activePlant !== ALL_PLANTS_ID ? activePlant : 'Stop'} Load
                      </button>
                    </div>
                  )}
                </div>
              )}

              <h4 className="text-xs font-bold uppercase tracking-wider text-gray-700 mb-2">
                Items ({viewDetailsModal.dispatch_items?.length || 0})
              </h4>
              <div className="border border-gray-200 rounded-xl overflow-hidden mb-6">
                <table className="min-w-full divide-y divide-gray-200 text-xs">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-3 py-2 text-left font-semibold text-gray-600">Model Name</th>
                      <th className="px-3 py-2 text-left font-semibold text-gray-600">Model Code</th>
                      <th className="px-3 py-2 text-left font-semibold text-gray-600">Loaded At</th>
                      <th className="px-3 py-2 text-right font-semibold text-gray-600">Quantity</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 bg-white">
                    {viewDetailsModal.dispatch_items?.map((item, idx) => (
                      <tr key={item.id || idx}>
                        <td className="px-3 py-2 font-bold text-gray-900">{item.cooler_models?.name}</td>
                        <td className="px-3 py-2 font-mono text-gray-500 text-[11px]">
                          {item.cooler_models?.code}
                        </td>
                        <td className="px-3 py-2">
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-gray-100 text-gray-800 border border-gray-200">
                            🏭 {resolveItemLoadedPlant(item, viewDetailsModal)}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right font-bold text-gray-900">{item.quantity} pcs</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setChallanModalDispatch(viewDetailsModal)}
                  className="btn-primary text-xs py-2 px-3 inline-flex items-center space-x-1.5"
                >
                  <span>🖨️ Gate Pass</span>
                </button>
                {viewDetailsModal.status === 'draft' && (
                  <Link
                    href={`/dispatch/new?id=${viewDetailsModal.id}`}
                    className="btn-secondary text-xs py-2 px-3"
                  >
                    Edit Draft
                  </Link>
                )}
                {(isAdmin || (employee?.role === 'dispatch' && viewDetailsModal.status === 'draft')) && viewDetailsModal.status !== 'cancelled' && (
                  <button
                    type="button"
                    onClick={() => {
                      const d = viewDetailsModal;
                      setViewDetailsModal(null);
                      handleOpenEditDispatch(d);
                    }}
                    className="px-3 py-2 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-md transition-colors inline-flex items-center space-x-1"
                  >
                    <span>✏️</span>
                    <span>Edit Dispatch &amp; Items</span>
                  </button>
                )}
                {isAdmin && viewDetailsModal.status === 'confirmed' && (
                  <button
                    type="button"
                    onClick={() => {
                      const d = viewDetailsModal;
                      setViewDetailsModal(null);
                      setCancelModalData(d);
                      setCancelReason('');
                    }}
                    className="px-3 py-2 text-xs font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-md transition-colors"
                  >
                    🚫 Cancel Dispatch
                  </button>
                )}
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      const d = viewDetailsModal;
                      setViewDetailsModal(null);
                      setDeleteModalData(d);
                    }}
                    className="px-3 py-2 text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-md transition-colors"
                  >
                    🗑️ Delete Dispatch
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setViewDetailsModal(null)}
                  className="btn-secondary text-xs py-2 px-3"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal: Secondary Plant Co-Loading Modal */}
        {coLoadingModalData && (
          <CoLoadingModal
            dispatch={coLoadingModalData}
            currentPlant={
              coLoadingTargetPlant ||
              resolveNextLoadingPlant(coLoadingModalData) ||
              (activePlant !== ALL_PLANTS_ID ? activePlant : (resolveSecondPlant(coLoadingModalData) || 'D4'))
            }
            onClose={() => {
              setCoLoadingModalData(null);
              setCoLoadingTargetPlant(null);
            }}
            onSuccess={async () => {
              setCoLoadingModalData(null);
              setCoLoadingTargetPlant(null);
              clearDispatchClientCaches();
              await fetchDispatches(true);
            }}
          />
        )}

        {/* Modal: Route Confirmed Party Dispatch to Next Plant (Multi-Part Co-Loading) */}
        {sendToNextPlantModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fadeIn">
            <div className="bg-white rounded-2xl shadow-2xl border border-gray-200 max-w-md w-full p-6 space-y-4 animate-scaleUp">
              {/* Header */}
              <div className="flex items-center justify-between border-b border-gray-100 pb-3">
                <div className="flex items-center space-x-2.5">
                  <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center text-xl font-bold">
                    🚚
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-gray-900">
                      Send to Next Plant (Multi-Part)
                    </h3>
                    <p className="text-xs text-gray-500">
                      Route vehicle to load remaining models from another plant
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSendToNextPlantModal(null)}
                  disabled={routingToNextPlant}
                  className="text-gray-400 hover:text-gray-600 p-1 rounded-lg"
                >
                  ✕
                </button>
              </div>

              {/* Vehicle & Order Details */}
              <div className="bg-gray-50 rounded-xl p-3.5 border border-gray-200 space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-gray-500">Vehicle Number:</span>
                  <span className="font-mono font-bold text-gray-900">{sendToNextPlantModal.vehicle_number}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Party Destination:</span>
                  <span className="font-semibold text-gray-900">{sendToNextPlantModal.destination}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">First Stop (Origin):</span>
                  <span className="font-medium text-gray-800">{sendToNextPlantModal.from_location}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Already Loaded at Origin:</span>
                  <span className="font-bold text-emerald-700">
                    {calculateTotalQty(sendToNextPlantModal.dispatch_items)} coolers
                  </span>
                </div>
              </div>

              {/* Plant Selector */}
              <div>
                <label className="block text-xs font-bold text-gray-800 mb-2">
                  Select Next Loading Plant (Stop 2): <span className="text-red-500">*</span>
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {PLANTS.filter((p) => p.id !== 'F37' && p.id !== normalizePlant(sendToNextPlantModal.from_location)).map((plant) => (
                    <button
                      key={plant.id}
                      type="button"
                      onClick={() => setNextPlantSelected(plant.id)}
                      className={`p-3 rounded-xl border text-left transition-all flex items-center space-x-2.5 ${
                        nextPlantSelected === plant.id
                          ? 'bg-indigo-50 border-indigo-500 ring-2 ring-indigo-200 shadow-xs'
                          : 'bg-white border-gray-200 hover:bg-gray-50'
                      }`}
                    >
                      <span className="text-xl">{plant.icon}</span>
                      <div>
                        <div className="font-bold text-xs text-gray-900">{plant.name}</div>
                        <div className="text-[10px] text-gray-500">{plant.shortName} Plant</div>
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 leading-relaxed">
                💡 <strong>Notice:</strong> As soon as this vehicle is routed, workers at <strong>{nextPlantSelected} Plant</strong> will see the <strong>&quot;➕ Load Models&quot;</strong> button to load their coolers onto this truck.
              </div>

              {/* Action Buttons */}
              <div className="flex items-center justify-end space-x-2 pt-2 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setSendToNextPlantModal(null)}
                  disabled={routingToNextPlant}
                  className="btn-secondary text-xs py-2 px-4"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleRouteToNextPlant}
                  disabled={routingToNextPlant}
                  className="btn-primary text-xs py-2 px-5 font-bold shadow-md inline-flex items-center space-x-1.5"
                >
                  {routingToNextPlant ? (
                    <span>Routing Vehicle...</span>
                  ) : (
                    <span>Route to {nextPlantSelected} Plant →</span>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal: Box Serial Number Traceability & Warranty Lookup */}
        {showSerialLookupModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-fadeIn">
            <div className="card max-w-xl w-full p-6 shadow-2xl animate-scaleUp max-h-[90vh] overflow-y-auto space-y-4">
              <div className="flex items-center justify-between border-b border-gray-100 pb-3">
                <div>
                  <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
                    <span>🔍</span>
                    <span>Cooler Box Serial Traceability Lookup</span>
                  </h3>
                  <p className="text-xs text-gray-500">
                    Scan QR or type serial number (e.g. 000042) to find which truck &amp; party received it
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowSerialLookupModal(false)}
                  className="text-gray-400 hover:text-gray-600 p-1 rounded-lg"
                >
                  ✕
                </button>
              </div>

              <form onSubmit={handleSerialLookup} className="flex gap-2">
                <input
                  type="text"
                  autoFocus
                  value={serialLookupQuery}
                  onChange={(e) => setSerialLookupQuery(e.target.value)}
                  placeholder="Enter serial (e.g. 000042) or scan full QR..."
                  className="input-field flex-1 text-sm font-mono"
                />
                <button
                  type="submit"
                  disabled={serialLookupLoading || !serialLookupQuery.trim()}
                  className="btn-primary text-xs px-4 py-2 whitespace-nowrap"
                >
                  {serialLookupLoading ? 'Searching...' : 'Search Serial'}
                </button>
              </form>

              {serialLookupLoading ? (
                <div className="py-8 text-center">
                  <LoadingSpinner message="Searching dispatch serial records..." size="sm" />
                </div>
              ) : serialLookupSearched && serialLookupResults.length === 0 ? (
                <div className="p-6 text-center bg-gray-50 border border-gray-200 rounded-xl text-xs text-gray-600">
                  No dispatch record found matching <strong>{serialLookupQuery}</strong>.
                </div>
              ) : serialLookupResults.length > 0 ? (
                <div className="space-y-2.5 max-h-80 overflow-y-auto">
                  {serialLookupResults.map((r) => (
                    <div
                      key={r.id}
                      className="p-3 bg-gray-50 border border-gray-200 rounded-xl text-xs space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono font-extrabold text-primary-800 bg-primary-50 px-2 py-0.5 rounded border border-primary-200">
                            #{r.serial_number}
                          </span>
                          <span className="font-bold text-gray-900">{r.model_code || r.model_name}</span>
                          {r.qr_data && r.qr_data !== r.model_code && (
                            <span className="font-mono text-[10px] text-gray-600 bg-gray-100 px-1.5 py-0.5 rounded">
                              {r.qr_data}
                            </span>
                          )}
                          {r.warranty?.status === 'in_warranty' && (
                            <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                              🛡️ Warranty ({r.warranty.days_remaining}d left)
                            </span>
                          )}
                          {r.warranty?.status === 'out_of_warranty' && (
                            <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800">
                              ⏳ Warranty Expired
                            </span>
                          )}
                        </div>
                        {renderStatusBadge(r.status)}
                      </div>
                      {r.raw_qr && (
                        <div className="text-[10px] font-mono text-gray-500 break-all">
                          QR: {r.raw_qr}
                        </div>
                      )}
                      <div className="grid grid-cols-2 gap-2 text-[11px] text-gray-700 pt-1">
                        <div>
                          <span className="text-gray-500">Truck: </span>
                          <strong className="font-mono">{r.vehicle_number || '—'}</strong>
                        </div>
                        <div>
                          <span className="text-gray-500">Challan: </span>
                          <strong className="font-mono">{r.challan_number || '—'}</strong>
                        </div>
                        <div>
                          <span className="text-gray-500">Party / Dest: </span>
                          <strong>{r.destination || '—'}</strong>
                        </div>
                        <div>
                          <span className="text-gray-500">Date &amp; Plant: </span>
                          <strong>{r.dispatch_date || r.produced_date || '—'} · {r.loaded_plant || r.manufactured_plant}</strong>
                        </div>
                        <div>
                          <span className="text-gray-500">Mfg Plant: </span>
                          <strong>{r.manufactured_plant || r.loaded_plant || '—'}</strong>
                        </div>
                        <div>
                          <span className="text-gray-500">Thekedar: </span>
                          <strong>
                            {r.contractor_name || '—'}
                            {r.contractor_attribution_type === 'recent_model_production' ? ' (Recent sheet)' : ''}
                          </strong>
                        </div>
                      </div>
                      <div className="pt-1 flex justify-end">
                        <Link
                          href={`/warranty?q=${encodeURIComponent(r.serial_number)}`}
                          className="text-[11px] font-bold text-primary-700 hover:underline"
                        >
                          🛡️ Open Full Lifecycle &amp; Log Return →
                        </Link>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>

      {/* Modal: Printable Delivery Challan & Gate Pass (outside print:hidden wrapper so only Challan prints) */}
      {challanModalDispatch && (
        <DeliveryChallanModal
          dispatch={challanModalDispatch}
          onClose={() => setChallanModalDispatch(null)}
        />
      )}
    </AppShell>
  );
}
