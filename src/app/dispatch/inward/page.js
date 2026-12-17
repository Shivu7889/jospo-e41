'use client';

import { useState, useEffect, useMemo, useCallback, useRef, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import AppShell from '@/components/AppShell';
import LoadingSpinner from '@/components/LoadingSpinner';
import SearchableSelect from '@/components/SearchableSelect';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/components/Toast';
import { usePlant } from '@/contexts/PlantContext';
import { getTodayIST } from '@/lib/date';
import { buildUnitUniquenessKeys, formatQrSerialUniqueKey } from '@/lib/dispatch';
import {
  ALL_PLANTS_ID,
  DEFAULT_PLANT_ID,
  normalizePlant,
  isRawMaterialModel,
  resolveModelManufacturingPlant,
} from '@/lib/plants';
import {
  JOSPO_20_ACTIVE_MODELS,
  extractScanOperation,
  parseScannedQr,
  playScanTone,
  playRejectTone,
  playSubtractTone,
} from '@/lib/qrParser';

const QRScanner = dynamic(() => import('@/components/QRScanner'), {
  ssr: false,
  loading: () => <LoadingSpinner message="Starting camera scanner..." size="md" />,
});

const COOLER_PLANTS = [
  { id: 'E41 G2', name: 'E41 G2 (Main Plant)' },
  { id: 'D4', name: 'D4 (Unit 2)' },
  { id: 'C116', name: 'C116 (Unit 3)' },
];

const INWARD_DRAFT_KEY = 'jospo_vehicle_inward_draft_v1';

function VehicleInwardContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const editId = searchParams.get('id');

  const { employee } = useAuth();
  const { showToast } = useToast();
  const { activePlant, isOwner, userPlant } = usePlant();

  useEffect(() => {
    if (normalizePlant(activePlant) === 'F37') {
      router.replace('/raw-material');
    }
  }, [activePlant, router]);

  const isOwnerOrAdmin = isOwner || employee?.role === 'owner' || employee?.role === 'admin' || employee?.is_owner === true;
  const defaultPlant = useMemo(() => {
    if (activePlant && activePlant !== ALL_PLANTS_ID && activePlant !== 'F37') return activePlant;
    if (userPlant && userPlant !== ALL_PLANTS_ID && userPlant !== 'F37') return userPlant;
    return DEFAULT_PLANT_ID;
  }, [activePlant, userPlant]);

  // Header fields
  const todayStr = useMemo(() => getTodayIST(), []);
  const [receivingPlant, setReceivingPlant] = useState(defaultPlant);
  const [vehicleNumber, setVehicleNumber] = useState('');
  const [inwardDate, setInwardDate] = useState(todayStr);
  const [sourceType, setSourceType] = useState('plant'); // 'plant' | 'party_return' | 'vendor'
  const [returnCondition, setReturnCondition] = useState('resellable'); // 'resellable' | 'repair' | 'damaged'
  const [sourcePlant, setSourcePlant] = useState(() => (defaultPlant === 'E41 G2' ? 'D4' : 'E41 G2'));
  const [sourceName, setSourceName] = useState('');
  const [remarks, setRemarks] = useState('');
  const [showTransportFields, setShowTransportFields] = useState(false);
  const [driverName, setDriverName] = useState('');
  const [driverPhone, setDriverPhone] = useState('');
  const [transporterName, setTransporterName] = useState('');
  const [lrNumber, setLrNumber] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [sealNumber, setSealNumber] = useState('');

  // Models & warehouse stock for receivingPlant
  const [modelsCatalog, setModelsCatalog] = useState([]);
  const [stockMap, setStockMap] = useState({});
  const [loadingModels, setLoadingModels] = useState(false);
  const [loadingEdit, setLoadingEdit] = useState(Boolean(editId));
  const [submitting, setSubmitting] = useState(false);

  // Entry UI & Items state
  const [entryMode, setEntryMode] = useState('scan'); // 'scan' | 'manual'
  const [scanOperationMode, setScanOperationMode] = useState('add'); // 'add' | 'subtract'
  const scanOperationModeRef = useRef('add');
  useEffect(() => {
    scanOperationModeRef.current = scanOperationMode;
  }, [scanOperationMode]);

  const [showCameraScanner, setShowCameraScanner] = useState(false);
  const [scanText, setScanText] = useState('');
  const [lastScannedFeedback, setLastScannedFeedback] = useState(null);
  const [lastScannedModel, setLastScannedModel] = useState(null);

  const [items, setItems] = useState([]);
  const itemsRef = useRef([]);
  const commitItems = useCallback((updater) => {
    setItems((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      itemsRef.current = next;
      return next;
    });
  }, []);

  const [scannedUnitIds, setScannedUnitIds] = useState(() => new Set());
  const scannedUnitIdsRef = useRef(new Set());

  // Manual add form
  const [manualModelId, setManualModelId] = useState('');
  const [manualQty, setManualQty] = useState(1);

  // Scanner refs & timers
  const barcodeInputRef = useRef(null);
  const feedbackTimerRef = useRef(null);
  const lastRawScanRef = useRef({ code: '', op: 'add', time: 0 });
  const isProcessingScanRef = useRef(false);
  const globalBufferRef = useRef('');
  const globalLastKeyRef = useRef(0);
  const globalFlushTimerRef = useRef(null);
  const loadedEditRef = useRef(null);
  const draftInitRef = useRef(false);

  // Keep sourcePlant distinct from receivingPlant
  useEffect(() => {
    if (sourceType === 'plant' && sourcePlant === receivingPlant) {
      const other = COOLER_PLANTS.find((p) => p.id !== receivingPlant);
      if (other) setSourcePlant(other.id);
    }
  }, [sourceType, sourcePlant, receivingPlant]);

  // Sync receivingPlant when global plant changes in create mode
  useEffect(() => {
    if (!editId && activePlant && activePlant !== ALL_PLANTS_ID && activePlant !== 'F37') {
      setReceivingPlant(activePlant);
    }
  }, [activePlant, editId]);

  // Load ALL active cooler models (regardless of manufacturing plant so inter-plant transfers & returns always match) + receiving plant's stock
  const loadModelsAndStock = useCallback(async (targetPlant) => {
    const plant = normalizePlant(targetPlant || receivingPlant || DEFAULT_PLANT_ID);
    try {
      setLoadingModels(true);
      const [modelsRes, stockRes] = await Promise.all([
        fetch('/api/models?active_only=true&view=catalog&for_plant=ALL'),
        fetch(`/api/stock?plant=${encodeURIComponent(plant)}`),
      ]);
      const modelsJson = await modelsRes.json().catch(() => ({}));
      const stockJson = await stockRes.json().catch(() => ({}));

      const stockById = {};
      for (const row of stockJson.currentStock || []) {
        stockById[row.model_id] = Number(row.current_stock ?? 0);
      }
      setStockMap(stockById);

      const rawList = modelsJson.models || modelsJson.data || [];
      const filteredModels = rawList
        .filter((m) => !isRawMaterialModel(m) && resolveModelManufacturingPlant(m) !== 'F37')
        .map((m) => ({
          ...m,
          available_stock: stockById[m.id] ?? 0,
        }));
      setModelsCatalog(filteredModels);
    } catch (err) {
      console.error('Failed loading models/stock for inward:', err);
      showToast('Could not load cooler catalog', 'error');
    } finally {
      setLoadingModels(false);
    }
  }, [receivingPlant, showToast]);

  useEffect(() => {
    if (!editId) {
      loadModelsAndStock(receivingPlant);
    }
  }, [editId, receivingPlant, loadModelsAndStock]);

  // Load existing inward receipt if editing (?id=...)
  useEffect(() => {
    if (!editId || loadedEditRef.current === editId) return;
    loadedEditRef.current = editId;

    async function loadExistingInward() {
      try {
        setLoadingEdit(true);
        const res = await fetch(`/api/dispatch/inward/${encodeURIComponent(editId)}`);
        const json = await res.json();
        if (!res.ok || !json.success) {
          throw new Error(json.error || 'Vehicle Inward record not found');
        }
        const rec = json.data;
        const recvPlant = normalizePlant(rec.receiving_plant || DEFAULT_PLANT_ID);
        setReceivingPlant(recvPlant);
        setVehicleNumber(rec.vehicle_number || '');
        setInwardDate(rec.dispatch_date || todayStr);
        setSourceType(rec.source_type || 'plant');
        if (rec.source_type === 'plant' && rec.source_plant) {
          setSourcePlant(rec.source_plant);
        } else {
          setSourceName(rec.source_name || rec.from_location || '');
        }
        setRemarks(rec.clean_notes || '');

        const log = rec.logistics || {};
        setDriverName(log.driver_name || '');
        setDriverPhone(log.driver_phone || '');
        setTransporterName(log.transporter_name || '');
        setLrNumber(log.lr_number || '');
        setInvoiceNumber(log.invoice_number || '');
        setSealNumber(log.seal_number || '');
        if (log.driver_name || log.driver_phone || log.transporter_name || log.lr_number || log.invoice_number || log.seal_number) {
          setShowTransportFields(true);
        }

        const serialsByModelId = {};
        const restoredUnitKeys = [];
        for (const s of rec.inward_serials || []) {
          if (!s?.serial_number) continue;
          if (!serialsByModelId[s.model_id]) serialsByModelId[s.model_id] = [];
          serialsByModelId[s.model_id].push(s);
          for (const k of buildUnitUniquenessKeys({
            modelCode: s.model_code || '',
            qrData: s.qr_data || '',
            serialNumber: s.serial_number,
            rawQr: s.raw_qr || '',
          })) {
            restoredUnitKeys.push(k);
          }
          if (s.unique_key) restoredUnitKeys.push(s.unique_key);
        }
        scannedUnitIdsRef.current = new Set(restoredUnitKeys);
        setScannedUnitIds(new Set(restoredUnitKeys));

        const restoredItems = (rec.dispatch_items || []).map((di) => {
          const modelSerials = serialsByModelId[di.model_id] || [];
          return {
            model_id: di.model_id,
            model_name: di.cooler_models?.name || 'Cooler Model',
            model_code: di.cooler_models?.code || '',
            qr_data: di.cooler_models?.qr_data || di.cooler_models?.code || '',
            quantity: Number(di.quantity || 1),
            scanned_serials: modelSerials.map((s) => s.serial_number),
            scanned_qrs: modelSerials.map((s) => ({
              serial_number: s.serial_number,
              model_code: s.model_code || di.cooler_models?.code || '',
              qr_data: s.qr_data || di.cooler_models?.qr_data || '',
              raw_qr: s.raw_qr || '',
            })),
          };
        });
        commitItems(restoredItems);
        await loadModelsAndStock(recvPlant);
      } catch (err) {
        loadedEditRef.current = null;
        showToast(err.message || 'Failed to load Vehicle Inward entry', 'error');
        router.push('/dispatch?tab=inward');
      } finally {
        setLoadingEdit(false);
      }
    }
    loadExistingInward();
  }, [editId, todayStr, loadModelsAndStock, commitItems, showToast, router]);

  // Restore local draft on create mount
  useEffect(() => {
    if (editId) {
      draftInitRef.current = true;
      return;
    }
    try {
      const saved = typeof window !== 'undefined' ? localStorage.getItem(INWARD_DRAFT_KEY) : null;
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.vehicleNumber || (Array.isArray(parsed?.items) && parsed.items.length > 0)) {
          if (parsed.vehicleNumber) setVehicleNumber(parsed.vehicleNumber);
          if (parsed.sourceType) setSourceType(parsed.sourceType);
          if (parsed.sourcePlant) setSourcePlant(parsed.sourcePlant);
          if (parsed.sourceName) setSourceName(parsed.sourceName);
          if (parsed.inwardDate) setInwardDate(parsed.inwardDate);
          if (parsed.remarks) setRemarks(parsed.remarks);
          if (Array.isArray(parsed.items)) {
            commitItems(parsed.items);
            const keys = new Set();
            for (const it of parsed.items) {
              for (const q of it.scanned_qrs || []) {
                for (const k of buildUnitUniquenessKeys({
                  modelCode: q.model_code || it.model_code,
                  qrData: q.qr_data || it.qr_data || '',
                  serialNumber: q.serial_number,
                  rawQr: q.raw_qr || '',
                })) {
                  keys.add(k);
                }
              }
            }
            scannedUnitIdsRef.current = keys;
            setScannedUnitIds(new Set(keys));
          }
        }
      }
    } catch (e) {}
    draftInitRef.current = true;
  }, [editId, commitItems]);

  // Auto-save local draft in create mode
  useEffect(() => {
    if (editId || !draftInitRef.current) return;
    try {
      if (typeof window !== 'undefined') {
        if (vehicleNumber.trim() || items.length > 0) {
          localStorage.setItem(
            INWARD_DRAFT_KEY,
            JSON.stringify({
              vehicleNumber,
              sourceType,
              sourcePlant,
              sourceName,
              inwardDate,
              remarks,
              items,
              savedAt: Date.now(),
            })
          );
        }
      }
    } catch (e) {}
  }, [editId, vehicleNumber, sourceType, sourcePlant, sourceName, inwardDate, remarks, items]);

  const showFeedback = (text, type = 'success') => {
    setLastScannedFeedback({ text, type });
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = setTimeout(() => {
      setLastScannedFeedback(null);
    }, 5000);
  };

  // Focus recovery for Scan input when active
  useEffect(() => {
    if (entryMode === 'scan' && !showCameraScanner) {
      const t = setTimeout(() => barcodeInputRef.current?.focus({ preventScroll: true }), 80);
      return () => clearTimeout(t);
    }
  }, [entryMode, showCameraScanner]);

  // Handle QR scan (Gun HID or Camera)
  const handleScan = useCallback(
    async (rawQr, options = {}) => {
      const { source = 'camera' } = options;
      const { operation: prefixOp, cleanCode } = extractScanOperation(rawQr);
      if (!cleanCode) return;

      const effectiveOp = prefixOp || scanOperationModeRef.current || 'add';
      const nowMs = Date.now();
      const debounceMs = source === 'gun' ? 350 : 1200;
      if (
        lastRawScanRef.current.code === cleanCode &&
        lastRawScanRef.current.op === effectiveOp &&
        nowMs - lastRawScanRef.current.time < debounceMs
      ) {
        return;
      }
      lastRawScanRef.current = { code: cleanCode, op: effectiveOp, time: nowMs };

      if (isProcessingScanRef.current) return;
      isProcessingScanRef.current = true;

      try {
        let parsed = parseScannedQr(cleanCode, modelsCatalog);
        let matchedModel = parsed?.matchedModel || null;

        if (!matchedModel && modelsCatalog.length === 0) {
          const fallbackModel = parseScannedQr(cleanCode, JOSPO_20_ACTIVE_MODELS)?.matchedModel;
          if (fallbackModel) {
            const res = await fetch('/api/models?active_only=true&view=catalog&for_plant=ALL');
            const j = await res.json().catch(() => ({}));
            const list = (j.models || j.data || []).filter((m) => !isRawMaterialModel(m) && resolveModelManufacturingPlant(m) !== 'F37');
            if (list.length > 0) {
              setModelsCatalog(list);
              parsed = parseScannedQr(cleanCode, list);
              matchedModel = parsed?.matchedModel || null;
            }
          }
        }

        if (!matchedModel || !matchedModel.id) {
          playRejectTone();
          showFeedback(`❌ Unrecognized QR: "${cleanCode}". Use Manual Entry below or verify cooler QR.`, 'error');
          return;
        }

        const effectiveQrData = String(matchedModel.qr_data || parsed?.qrData || matchedModel.code || '').trim();
        const serialNum = parsed?.serialNumber || null;
        const boxKeys = serialNum
          ? buildUnitUniquenessKeys({
              modelCode: matchedModel.code,
              qrData: effectiveQrData,
              serialNumber: serialNum,
              rawQr: cleanCode,
            })
          : [];
        const uniqueId = parsed?.uniqueId || (serialNum ? formatQrSerialUniqueKey(effectiveQrData, matchedModel.code, serialNum) : null);

        if (effectiveOp === 'subtract') {
          const existingItem = (itemsRef.current || []).find((it) => it.model_id === matchedModel.id);
          if (!existingItem || existingItem.quantity <= 0) {
            playRejectTone();
            showFeedback(`⚠️ Cannot remove ${matchedModel.code}: Not in this inward vehicle.`, 'error');
            return;
          }

          if (boxKeys.length > 0 || uniqueId) {
            if (uniqueId) scannedUnitIdsRef.current.delete(uniqueId);
            for (const k of boxKeys) scannedUnitIdsRef.current.delete(k);
            setScannedUnitIds(new Set(scannedUnitIdsRef.current));
          }

          commitItems((prev) =>
            prev
              .map((it) => {
                if (it.model_id !== matchedModel.id) return it;
                const nextQty = it.quantity - 1;
                if (nextQty <= 0) return null;
                let nextSerials = [...(it.scanned_serials || [])];
                let nextQrs = [...(it.scanned_qrs || [])];
                if (serialNum) {
                  const idx = nextSerials.lastIndexOf(serialNum);
                  if (idx >= 0) {
                    nextSerials.splice(idx, 1);
                    if (idx < nextQrs.length) nextQrs.splice(idx, 1);
                  }
                } else if (nextSerials.length > nextQty) {
                  nextSerials = nextSerials.slice(0, nextQty);
                  nextQrs = nextQrs.slice(0, nextQty);
                }
                return { ...it, quantity: nextQty, scanned_serials: nextSerials, scanned_qrs: nextQrs };
              })
              .filter(Boolean)
          );

          playSubtractTone();
          showFeedback(`➖ Removed 1 × ${matchedModel.code}${serialNum ? ` (#${serialNum})` : ''}`, 'warning');
          return;
        }

        // ADD mode: only guard duplicate box within THIS vehicle inward entry (never block arriving/returned boxes!)
        const isDuplicateInTruck =
          (uniqueId && scannedUnitIdsRef.current.has(uniqueId)) ||
          boxKeys.some((k) => scannedUnitIdsRef.current.has(k));

        if (isDuplicateInTruck) {
          playRejectTone();
          showFeedback(`⚠️ Duplicate scan in this truck: ${matchedModel.code} (#${serialNum}) already added!`, 'error');
          return;
        }

        if (serialNum) {
          if (uniqueId) scannedUnitIdsRef.current.add(uniqueId);
          for (const k of boxKeys) scannedUnitIdsRef.current.add(k);
          setScannedUnitIds(new Set(scannedUnitIdsRef.current));
        }

        const qrRecord = serialNum
          ? {
              serial_number: serialNum,
              model_code: matchedModel.code,
              qr_data: effectiveQrData,
              raw_qr: cleanCode,
            }
          : null;

        commitItems((prev) => {
          const idx = prev.findIndex((it) => it.model_id === matchedModel.id);
          if (idx >= 0) {
            return prev.map((it, i) =>
              i === idx
                ? {
                    ...it,
                    quantity: Number(it.quantity || 0) + 1,
                    scanned_serials: serialNum ? [...(it.scanned_serials || []), serialNum] : (it.scanned_serials || []),
                    scanned_qrs: qrRecord ? [...(it.scanned_qrs || []), qrRecord] : (it.scanned_qrs || []),
                  }
                : it
            );
          }
          return [
            {
              model_id: matchedModel.id,
              model_name: matchedModel.name,
              model_code: matchedModel.code,
              qr_data: effectiveQrData,
              quantity: 1,
              scanned_serials: serialNum ? [serialNum] : [],
              scanned_qrs: qrRecord ? [qrRecord] : [],
            },
            ...prev,
          ];
        });

        setLastScannedModel({
          model_id: matchedModel.id,
          model_code: matchedModel.code,
          serialNumber: serialNum,
          uniqueId,
          boxKeys,
        });
        playScanTone();
        showFeedback(
          `✅ Added +1 ${matchedModel.name}${serialNum ? ` (Box #${serialNum})` : ''}`,
          'success'
        );
      } finally {
        isProcessingScanRef.current = false;
      }
    },
    [modelsCatalog, commitItems]
  );

  // Global barcode scanner keystroke capture when focus is not in another input
  useEffect(() => {
    if (typeof window === 'undefined' || entryMode !== 'scan' || showCameraScanner) return;

    const handleGlobalKeyDown = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = document.activeElement?.tagName?.toLowerCase();
      if (document.activeElement === barcodeInputRef.current) return;
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

      const now = Date.now();
      if (now - globalLastKeyRef.current > 120) {
        globalBufferRef.current = '';
      }
      globalLastKeyRef.current = now;

      if (e.key === 'Enter') {
        const val = globalBufferRef.current.trim();
        globalBufferRef.current = '';
        if (globalFlushTimerRef.current) clearTimeout(globalFlushTimerRef.current);
        if (val.length >= 4) {
          e.preventDefault();
          handleScan(val, { source: 'gun' });
        }
        return;
      }

      if (e.key.length === 1) {
        globalBufferRef.current += e.key;
        if (globalFlushTimerRef.current) clearTimeout(globalFlushTimerRef.current);
        globalFlushTimerRef.current = setTimeout(() => {
          const val = globalBufferRef.current.trim();
          globalBufferRef.current = '';
          if (val.length >= 6) {
            handleScan(val, { source: 'gun' });
          }
        }, 160);
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown);
      if (globalFlushTimerRef.current) clearTimeout(globalFlushTimerRef.current);
    };
  }, [entryMode, showCameraScanner, handleScan]);

  const handleManualScanSubmit = (e) => {
    e.preventDefault();
    const val = scanText.trim();
    if (!val) return;
    setScanText('');
    handleScan(val, { source: 'gun' });
    setTimeout(() => barcodeInputRef.current?.focus({ preventScroll: true }), 20);
  };

  const handleUndoLastScan = () => {
    if (!lastScannedModel) return;
    if (lastScannedModel.uniqueId) scannedUnitIdsRef.current.delete(lastScannedModel.uniqueId);
    for (const k of lastScannedModel.boxKeys || []) scannedUnitIdsRef.current.delete(k);
    setScannedUnitIds(new Set(scannedUnitIdsRef.current));

    commitItems((prev) => {
      const target = prev.find((it) => it.model_id === lastScannedModel.model_id);
      if (!target) return prev;
      const newQty = target.quantity - 1;
      if (newQty <= 0) return prev.filter((it) => it.model_id !== target.model_id);

      const prevSerials = target.scanned_serials || [];
      const prevQrs = target.scanned_qrs || [];
      const snIdx = lastScannedModel.serialNumber ? prevSerials.lastIndexOf(lastScannedModel.serialNumber) : -1;
      const remainingSerials = snIdx >= 0
        ? [...prevSerials.slice(0, snIdx), ...prevSerials.slice(snIdx + 1)]
        : prevSerials.slice(0, -1);
      const remainingQrs = snIdx >= 0 && snIdx < prevQrs.length
        ? [...prevQrs.slice(0, snIdx), ...prevQrs.slice(snIdx + 1)]
        : prevQrs.slice(0, -1);

      return prev.map((it) =>
        it.model_id === target.model_id
          ? { ...it, quantity: newQty, scanned_serials: remainingSerials, scanned_qrs: remainingQrs }
          : it
      );
    });

    playSubtractTone();
    showFeedback(`↩️ Undid -1 ${lastScannedModel.model_code}`, 'warning');
    setLastScannedModel(null);
  };

  const handleManualAdd = (e) => {
    e.preventDefault();
    if (!manualModelId) {
      showToast('Please select a cooler model.', 'warning');
      return;
    }
    const qty = parseInt(manualQty, 10);
    if (!Number.isInteger(qty) || qty <= 0) {
      showToast('Quantity must be a positive whole number.', 'warning');
      return;
    }
    const model = modelsCatalog.find((m) => m.id === manualModelId);
    if (!model) return;

    commitItems((prev) => {
      const idx = prev.findIndex((it) => it.model_id === model.id);
      if (idx >= 0) {
        return prev.map((it, i) => (i === idx ? { ...it, quantity: Number(it.quantity || 0) + qty } : it));
      }
      return [
        {
          model_id: model.id,
          model_name: model.name,
          model_code: model.code,
          qr_data: model.qr_data || model.code,
          quantity: qty,
          scanned_serials: [],
          scanned_qrs: [],
        },
        ...prev,
      ];
    });

    setManualModelId('');
    setManualQty(1);
    showToast(`Added +${qty} ${model.code} to Vehicle Inward list`, 'success');
  };

  const handleUpdateQty = (modelId, nextVal) => {
    const qty = parseInt(nextVal, 10);
    if (nextVal === '') {
      commitItems((prev) => prev.map((it) => (it.model_id === modelId ? { ...it, quantity: '' } : it)));
      return;
    }
    if (isNaN(qty) || qty < 0) return;

    commitItems((prev) =>
      prev
        .map((it) => {
          if (it.model_id !== modelId) return it;
          if (qty === 0) {
            for (const q of it.scanned_qrs || []) {
              for (const k of buildUnitUniquenessKeys({
                modelCode: it.model_code,
                qrData: q.qr_data || it.qr_data || '',
                serialNumber: q.serial_number,
                rawQr: q.raw_qr || '',
              })) {
                scannedUnitIdsRef.current.delete(k);
              }
            }
            setScannedUnitIds(new Set(scannedUnitIdsRef.current));
            return null;
          }

          let nextSerials = it.scanned_serials || [];
          let nextQrs = it.scanned_qrs || [];
          if (nextSerials.length > qty) {
            const removed = nextSerials.slice(qty);
            const removedQrs = nextQrs.slice(qty);
            nextSerials = nextSerials.slice(0, qty);
            nextQrs = nextQrs.slice(0, qty);
            for (let i = 0; i < removed.length; i++) {
              const rq = removedQrs[i];
              for (const k of buildUnitUniquenessKeys({
                modelCode: it.model_code,
                qrData: rq?.qr_data || it.qr_data || '',
                serialNumber: removed[i],
                rawQr: rq?.raw_qr || '',
              })) {
                scannedUnitIdsRef.current.delete(k);
              }
            }
            setScannedUnitIds(new Set(scannedUnitIdsRef.current));
          }
          return { ...it, quantity: qty, scanned_serials: nextSerials, scanned_qrs: nextQrs };
        })
        .filter(Boolean)
    );
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const cleanVehicle = vehicleNumber.trim().toUpperCase();
    if (!cleanVehicle) {
      showToast('Vehicle / Truck number is required.', 'warning');
      return;
    }
    if (sourceType !== 'plant' && !sourceName.trim()) {
      showToast('Please enter where this vehicle came from (Party / Vendor / Source name).', 'warning');
      return;
    }
    if (items.length === 0) {
      showToast('Please scan or add at least one cooler model.', 'warning');
      return;
    }

    const payloadItems = items.map((it) => {
      const qty = Math.max(1, parseInt(it.quantity, 10) || 1);
      return {
        model_id: it.model_id,
        model_code: it.model_code,
        qr_data: it.qr_data || '',
        quantity: qty,
        scanned_serials: (it.scanned_serials || []).slice(0, qty),
        scanned_qrs: (it.scanned_qrs || []).slice(0, qty),
      };
    });

    try {
      setSubmitting(true);
      const endpoint = editId
        ? `/api/dispatch/inward/${encodeURIComponent(editId)}`
        : '/api/dispatch/inward';
      const method = editId ? 'PUT' : 'POST';

      const res = await fetch(endpoint, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          receiving_plant: receivingPlant,
          vehicle_number: cleanVehicle,
          dispatch_date: inwardDate,
          source_type: sourceType,
          return_condition: sourceType === 'party_return' ? returnCondition : undefined,
          source_plant: sourceType === 'plant' ? sourcePlant : undefined,
          source_name: sourceType !== 'plant' ? sourceName.trim() : sourcePlant,
          remarks: remarks.trim(),
          driver_name: driverName.trim(),
          driver_phone: driverPhone.trim(),
          transporter_name: transporterName.trim(),
          lr_number: lrNumber.trim(),
          invoice_number: invoiceNumber.trim(),
          seal_number: sealNumber.trim(),
          items: payloadItems,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to save Vehicle Inward entry');
      }

      try {
        if (typeof window !== 'undefined') {
          if (!editId) localStorage.removeItem(INWARD_DRAFT_KEY);
          sessionStorage.removeItem('jospo_cached_dispatches');
          sessionStorage.removeItem('jospo_cached_inward');
          Object.keys(sessionStorage).forEach((k) => {
            if (k.startsWith('jospo_cached_stock_') || k.startsWith('jospo_dashboard_cache')) {
              sessionStorage.removeItem(k);
            }
          });
        }
      } catch (err) {}

      showToast(data.message || 'Vehicle Inward saved & stock added!', 'success');
      router.push('/dispatch?tab=inward');
    } catch (err) {
      console.error('Submit Vehicle Inward error:', err);
      showToast(err.message || 'Error saving Vehicle Inward', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const totalUnits = useMemo(
    () => items.reduce((sum, it) => sum + (parseInt(it.quantity, 10) || 0), 0),
    [items]
  );

  const modelOptions = useMemo(
    () =>
      modelsCatalog.map((m) => {
        const mfg = resolveModelManufacturingPlant(m);
        const stock = stockMap[m.id] ?? 0;
        return {
          id: m.id,
          value: m.id,
          code: m.code,
          name: m.name,
          sublabel: `Mfg: ${mfg} · ${receivingPlant} Stock: ${stock} pcs`,
        };
      }),
    [modelsCatalog, stockMap, receivingPlant]
  );

  if (loadingEdit) {
    return (
      <div className="py-16 text-center">
        <LoadingSpinner message="Loading Vehicle Inward entry..." size="lg" />
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="flex items-center space-x-2">
            <Link href="/dispatch?tab=inward" className="text-xs font-bold text-primary-700 hover:underline">
              ← Back to Vehicle Inward History
            </Link>
          </div>
          <h1 className="text-2xl font-extrabold text-gray-900 mt-1 flex items-center space-x-2">
            <span>📥</span>
            <span>{editId ? 'Edit Vehicle Inward (Gadi Entry)' : 'Vehicle Inward — Gadi Aayi (Scan / Manual)'}</span>
          </h1>
          <p className="text-xs text-gray-600 mt-0.5">
            Jab koi gadi plant par aaye, QR scan karke ya manually cooler models daal kar sidhe warehouse stock me add karein.
          </p>
        </div>

        <div className="flex items-center space-x-2 bg-emerald-50 border border-emerald-200 px-3.5 py-2 rounded-xl">
          <span className="text-xs text-emerald-800 font-semibold">Receiving Plant:</span>
          {isOwnerOrAdmin && !editId ? (
            <select
              value={receivingPlant}
              onChange={(e) => setReceivingPlant(e.target.value)}
              className="text-xs font-extrabold text-emerald-950 bg-white border border-emerald-300 rounded-lg px-2 py-1"
            >
              {COOLER_PLANTS.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          ) : (
            <span className="text-xs font-extrabold text-emerald-900">🏭 {receivingPlant}</span>
          )}
        </div>
      </div>

      {/* Vehicle & Source Info Form */}
      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="card space-y-4">
          <div className="flex items-center justify-between border-b border-gray-100 pb-2.5">
            <h2 className="text-sm font-extrabold text-gray-900">1. Vehicle &amp; Source Details</h2>
            {!editId && items.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (window.confirm('Clear current inward items & start fresh?')) {
                    commitItems([]);
                    scannedUnitIdsRef.current = new Set();
                    setScannedUnitIds(new Set());
                    setVehicleNumber('');
                    setRemarks('');
                    localStorage.removeItem(INWARD_DRAFT_KEY);
                  }
                }}
                className="text-xs text-rose-600 hover:underline font-semibold"
              >
                🗑️ Clear Draft
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <div>
              <label className="label text-xs">Vehicle / Truck No <span className="text-red-500">*</span></label>
              <input
                type="text"
                required
                value={vehicleNumber}
                onChange={(e) => setVehicleNumber(e.target.value.toUpperCase())}
                placeholder="e.g. RJ40GB1234"
                className="input-field font-mono uppercase text-sm font-bold"
              />
            </div>

            <div>
              <label className="label text-xs">Inward Date <span className="text-red-500">*</span></label>
              <input
                type="date"
                required
                value={inwardDate}
                onChange={(e) => setInwardDate(e.target.value)}
                className="input-field text-sm"
              />
            </div>

            <div>
              <label className="label text-xs">Came From (Source Type)</label>
              <select
                value={sourceType}
                onChange={(e) => setSourceType(e.target.value)}
                className="input-field text-sm font-semibold"
              >
                <option value="plant">🏭 Our Other Plant</option>
                <option value="party_return">🔄 Party / Dealer Return</option>
                <option value="vendor">🚛 Vendor / Supplier / Other</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {sourceType === 'plant' ? (
              <div>
                <label className="label text-xs">Source Plant (Kahan se aayi)</label>
                <select
                  value={sourcePlant}
                  onChange={(e) => setSourcePlant(e.target.value)}
                  className="input-field text-sm font-bold"
                >
                  {COOLER_PLANTS.filter((p) => p.id !== receivingPlant).map((p) => (
                    <option key={p.id} value={p.id}>🏭 {p.name}</option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="space-y-3">
                <div>
                  <label className="label text-xs">
                    {sourceType === 'party_return' ? 'Party / Dealer Name *' : 'Supplier / Source Name *'}
                  </label>
                  <input
                    type="text"
                    required
                    value={sourceName}
                    onChange={(e) => setSourceName(e.target.value)}
                    placeholder={sourceType === 'party_return' ? 'e.g. Sharma Electronics Jaipur' : 'e.g. Vendor / Outside Godown'}
                    className="input-field text-sm"
                  />
                </div>
                {sourceType === 'party_return' && (
                  <div>
                    <label className="label text-xs">Return Inspection Bucket</label>
                    <select
                      value={returnCondition}
                      onChange={(e) => setReturnCondition(e.target.value)}
                      className="input-field text-xs font-bold"
                    >
                      <option value="resellable">🟢 Resellable (Add to Sellable Stock)</option>
                      <option value="repair">🟡 Needs Repair (Isolate in Repair Bucket)</option>
                      <option value="damaged">🔴 Damaged / Scrap (Isolate in Damaged Bucket)</option>
                    </select>
                  </div>
                )}
              </div>
            )}

            <div>
              <label className="label text-xs">Remarks / Notes (Optional)</label>
              <input
                type="text"
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder="e.g. Unloaded at gate 2, all boxes verified"
                className="input-field text-sm"
              />
            </div>
          </div>

          <div>
            <button
              type="button"
              onClick={() => setShowTransportFields((prev) => !prev)}
              className="text-xs font-semibold text-indigo-700 hover:underline"
            >
              {showTransportFields ? '▼ Hide Driver / LR / Invoice details' : '▶ + Add Driver / LR / Invoice details (Optional)'}
            </button>

            {showTransportFields && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 mt-3 p-3 bg-gray-50 rounded-xl border border-gray-200">
                <input
                  type="text"
                  placeholder="Driver Name"
                  value={driverName}
                  onChange={(e) => setDriverName(e.target.value)}
                  className="input-field text-xs py-1.5"
                />
                <input
                  type="tel"
                  placeholder="Driver Phone"
                  value={driverPhone}
                  onChange={(e) => setDriverPhone(e.target.value)}
                  className="input-field text-xs py-1.5 font-mono"
                />
                <input
                  type="text"
                  placeholder="Transporter Name"
                  value={transporterName}
                  onChange={(e) => setTransporterName(e.target.value)}
                  className="input-field text-xs py-1.5"
                />
                <input
                  type="text"
                  placeholder="LR / Bilty No"
                  value={lrNumber}
                  onChange={(e) => setLrNumber(e.target.value.toUpperCase())}
                  className="input-field text-xs py-1.5 font-mono uppercase"
                />
                <input
                  type="text"
                  placeholder="Challan / Invoice No"
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                  className="input-field text-xs py-1.5 font-mono"
                />
                <input
                  type="text"
                  placeholder="Seal No"
                  value={sealNumber}
                  onChange={(e) => setSealNumber(e.target.value)}
                  className="input-field text-xs py-1.5 font-mono"
                />
              </div>
            )}
          </div>
        </div>

        {/* Box Entry Section: Scan + Manual seamlessly combined */}
        <div className="card space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 border-b border-gray-100 pb-3">
            <div>
              <h2 className="text-sm font-extrabold text-gray-900">2. Scan QR Codes ya Manually Models Add Karein</h2>
              <p className="text-[11px] text-gray-500">
                Aap dono modes (Scan aur Manual) use karke ek hi gadi ke saare items jod sakte hain.
              </p>
            </div>
            <div className="inline-flex p-1 bg-gray-100 rounded-xl space-x-1 self-start">
              <button
                type="button"
                onClick={() => setEntryMode('scan')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  entryMode === 'scan'
                    ? 'bg-white text-indigo-700 shadow-xs'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                🔫 Scan QR (Gun / Camera)
              </button>
              <button
                type="button"
                onClick={() => {
                  setEntryMode('manual');
                  setShowCameraScanner(false);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  entryMode === 'manual'
                    ? 'bg-white text-emerald-700 shadow-xs'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                ✍️ Manual Model Entry
              </button>
            </div>
          </div>

          {entryMode === 'scan' ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded-lg border border-gray-200 overflow-hidden text-xs font-bold">
                  <button
                    type="button"
                    onClick={() => setScanOperationMode('add')}
                    className={`px-3 py-1.5 ${
                      scanOperationMode === 'add'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-white text-gray-700 hover:bg-gray-50'
                    }`}
                  >
                    ➕ Add Box (+1)
                  </button>
                  <button
                    type="button"
                    onClick={() => setScanOperationMode('subtract')}
                    className={`px-3 py-1.5 ${
                      scanOperationMode === 'subtract'
                        ? 'bg-rose-600 text-white'
                        : 'bg-white text-gray-700 hover:bg-gray-50'
                    }`}
                  >
                    ➖ Remove Box (-1)
                  </button>
                </div>

                <div className="flex items-center space-x-2">
                  {lastScannedModel && (
                    <button
                      type="button"
                      onClick={handleUndoLastScan}
                      className="btn-secondary text-xs py-1.5 px-3 border-amber-300 text-amber-800 bg-amber-50 hover:bg-amber-100"
                    >
                      ↩️ Undo Last
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowCameraScanner((prev) => !prev)}
                    className="btn-secondary text-xs py-1.5 px-3"
                  >
                    {showCameraScanner ? '🔫 Use Barcode Gun' : '📷 Open Camera Scanner'}
                  </button>
                </div>
              </div>

              {showCameraScanner ? (
                <div className="max-w-md mx-auto border border-gray-200 rounded-xl overflow-hidden bg-black p-2">
                  <QRScanner
                    onScanSuccess={(text) => handleScan(text, { source: 'camera' })}
                    onScanError={(err) => console.warn('Camera scanner note:', err)}
                  />
                </div>
              ) : (
                <div className="flex gap-2">
                  <input
                    ref={barcodeInputRef}
                    type="text"
                    value={scanText}
                    onChange={(e) => setScanText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        handleManualScanSubmit(e);
                      }
                    }}
                    placeholder="Cursor yahan rakhein aur Barcode Gun se QR scan karein (e.g. JSP|ICECOOL-55|000042)"
                    className="input-field font-mono text-sm flex-1 border-2 border-indigo-300 focus:border-indigo-600 bg-indigo-50/30"
                  />
                  <button
                    type="button"
                    onClick={handleManualScanSubmit}
                    className="btn-primary text-xs px-4 font-bold whitespace-nowrap"
                  >
                    Scan / Enter
                  </button>
                </div>
              )}

              {lastScannedFeedback && (
                <div
                  className={`p-3 rounded-xl text-xs font-bold border ${
                    lastScannedFeedback.type === 'success'
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                      : lastScannedFeedback.type === 'warning'
                      ? 'bg-amber-50 border-amber-300 text-amber-900'
                      : 'bg-rose-50 border-rose-300 text-rose-900'
                  }`}
                >
                  {lastScannedFeedback.text}
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end bg-emerald-50/40 p-3.5 rounded-xl border border-emerald-200">
              <div className="sm:col-span-7">
                <label className="label text-xs">Select Cooler Model *</label>
                {loadingModels ? (
                  <LoadingSpinner size="sm" message="Loading cooler models..." />
                ) : (
                  <SearchableSelect
                    options={modelOptions}
                    value={manualModelId}
                    onChange={setManualModelId}
                    placeholder="Search model code or name (e.g. ICECOOL-55, NEO-100)..."
                  />
                )}
              </div>
              <div className="sm:col-span-2">
                <label className="label text-xs">Qty (pcs) *</label>
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={manualQty}
                  onChange={(e) => setManualQty(e.target.value)}
                  className="input-field text-sm font-bold text-center"
                />
              </div>
              <div className="sm:col-span-3">
                <button
                  type="button"
                  onClick={handleManualAdd}
                  className="btn-primary w-full text-xs py-2.5 bg-emerald-600 hover:bg-emerald-700 font-bold"
                >
                  ➕ Add to Vehicle List
                </button>
              </div>
            </div>
          )}

          {/* Received Items Table */}
          <div className="pt-2">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-gray-700">
                Coolers in this Vehicle ({items.length} models · {totalUnits} total pcs)
              </h3>
              <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                +{totalUnits} pcs will be added to {receivingPlant} stock
              </span>
            </div>

            {items.length === 0 ? (
              <div className="text-center py-8 border-2 border-dashed border-gray-200 rounded-xl bg-gray-50 text-xs text-gray-500">
                Abhi koi cooler add nahi hua hai. Upar Barcode Gun se scan karein ya Manual Model add karein.
              </div>
            ) : (
              <div className="border border-gray-200 rounded-xl overflow-hidden">
                <table className="min-w-full divide-y divide-gray-200 text-xs">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-3 py-2 text-left font-bold text-gray-600">Model</th>
                      <th className="px-3 py-2 text-center font-bold text-gray-600">{receivingPlant} Stock</th>
                      <th className="px-3 py-2 text-center font-bold text-gray-600">Incoming Qty</th>
                      <th className="px-3 py-2 text-right font-bold text-gray-600">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 bg-white">
                    {items.map((item) => {
                      const currentStock = stockMap[item.model_id] ?? 0;
                      const qtyNum = parseInt(item.quantity, 10) || 0;
                      const afterStock = currentStock + qtyNum;
                      return (
                        <tr key={item.model_id}>
                          <td className="px-3 py-2.5">
                            <div className="font-bold text-gray-900">{item.model_name}</div>
                            <div className="font-mono text-[11px] text-gray-500">{item.model_code}</div>
                            {Array.isArray(item.scanned_serials) && item.scanned_serials.length > 0 && (
                              <div className="flex flex-wrap gap-1 mt-1">
                                {item.scanned_serials.slice(0, 8).map((sn, i) => (
                                  <span
                                    key={`${sn}-${i}`}
                                    className="px-1.5 py-0.5 bg-indigo-50 text-indigo-800 border border-indigo-200 rounded font-mono text-[10px]"
                                  >
                                    #{sn}
                                  </span>
                                ))}
                                {item.scanned_serials.length > 8 && (
                                  <span className="text-[10px] text-gray-500 font-semibold">
                                    +{item.scanned_serials.length - 8} more
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-center">
                            <div className="text-gray-600 font-medium">{currentStock} pcs</div>
                            <div className="text-[10px] font-extrabold text-emerald-700">
                              ➔ {afterStock} pcs
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex items-center justify-center space-x-1">
                              <button
                                type="button"
                                onClick={() => handleUpdateQty(item.model_id, qtyNum - 1)}
                                className="w-7 h-7 rounded-lg bg-gray-100 hover:bg-gray-200 font-bold text-gray-700"
                              >
                                −
                              </button>
                              <input
                                type="number"
                                min="1"
                                value={item.quantity}
                                onChange={(e) => handleUpdateQty(item.model_id, e.target.value)}
                                className="w-14 text-center font-bold border border-gray-300 rounded-lg py-1 text-xs"
                              />
                              <button
                                type="button"
                                onClick={() => handleUpdateQty(item.model_id, qtyNum + 1)}
                                className="w-7 h-7 rounded-lg bg-gray-100 hover:bg-gray-200 font-bold text-gray-700"
                              >
                                +
                              </button>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <button
                              type="button"
                              onClick={() => handleUpdateQty(item.model_id, 0)}
                              className="text-rose-600 hover:text-rose-800 text-xs font-bold px-2 py-1 rounded hover:bg-rose-50"
                            >
                              🗑️
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Submit Actions */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
          <Link href="/dispatch?tab=inward" className="btn-secondary text-xs py-2.5 px-5 w-full sm:w-auto text-center">
            Cancel
          </Link>
          <button
            type="submit"
            disabled={submitting || items.length === 0}
            className="btn-success text-sm py-3 px-6 font-extrabold shadow-md w-full sm:w-auto"
          >
            {submitting
              ? 'Saving Stock...'
              : editId
              ? `💾 Update Vehicle Inward (${totalUnits} pcs)`
              : `✅ Add +${totalUnits} Coolers to ${receivingPlant} Stock`}
          </button>
        </div>
      </form>
    </div>
  );
}

export default function VehicleInwardPage() {
  return (
    <AppShell allowedRoles={['owner', 'admin', 'dispatch']}>
      <Suspense fallback={<LoadingSpinner message="Loading Vehicle Inward desk..." size="lg" />}>
        <VehicleInwardContent />
      </Suspense>
    </AppShell>
  );
}
