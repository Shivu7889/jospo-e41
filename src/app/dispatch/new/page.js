'use client';

import { useState, useEffect, useMemo, useCallback, useRef, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import AppShell from '@/components/AppShell';
import dynamic from 'next/dynamic';
import LoadingSpinner from '@/components/LoadingSpinner';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/components/Toast';
import { getSupabase } from '@/lib/supabase';
import { getTodayIST } from '@/lib/date';
import SearchableSelect from '@/components/SearchableSelect';

const QRScanner = dynamic(() => import('@/components/QRScanner'), {
  ssr: false,
  loading: () => <LoadingSpinner message="Starting camera scanner..." size="md" />,
});
const DeliveryChallanModal = dynamic(() => import('@/components/DeliveryChallanModal'), { ssr: false });
import {
  resolveDispatchType,
  formatDispatchRemarks,
  cleanDispatchRemarks,
  resolveDispatchLogistics,
  resolveDispatchSerialsList,
  isCoLoadingDispatch,
  resolveCoLoadingStatus,
  resolveNextLoadingPlant,
  resolveItemLoadedPlant,
  buildUnitUniquenessKeys,
  formatQrSerialUniqueKey,
} from '@/lib/dispatch';
import { usePlant } from '@/contexts/PlantContext';
import { useScanner } from '@/contexts/ScannerContext';
import {
  PLANTS,
  ALL_PLANTS_ID,
  DEFAULT_PLANT_ID,
  normalizePlant,
  getOtherPlants,
  formatPlantRemarks,
  cleanPlantRemarks,
  resolveDestinationPlant,
} from '@/lib/plants';

// Static 20 models registry to ensure zero-latency & offline scanning fallback
export const JOSPO_20_ACTIVE_MODELS = [
  { code: 'ICECOOL-55-CG-WG', name: 'Jospo Icecool 55 CG WG', qr_data: 'JOSPO-ICECOOL55CGWG' },
  { code: 'ICECOOL-55-NCG-WG', name: 'Jospo Icecool 55 NCG WG', qr_data: 'JOSPO-ICECOOL55LNCGWG' },
  { code: 'ICECOOL-65-CG-WG', name: 'Jospo Icecool 65 CG WG', qr_data: 'JOSPO-ICECOOL65LCGWG' },
  { code: 'ICECOOL-65-NCG-WG', name: 'Jospo Icecool 65 NCG WG', qr_data: 'JOSPO-ICECOOL65LNCGWG' },
  { code: 'NEO-100-CG-WG', name: 'Jospo Neo 100 CG WG', qr_data: 'JOSPO-NEO100CGWG' },
  { code: 'NEO-100-NCG-WG', name: 'Jospo Neo 100 NCG WG', qr_data: 'JOSPO-NEO100NCGWG' },
  { code: 'NEO-80-CG-WG', name: 'Jospo Neo 80 CG WG', qr_data: 'JOSPO-NEO80CGWG' },
  { code: 'NEO-80-NCG-WG', name: 'Jospo Neo 80 NCG WG', qr_data: 'JOSPO-NEO80NCGWG' },
  { code: 'ROLEX-35-CG-DG', name: 'Jospo Rolex 35 CG DG', qr_data: 'JOSPO-ROLEX35CGDG' },
  { code: 'ROLEX-35-CG-WG', name: 'Jospo Rolex 35 CG WG', qr_data: 'JOSPO-ROLEX35CGWG' },
  { code: 'ROLEX-35-NCG-DG', name: 'Jospo Rolex 35 NCG DG', qr_data: 'JOSPO-ROLEX35NCGDG' },
  { code: 'ROLEX-35-NCG-WG', name: 'Jospo Rolex 35 NCG WG', qr_data: 'JOSPO-ROLEX35NCGWG' },
  { code: 'ROLEX-65-CG-DG', name: 'Jospo Rolex 65 CG DG', qr_data: 'JOSPO-ROLEX65CGDG' },
  { code: 'ROLEX-65-CG-WG', name: 'Jospo Rolex 65 CG WG', qr_data: 'JOSPO-ROLEX65CGWG' },
  { code: 'ROLEX-65-NCG-DG', name: 'Jospo Rolex 65 NCG DG', qr_data: 'JOSPO-ROLEX65NCGDG' },
  { code: 'ROLEX-65-NCG-WG', name: 'Jopso Rolex 65 NCG WG', qr_data: 'JOSPO-JOPSOROLEX65NCGWG' },
  { code: 'SHINE-100-CG-WG', name: 'Jospo Shine 100 CG WG', qr_data: 'JOSPO-SHINE100CGWG' },
  { code: 'SHINE-100-NCG-WG', name: 'Jospo Shine 100 NCG WG', qr_data: 'JOSPO-SHINE100NCGWG' },
  { code: 'SHINE-80-CG-WG', name: 'Jospo Shine 80 CG WG', qr_data: 'JOSPO-SHINE80CGWG' },
  { code: 'SHINE-80-NCG-WG', name: 'Jospo Shine 80 NCG WG', qr_data: 'JOSPO-SHINE80NCGWG' },
  { code: 'TBC-ICECOOL-65-NCG-WG', name: 'Turbocare icecool 65 ncg wg', qr_data: 'TBC-ICECOOL65NCGWG' },
  { code: 'TBC-ICECOOL55NCGWG', name: 'Turbocare icecool 55 ncg wg', qr_data: 'TBC-ICECOOL55NCGWG' },
  { code: 'GLOBEAM-REGAL-35-NCG-WG', name: 'Globeam Regal 35 NCG WG', qr_data: 'GLOBEAMREGAL35NCGWG' },
  { code: 'GLOBEAM-REGAL-65-NCG-WG', name: 'Globeam Regal 65 NCG WG', qr_data: 'GLOBEAMREGAL65NCGWG' },
  { code: 'NEELKAMAL-ROLEX-35-NCG-WG', name: 'Neelkamal Rolex 35 NCG WG', qr_data: 'NEELKAMAL-ROLEX35NCGWG' },
];

function cleanAlphanumeric(str) {
  return (str || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// Detect explicit cooler brand so Jospo, Turbocare, Globeam, Neelkamal, and Agrim never collide
function detectBrand(str) {
  if (!str) return null;
  const lower = String(str).toLowerCase();
  const base = cleanAlphanumeric(lower);
  if (lower.includes('turbocare') || /\bturbo\b/.test(lower) || /\btbc\b/.test(lower) || base.startsWith('tbc') || base.startsWith('turbo')) {
    return 'turbocare';
  }
  if (lower.includes('globeam') || /\bglbm\b/.test(lower) || base.startsWith('glbm')) {
    return 'globeam';
  }
  if (lower.includes('neelkamal') || /\bnk\b/.test(lower) || base.startsWith('nk')) {
    return 'neelkamal';
  }
  if (lower.includes('agrim') || /\bagm\b/.test(lower) || base.startsWith('agrim')) {
    return 'agrim';
  }
  if (lower.includes('jospo') || lower.includes('jopso') || /\bjsp\b/.test(lower) || base.startsWith('jsp') || base.startsWith('jospo') || base.startsWith('jopso')) {
    return 'jospo';
  }
  return null;
}

function getModelBrand(model) {
  return detectBrand(`${model?.code || ''} ${model?.name || ''} ${model?.qr_data || ''}`) || 'jospo';
}

function stripBrandPrefix(base) {
  return base.replace(/^(?:jospo|jopso|jsp|turbocare|turbo|tbc|globeam|glbm|neelkamal|nk|agrim)+/, '');
}

function expandSpecVariations(str) {
  const base = cleanAlphanumeric(str);
  if (!base) return [];
  const variations = new Set([base]);

  for (const item of Array.from(variations)) {
    if (!item) continue;
    variations.add(item.replace(/(\d+)l([a-z]+)/, '$1$2'));
    variations.add(item.replace(/(\d+)(cg|ncg)/, '$1l$2'));
    variations.add(item.replace(/jopso/g, 'jospo'));
    variations.add(item.replace(/jospo/g, 'jopso'));
    if (item.startsWith('tbc')) {
      variations.add(item.replace(/^tbc/, 'turbocare'));
    } else if (item.startsWith('turbocare')) {
      variations.add(item.replace(/^turbocare/, 'tbc'));
    }
  }
  return Array.from(variations).filter(Boolean);
}

// Returns { strict: string[], brandless: string[] } without short brand+size shortcuts that swallow serial numbers
function getSignatures(str) {
  if (!str) return [];
  const full = expandSpecVariations(str);
  const base = cleanAlphanumeric(str);
  const noBrand = stripBrandPrefix(base);
  const brandless = noBrand && noBrand !== base ? expandSpecVariations(noBrand) : [];
  const withoutIcecool = brandless.map((v) => v.replace(/icecool/, '')).filter(Boolean);
  return Array.from(new Set([...full, ...brandless, ...withoutIcecool]));
}

function getStrictSignatures(str) {
  if (!str) return [];
  const full = expandSpecVariations(str);
  const base = cleanAlphanumeric(str);
  const noBrand = stripBrandPrefix(base);
  // Keep Jospo prefix optional on Jospo codes (e.g. ICECOOL-55-CG-WG vs JOSPO-ICECOOL55CGWG)
  const brand = detectBrand(str);
  if (!brand || brand === 'jospo') {
    const jospoWithPrefix = noBrand ? expandSpecVariations(`jospo${noBrand}`) : [];
    const noBrandVars = noBrand ? expandSpecVariations(noBrand) : [];
    return Array.from(new Set([...full, ...jospoWithPrefix, ...noBrandVars]));
  }
  return full;
}

function NewDispatchContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const editId = searchParams.get('id');

  const { employee } = useAuth();
  const { showToast } = useToast();
  const supabase = getSupabase();
  const { activePlant, isOwner, userPlant } = usePlant();

  // Multi-step navigation: 1 = Vehicle Details, 2 = Box Entry & Loading, 3 = Review & Confirm
  const [currentStep, setCurrentStep] = useState(1);
  const [entryMode, setEntryMode] = useState(null); // null (choose option) | 'scan' | 'manual'
  const [loadingInitial, setLoadingInitial] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submissionSuccess, setSubmissionSuccess] = useState(null); // { dispatchId, vehicleNumber, totalQty, status }
  const [showChallanModal, setShowChallanModal] = useState(false);
  const [countdown, setCountdown] = useState(3);
  const [existingDispatchStatus, setExistingDispatchStatus] = useState(null);
  const [dispatchType, setDispatchType] = useState('party'); // 'party' | 'local'

  // Default plant selection for origin
  const defaultPlant = useMemo(() => {
    if (activePlant && activePlant !== ALL_PLANTS_ID) return activePlant;
    if (userPlant && userPlant !== ALL_PLANTS_ID) return userPlant;
    return DEFAULT_PLANT_ID;
  }, [activePlant, userPlant]);

  // Form State - Step 1: Vehicle Details & Logistics
  const todayStr = useMemo(() => getTodayIST(), []);
  const [vehicleNumber, setVehicleNumber] = useState('');
  const [fromLocation, setFromLocation] = useState(defaultPlant);
  const fromLocationRef = useRef(fromLocation);
  useEffect(() => {
    fromLocationRef.current = fromLocation;
  }, [fromLocation]);
  const [destination, setDestination] = useState('');
  const [dispatchDate, setDispatchDate] = useState(todayStr);
  const [remarks, setRemarks] = useState('');

  // Batch 1 & 2 ERP State: Party Master + Driver / LR / E-Way Bill / Seal
  const [partyId, setPartyId] = useState(null);
  const [partyGstin, setPartyGstin] = useState('');
  const [partyPhone, setPartyPhone] = useState('');
  const [partyCity, setPartyCity] = useState('');
  const [partyAddress, setPartyAddress] = useState('');
  const [partiesList, setPartiesList] = useState([]);
  const [showPartyDropdown, setShowPartyDropdown] = useState(false);
  const [showPartyExtraFields, setShowPartyExtraFields] = useState(false);

  const [driverName, setDriverName] = useState('');
  const [driverPhone, setDriverPhone] = useState('');
  const [transporterName, setTransporterName] = useState('');
  const [lrNumber, setLrNumber] = useState('');
  const [ewayBillNo, setEwayBillNo] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [sealNumber, setSealNumber] = useState('');
  const [showLogisticsFields, setShowLogisticsFields] = useState(false);

  // Active serials loaded on other non-cancelled trucks (0ms cross-truck duplicate lock)
  const externalSerialMapRef = useRef({});
  const lastSerialSyncRef = useRef(0);

  // Preload Party Master suggestions & active cross-truck serial keys (and refresh on tab focus)
  useEffect(() => {
    fetch('/api/parties')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.success && Array.isArray(data.parties)) {
          setPartiesList(data.parties);
        }
      })
      .catch(() => {});

    const excludeParam = editId ? `&exclude_dispatch_id=${encodeURIComponent(editId)}` : '';
    const loadActiveSerialKeys = (force = false) => {
      const now = Date.now();
      if (!force && now - lastSerialSyncRef.current < 15000) return;
      lastSerialSyncRef.current = now;
      fetch(`/api/dispatch/serials?active_keys_only=true${excludeParam}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data?.success && data.keys && typeof data.keys === 'object') {
            externalSerialMapRef.current = data.keys;
          }
        })
        .catch(() => {});
    };

    loadActiveSerialKeys(true);

    const handleFocusRefresh = () => loadActiveSerialKeys(false);
    const handleVisibilityRefresh = () => {
      if (document.visibilityState === 'visible') {
        loadActiveSerialKeys(false);
      }
    };

    window.addEventListener('focus', handleFocusRefresh);
    document.addEventListener('visibilitychange', handleVisibilityRefresh);
    return () => {
      window.removeEventListener('focus', handleFocusRefresh);
      document.removeEventListener('visibilitychange', handleVisibilityRefresh);
    };
  }, [editId]);

  // Owner Planning Integration State
  const planIdParam = searchParams.get('plan_id');
  const vehicleParam = searchParams.get('vehicle');
  const destParam = searchParams.get('destination');
  const plantParam = searchParams.get('plant');
  const typeParam = searchParams.get('type');

  const [linkedPlanId, setLinkedPlanId] = useState(planIdParam || null);
  const [activePlanData, setActivePlanData] = useState(null);
  const [todayPlans, setTodayPlans] = useState([]);
  const [loadingTodayPlans, setLoadingTodayPlans] = useState(false);

  // 1. Fetch today's pending plans for active plant
  useEffect(() => {
    async function loadTodayPlans() {
      if (editId) return;
      try {
        setLoadingTodayPlans(true);
        const pParam = activePlant === ALL_PLANTS_ID ? 'ALL' : encodeURIComponent(activePlant);
        const res = await fetch(`/api/planning?date=${todayStr}&plant=${pParam}&status=pending`);
        const data = await res.json();
        if (data.success && Array.isArray(data.plans)) {
          setTodayPlans(data.plans);
        }
      } catch (err) {
        console.warn('Could not load today plans:', err);
      } finally {
        setLoadingTodayPlans(false);
      }
    }
    loadTodayPlans();
  }, [todayStr, activePlant, editId]);

  // 2. If plan_id or URL parameters are passed, apply them immediately
  useEffect(() => {
    if (planIdParam) {
      setLinkedPlanId(planIdParam);
      if (vehicleParam) setVehicleNumber(decodeURIComponent(vehicleParam).toUpperCase());
      if (destParam) setDestination(decodeURIComponent(destParam));
      if (plantParam) setFromLocation(normalizePlant(decodeURIComponent(plantParam)));
      if (typeParam) setDispatchType(decodeURIComponent(typeParam));

      fetch(`/api/planning?id=${encodeURIComponent(planIdParam)}`)
        .then((r) => r.json())
        .then((data) => {
          if (data.success && Array.isArray(data.plans) && data.plans.length > 0) {
            setActivePlanData(data.plans[0]);
          }
        })
        .catch(() => {});
    }
  }, [planIdParam, vehicleParam, destParam, plantParam, typeParam]);

  // Handler to select a plan from today's plans list
  const handleSelectPlan = (plan) => {
    setLinkedPlanId(plan.id);
    setActivePlanData(plan);
    setVehicleNumber(plan.vehicle_number || '');
    setDestination(plan.destination || '');
    setPartyId(null);
    setFromLocation(normalizePlant(plan.plant || 'E41 G2'));
    setDispatchType(plan.dispatch_type || 'party');
    if (plan.driver_phone) {
      setDriverPhone(plan.driver_phone);
      setShowLogisticsFields(true);
    }
    if (plan.notes) {
      setRemarks((prev) => (prev ? `${prev} | Plan: ${plan.notes}` : `Plan: ${plan.notes}`));
    }
    showToast(`Loaded plan for vehicle ${plan.vehicle_number || plan.destination}!`, 'success');
  };

  // Multi-Plant Co-Loading State (Shared Vehicle)
  const [isCoLoading, setIsCoLoading] = useState(false);
  const [nextLoadingPlant, setNextLoadingPlant] = useState(
    defaultPlant === 'E41 G2' ? 'D4' : (defaultPlant === 'C116' ? 'D4' : 'E41 G2')
  );

  useEffect(() => {
    if (nextLoadingPlant === fromLocation) {
      const other = PLANTS.find((p) => p.id !== fromLocation);
      if (other) setNextLoadingPlant(other.id);
    }
  }, [fromLocation, nextLoadingPlant]);

  // Ensure local dispatch destination is NEVER the same plant as fromLocation
  useEffect(() => {
    if (dispatchType === 'local') {
      const fromNorm = normalizePlant(fromLocation);
      const destNorm = normalizePlant(destination);
      if (fromNorm === destNorm || !destination) {
        const other = getOtherPlants(fromNorm)[0]?.id || '';
        if (other) setDestination(other);
      }
    }
  }, [fromLocation, dispatchType, destination]);

  // Items State - Step 2: Scanned & Manual Items
  // Item structure: { model_id, model_name, model_code, quantity, available_stock, scanned_serials: [] }
  const [items, setItems] = useState([]);
  const itemsRef = useRef([]);
  itemsRef.current = items;
  const commitItems = useCallback((updaterOrNext) => {
    const prev = Array.isArray(itemsRef.current) ? itemsRef.current : [];
    const next = typeof updaterOrNext === 'function' ? updaterOrNext(prev) : updaterOrNext;
    itemsRef.current = next;
    setItems(next);
    return next;
  }, []);

  // Catalog cache for instant offline/low-latency lookup
  const [modelsCatalog, setModelsCatalog] = useState([]);
  const [stockMap, setStockMap] = useState({}); // model_id -> stock quantity
  const [manualModelId, setManualModelId] = useState('');
  const [manualQuantity, setManualQuantity] = useState(1);

  const DISPATCH_DRAFT_KEY = 'jospo_dispatch_draft_v1';
  const [draftRestored, setDraftRestored] = useState(false);
  const [draftInfo, setDraftInfo] = useState(null); // { vehicle, destination, totalQty, itemCount, savedAt }
  const isDraftInitializedRef = useRef(false);
  const feedbackTimerRef = useRef(null);

  // Dual-Scanner Gun Mode ('add' = Gun 1 Load, 'subtract' = Gun 2 Remove)
  // Prefixed scans (-, SUB|, REM|, ADD|, etc.) automatically override this toggle per scan.
  const [scanOperationMode, setScanOperationMode] = useState('add');
  const scanOperationModeRef = useRef('add');
  const setScanMode = (mode) => {
    const next = mode === 'subtract' ? 'subtract' : 'add';
    scanOperationModeRef.current = next;
    setScanOperationMode(next);
  };
  const [showCameraScanner, setShowCameraScanner] = useState(false);

  // Live scan feedback banner
  const [lastScannedFeedback, setLastScannedFeedback] = useState(null); // { text, type: 'success' | 'removed' | 'warning' | 'error' | 'duplicate' }
  const [lastScannedModel, setLastScannedModel] = useState(null); // { model_id, model_code, model_name, timestamp }
  const [scannedUnitIds, setScannedUnitIds] = useState(new Set()); // State for UI rendering

  // Synchronous duplicate protection store & scan mutex
  const scannedUnitIdsRef = useRef(new Set());
  const isProcessingScanRef = useRef(false);
  const lastNonUniqueScanTimeRef = useRef(new Map());
  const lastRawScanRef = useRef({ code: '', op: '', time: 0 });
  const handleScanRef = useRef(null);

  // Hardware barcode scanner gun input, focus & global Background Scanner context
  const [barcodeInput, setBarcodeInput] = useState('');
  const barcodeInputRef = useRef(null);
  const barcodeBufferRef = useRef('');
  const lastKeyTimeRef = useRef(0);
  const tabIdRef = useRef(`tab-${Math.random().toString(36).slice(2, 9)}`);
  const broadcastChannelRef = useRef(null);
  const [tabHasFocus, setTabHasFocus] = useState(true);

  const {
    scannerArmed,
    armScanner,
    disarmScanner,
    serialSupported,
    serialConnected,
    serialConnecting,
    serialRxCount,
    serialLastRaw,
    serialLastError,
    serialIgnoredCount,
    serialLastStatus,
    connectSerialScanner,
    disconnectSerialScanner,
    queuedScans,
    queuedCount,
    applyQueuedScans,
    clearQueuedScans,
    registerScanConsumer,
  } = useScanner() || {};

  const scannerArmedRef = useRef(scannerArmed !== false);
  scannerArmedRef.current = scannerArmed !== false;

  const enterScanMode = useCallback(() => {
    setEntryMode('scan');
    scannerArmedRef.current = true;
    armScanner?.();
  }, [armScanner]);

  const exitScanMode = useCallback(
    (nextMode = null) => {
      setEntryMode(nextMode);
      disarmScanner?.({ clearQueue: false });
    },
    [disarmScanner]
  );

  // Load models catalog and current stock for origin plant (with multi-tier fallback)
  const loadModelsAndStock = useCallback(async (targetPlant = null) => {
    try {
      let loadedModels = [];
      let loadedStocks = {};
      const plantToLoad = normalizePlant(targetPlant || fromLocationRef.current);

      // 1. Try fetching via API stock route scoped to the origin plant
      try {
        const res = await fetch(`/api/stock?plant=${encodeURIComponent(plantToLoad)}`);
        if (res.ok) {
          const data = await res.json();
          const stockItems = data.currentStock || data.stock || [];
          if (data.success && stockItems.length > 0) {
            loadedModels = stockItems.map((m) => ({
              id: m.model_id || m.id,
              name: m.model_name || m.name,
              code: m.model_code || m.code,
              qr_data: m.qr_data || m.model_code || m.code,
              manufacturing_plant: m.manufacturing_plant,
              current_stock: m.current_stock ?? 0,
              is_active: true,
            }));
            stockItems.forEach((m) => {
              const mid = m.model_id || m.id;
              loadedStocks[mid] = m.current_stock ?? 0;
            });
          }
        }
      } catch (apiErr) {
        console.warn('API stock fetch fallback to models:', apiErr);
      }

      // 2. Try fetching via /api/models route with dispatch view if stock API returned no items
      if (loadedModels.length === 0) {
        try {
          const res = await fetch(`/api/models?active_only=true&for_plant=${encodeURIComponent(plantToLoad)}&view=dispatch`);
          if (res.ok) {
            const data = await res.json();
            if (data.success && data.models?.length > 0) {
              loadedModels = data.models;
              data.models.forEach((m) => {
                loadedStocks[m.id] = m.current_stock ?? 0;
              });
            }
          }
        } catch (mErr) {
          console.warn('API models fetch fallback to direct supabase:', mErr);
        }
      }

      // 3. Fallback to direct supabase query strictly scoped by plant
      if (loadedModels.length === 0 && supabase) {
        if (plantToLoad === 'C116' || plantToLoad === 'F37') {
          // Only load models belonging to this independent plant
          const { data: plantModels } = await supabase
            .from('cooler_models')
            .select('*')
            .eq('is_active', true)
            .eq('manufacturing_plant', plantToLoad)
            .order('code', { ascending: true });

          if (plantModels && plantModels.length > 0) {
            loadedModels = plantModels;
            const { data: txs } = await supabase
              .from('stock_transactions')
              .select('model_id, quantity')
              .eq('plant', plantToLoad);
            (txs || []).forEach((t) => {
              loadedStocks[t.model_id] = (loadedStocks[t.model_id] || 0) + Number(t.quantity || 0);
            });
          }
        } else if (plantToLoad === 'D4') {
          // D4 is co-loading hub: models are visible, but stock is strictly D4 warehouse stock (0 if none)
          const { data: allModels } = await supabase
            .from('cooler_models')
            .select('*')
            .eq('is_active', true)
            .order('code', { ascending: true });

          if (allModels && allModels.length > 0) {
            loadedModels = allModels;
            const { data: txs } = await supabase
              .from('stock_transactions')
              .select('model_id, quantity')
              .eq('plant', 'D4');
            (txs || []).forEach((t) => {
              loadedStocks[t.model_id] = (loadedStocks[t.model_id] || 0) + Number(t.quantity || 0);
            });
          }
        } else {
          // E41 G2 plant
          const { data: e41Models } = await supabase
            .from('cooler_models')
            .select('*')
            .eq('is_active', true)
            .order('code', { ascending: true });

          if (e41Models && e41Models.length > 0) {
            loadedModels = e41Models;
            const { data: txs } = await supabase
              .from('stock_transactions')
              .select('model_id, quantity')
              .eq('plant', 'E41 G2');
            (txs || []).forEach((t) => {
              loadedStocks[t.model_id] = (loadedStocks[t.model_id] || 0) + Number(t.quantity || 0);
            });
          }
        }
      }

      // 4. Fallback to active models registry if API / DB queries returned empty
      if (loadedModels.length === 0) {
        loadedModels = JOSPO_20_ACTIVE_MODELS.map((m, idx) => ({
          id: `local-model-${idx + 1}`,
          ...m,
          is_active: true,
        }));
      }

      setModelsCatalog(loadedModels);
      setStockMap(loadedStocks);
    } catch (err) {
      console.error('Error preloading models & stock:', err);
    }
  }, [supabase]);

  const loadedEditIdRef = useRef(null);
  const [editSecondPlant, setEditSecondPlant] = useState(null);
  const [editThirdPlant, setEditThirdPlant] = useState(null);
  const [editCoLoadingStatus, setEditCoLoadingStatus] = useState('not_applicable');

  // Load existing draft/confirmed dispatch if editing
  const loadExistingDraft = useCallback(async (id) => {
    if (!id || loadedEditIdRef.current === id) return;
    loadedEditIdRef.current = id;
    try {
      setLoadingInitial(true);
      const res = await fetch(`/api/dispatch/${encodeURIComponent(id)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Dispatch record not found');
      const dispatch = json.data;
      if (!dispatch) throw new Error('Dispatch record not found');

      if (dispatch.status === 'cancelled') {
        showToast('Cancelled dispatches cannot be edited.', 'warning');
        router.push('/dispatch');
        return;
      }

      const isAdmin = employee?.role === 'admin' || employee?.role === 'owner';
      if (dispatch.status !== 'draft' && !isAdmin) {
        showToast('Only draft dispatches can be edited.', 'warning');
        router.push('/dispatch');
        return;
      }

      const normalizedDispatchPlant = normalizePlant(dispatch.from_location || 'E41 G2');
      setExistingDispatchStatus(dispatch.status);
      setDispatchType(resolveDispatchType(dispatch));

      setVehicleNumber(dispatch.vehicle_number || '');
      setFromLocation(normalizedDispatchPlant);
      loadModelsAndStock(normalizedDispatchPlant);
      setDestination(dispatch.destination || '');
      setDispatchDate(dispatch.dispatch_date || todayStr);
      const rawCleanRemarks = cleanDispatchRemarks(dispatch.remarks) || '';
      setRemarks(rawCleanRemarks.split('Verified Box Serials:')[0].trim());

      // Restore co-loading flags so Admin/Owner edits don't destroy multi-plant routing
      const existingCoLoad = isCoLoadingDispatch(dispatch);
      setIsCoLoading(existingCoLoad);
      setEditCoLoadingStatus(existingCoLoad ? resolveCoLoadingStatus(dispatch) : 'not_applicable');
      setEditSecondPlant(dispatch.second_plant || null);
      setEditThirdPlant(dispatch.third_plant || null);
      const resolvedNext = resolveNextLoadingPlant(dispatch);
      if (resolvedNext) setNextLoadingPlant(resolvedNext);

      // Restore Party Master & Logistics fields
      const log = resolveDispatchLogistics(dispatch);
      setPartyId(log.party_id || null);
      setPartyGstin(log.party_gstin || '');
      setPartyPhone(log.party_phone || '');
      setPartyCity(log.party_city || '');
      setPartyAddress(log.party_address || '');
      setDriverName(log.driver_name || '');
      setDriverPhone(log.driver_phone || '');
      setTransporterName(log.transporter_name || '');
      setLrNumber(log.lr_number || '');
      setEwayBillNo(log.eway_bill_no || '');
      setInvoiceNumber(log.invoice_number || '');
      setSealNumber(log.seal_number || '');
      if (
        log.driver_name ||
        log.driver_phone ||
        log.transporter_name ||
        log.lr_number ||
        log.eway_bill_no ||
        log.invoice_number ||
        log.seal_number
      ) {
        setShowLogisticsFields(true);
      }

      // Restore scanned serials & QR metadata mapped per model code
      const existingSerialsList = resolveDispatchSerialsList(dispatch);
      const serialsByCode = {};
      const qrsByCode = {};
      const restoredUnitKeys = [];
      for (const s of existingSerialsList) {
        if (!s.serial_number) continue;
        const code = s.model_code || '';
        if (!serialsByCode[code]) serialsByCode[code] = [];
        if (!qrsByCode[code]) qrsByCode[code] = [];
        serialsByCode[code].push(s.serial_number);
        qrsByCode[code].push({
          serial_number: s.serial_number,
          model_code: code,
          qr_data: s.qr_data || '',
          raw_qr: s.raw_qr || '',
        });
        const unitKeys = buildUnitUniquenessKeys({
          modelCode: code,
          qrData: s.qr_data || '',
          serialNumber: s.serial_number,
          rawQr: s.raw_qr || '',
        });
        for (const k of unitKeys) restoredUnitKeys.push(k);
        if (s.unique_key) restoredUnitKeys.push(s.unique_key);
      }
      scannedUnitIdsRef.current = new Set(restoredUnitKeys);
      setScannedUnitIds(new Set(restoredUnitKeys));

      // Load items preserving each item's loaded_plant
      const loadedItems = (dispatch.dispatch_items || []).map((di) => {
        const mCode = di.cooler_models?.code || di.model_id;
        return {
          model_id: di.model_id,
          model_name: di.cooler_models?.name || 'Cooler Model',
          model_code: mCode,
          qr_data: di.cooler_models?.qr_data || mCode,
          quantity: di.quantity,
          loaded_plant: resolveItemLoadedPlant(di, dispatch),
          available_stock: 0, // Will be updated by stockMap
          scanned_serials: serialsByCode[mCode] || [],
          scanned_qrs: qrsByCode[mCode] || [],
        };
      });

      commitItems(loadedItems);
      // Auto move to step 2 if editing an existing dispatch
      setCurrentStep(2);
    } catch (err) {
      loadedEditIdRef.current = null;
      console.error('Error loading dispatch:', err);
      showToast(err.message || 'Failed to load dispatch', 'error');
      router.push('/dispatch');
    } finally {
      setLoadingInitial(false);
    }
  }, [loadModelsAndStock, showToast, router, todayStr, employee]);

  // Initial data loading and active plant sync
  useEffect(() => {
    if (editId) {
      loadExistingDraft(editId);
      return;
    }
    if (activePlant && activePlant !== ALL_PLANTS_ID) {
      const plantId = normalizePlant(activePlant);
      setFromLocation(plantId);
      loadModelsAndStock(plantId);
    } else {
      loadModelsAndStock();
    }
  }, [editId, activePlant, loadModelsAndStock, loadExistingDraft]);

  // Keep items' available_stock synced with stockMap
  useEffect(() => {
    if (Object.keys(stockMap).length > 0) {
      commitItems((prev) =>
        prev.map((item) => ({
          ...item,
          available_stock: stockMap[item.model_id] ?? item.available_stock ?? 0,
        }))
      );
    }
  }, [stockMap, commitItems]);

  // Countdown timer on success redirect (pauses automatically while Delivery Challan modal is open)
  useEffect(() => {
    let timer;
    if (submissionSuccess && !showChallanModal) {
      timer = setInterval(() => {
        setCountdown((prev) => {
          if (prev <= 1) {
            clearInterval(timer);
            router.push('/dispatch');
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    }
    return () => clearInterval(timer);
  }, [submissionSuccess, showChallanModal, router]);

  // Restore persistent draft on mount (skip when editing existing dispatch or loading from a plan)
  useEffect(() => {
    if (editId || planIdParam) {
      isDraftInitializedRef.current = true;
      return;
    }

    try {
      if (typeof window !== 'undefined') {
        const savedDraft = localStorage.getItem(DISPATCH_DRAFT_KEY);
        if (savedDraft) {
          const parsed = JSON.parse(savedDraft);
          const hasItems = Array.isArray(parsed?.items) && parsed.items.length > 0;
          const hasVehicle = Boolean(parsed?.vehicleNumber?.trim());
          if (hasItems || hasVehicle) {
            if (parsed.vehicleNumber) setVehicleNumber(parsed.vehicleNumber);
            if (activePlant && activePlant !== ALL_PLANTS_ID) {
              setFromLocation(normalizePlant(activePlant));
            } else if (parsed.fromLocation) {
              setFromLocation(parsed.fromLocation);
            }
            if (parsed.destination) setDestination(parsed.destination);
            if (parsed.dispatchDate) setDispatchDate(parsed.dispatchDate);
            if (parsed.remarks) setRemarks(parsed.remarks);
            if (parsed.partyId) setPartyId(parsed.partyId);
            if (parsed.partyGstin) setPartyGstin(parsed.partyGstin);
            if (parsed.partyPhone) setPartyPhone(parsed.partyPhone);
            if (parsed.partyCity) setPartyCity(parsed.partyCity);
            if (parsed.partyAddress) setPartyAddress(parsed.partyAddress);
            if (parsed.driverName) setDriverName(parsed.driverName);
            if (parsed.driverPhone) setDriverPhone(parsed.driverPhone);
            if (parsed.transporterName) setTransporterName(parsed.transporterName);
            if (parsed.lrNumber) setLrNumber(parsed.lrNumber);
            if (parsed.ewayBillNo) setEwayBillNo(parsed.ewayBillNo);
            if (parsed.invoiceNumber) setInvoiceNumber(parsed.invoiceNumber);
            if (parsed.sealNumber) setSealNumber(parsed.sealNumber);

            if (parsed.dispatchType) setDispatchType(parsed.dispatchType);
            if (typeof parsed.isCoLoading === 'boolean') setIsCoLoading(parsed.isCoLoading);
            if (parsed.nextLoadingPlant) setNextLoadingPlant(parsed.nextLoadingPlant);
            if (parsed.scanOperationMode) setScanMode(parsed.scanOperationMode);
            if (parsed.entryMode) {
              setEntryMode(parsed.entryMode);
              if (parsed.entryMode === 'scan' && (parsed.currentStep || 1) === 2) {
                scannerArmedRef.current = true;
                armScanner?.();
              }
            }

            if (hasItems) {
              commitItems(parsed.items);
              const restoredIds = Array.isArray(parsed.scannedUnitIds) && parsed.scannedUnitIds.length > 0
                ? [...parsed.scannedUnitIds]
                : [];
              for (const i of parsed.items) {
                for (const q of i.scanned_qrs || []) {
                  for (const k of buildUnitUniquenessKeys({
                    modelCode: q.model_code || i.model_code,
                    qrData: q.qr_data || i.qr_data || '',
                    serialNumber: q.serial_number,
                    rawQr: q.raw_qr || '',
                  })) {
                    restoredIds.push(k);
                  }
                }
                for (const s of i.scanned_serials || []) {
                  restoredIds.push(`${i.model_code}::${s}`);
                }
              }

              scannedUnitIdsRef.current = new Set(restoredIds);
              setScannedUnitIds(new Set(restoredIds));
              setCurrentStep(parsed.currentStep || 2);
            } else {
              setCurrentStep(parsed.currentStep || 1);
            }

            const totalLoadedQty = (parsed.items || []).reduce(
              (sum, item) => sum + (Number(item.quantity) || 0),
              0
            );

            setDraftRestored(true);
            setDraftInfo({
              vehicle: parsed.vehicleNumber || 'Unassigned Vehicle',
              destination: parsed.destination || '',
              totalQty: totalLoadedQty,
              itemCount: parsed.items?.length || 0,
              savedAt: parsed.savedAt
                ? new Date(parsed.savedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                : '',
            });
          }
        }
      }
    } catch (err) {
      console.warn('Could not restore dispatch draft from storage:', err);
    } finally {
      isDraftInitializedRef.current = true;
    }
  }, [editId]);

  // Auto-save active draft into localStorage on every change
  useEffect(() => {
    if (editId || !isDraftInitializedRef.current || submissionSuccess) return;

    try {
      if (typeof window !== 'undefined') {
        const hasContent = Boolean(vehicleNumber.trim()) || items.length > 0;
        if (hasContent) {
          const snapshot = {
            vehicleNumber,
            fromLocation,
            destination,
            dispatchDate,
            remarks,
            partyId,
            partyGstin,
            partyPhone,
            partyCity,
            partyAddress,
            driverName,
            driverPhone,
            transporterName,
            lrNumber,
            ewayBillNo,
            invoiceNumber,
            sealNumber,
            items,
            scannedUnitIds: Array.from(scannedUnitIdsRef.current),
            currentStep,
            entryMode,
            scanOperationMode,
            dispatchType,
            isCoLoading,
            nextLoadingPlant,
            savedAt: Date.now(),
          };
          localStorage.setItem(DISPATCH_DRAFT_KEY, JSON.stringify(snapshot));
          try {
            broadcastChannelRef.current?.postMessage({
              sender: tabIdRef.current,
              snapshot,
            });
          } catch (bcErr) {}
        }
      }
    } catch (err) {
      console.warn('Auto-save error:', err);
    }
  }, [
    vehicleNumber,
    fromLocation,
    destination,
    dispatchDate,
    remarks,
    partyId,
    partyGstin,
    partyPhone,
    partyCity,
    partyAddress,
    driverName,
    driverPhone,
    transporterName,
    lrNumber,
    ewayBillNo,
    invoiceNumber,
    sealNumber,
    items,
    currentStep,
    entryMode,
    scanOperationMode,
    dispatchType,
    isCoLoading,
    nextLoadingPlant,
    editId,
    submissionSuccess,
  ]);

  // Cross-tab draft & scan sync (keeps Dispatch synced if user keeps a Scanner window open)
  useEffect(() => {
    if (editId || typeof window === 'undefined') return;
    let channel = null;

    const applyRemoteSnapshot = (parsed) => {
      if (!parsed || !Array.isArray(parsed.items)) return;
      setItems(parsed.items);
      itemsRef.current = parsed.items;
      const restoredIds = Array.isArray(parsed.scannedUnitIds) ? [...parsed.scannedUnitIds] : [];
      for (const i of parsed.items) {
        for (const q of i.scanned_qrs || []) {
          for (const k of buildUnitUniquenessKeys({
            modelCode: q.model_code || i.model_code,
            qrData: q.qr_data || i.qr_data || '',
            serialNumber: q.serial_number,
            rawQr: q.raw_qr || '',
          })) {
            restoredIds.push(k);
          }
        }
        for (const s of i.scanned_serials || []) {
          restoredIds.push(`${i.model_code}::${s}`);
        }
      }
      scannedUnitIdsRef.current = new Set(restoredIds);
      setScannedUnitIds(new Set(restoredIds));
    };

    try {
      if ('BroadcastChannel' in window) {
        channel = new BroadcastChannel('jospo_dispatch_draft_sync');
        broadcastChannelRef.current = channel;
        channel.onmessage = (event) => {
          const msg = event?.data;
          if (!msg || msg.sender === tabIdRef.current || !msg.snapshot) return;
          applyRemoteSnapshot(msg.snapshot);
        };
      }
    } catch (e) {}

    const handleStorageSync = (e) => {
      if (e.key !== DISPATCH_DRAFT_KEY || !e.newValue) return;
      try {
        applyRemoteSnapshot(JSON.parse(e.newValue));
      } catch (err) {}
    };
    window.addEventListener('storage', handleStorageSync);

    return () => {
      window.removeEventListener('storage', handleStorageSync);
      try {
        channel?.close();
      } catch (e) {}
      broadcastChannelRef.current = null;
    };
  }, [editId]);

  // Register active dispatch page as live consumer for queued/background COM scans
  useEffect(() => {
    if (!registerScanConsumer) return;
    if (currentStep !== 2 || normalizePlant(fromLocation) === 'F37') return;

    const unregister = registerScanConsumer(async (code, opts) => {
      if (handleScanRef.current) {
        return await handleScanRef.current(code, { ...opts, fromQueue: true });
      }
      return true;
    });

    return () => {
      unregister?.();
    };
  }, [registerScanConsumer, currentStep, fromLocation]);

  // Tab focus & visibility recovery: clear stale keystroke buffers on leave, reclaim gun input focus on return
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    const updateFocusState = () => {
      const visibleAndFocused = document.visibilityState === 'visible' && document.hasFocus();
      setTabHasFocus(visibleAndFocused);

      if (!visibleAndFocused) {
        // Clear half-typed keystrokes when leaving tab/desktop so returning never corrupts next scan
        barcodeBufferRef.current = '';
        lastKeyTimeRef.current = 0;
        return;
      }

      if (currentStep === 2 && entryMode === 'scan') {
        setTimeout(() => {
          const activeTag = document.activeElement?.tagName?.toLowerCase();
          if (activeTag !== 'input' && activeTag !== 'textarea' && activeTag !== 'select') {
            barcodeInputRef.current?.focus({ preventScroll: true });
          }
        }, 40);
      }
    };

    updateFocusState();
    window.addEventListener('focus', updateFocusState);
    window.addEventListener('blur', updateFocusState);
    document.addEventListener('visibilitychange', updateFocusState);
    return () => {
      window.removeEventListener('focus', updateFocusState);
      window.removeEventListener('blur', updateFocusState);
      document.removeEventListener('visibilitychange', updateFocusState);
    };
  }, [currentStep, entryMode]);

  // Auto-focus barcode input whenever entering Step 2 Scan mode
  useEffect(() => {
    if (currentStep === 2 && entryMode === 'scan' && !showCameraScanner) {
      const timer = setTimeout(() => {
        barcodeInputRef.current?.focus({ preventScroll: true });
      }, 60);
      return () => clearTimeout(timer);
    }
  }, [currentStep, entryMode, showCameraScanner]);

  // Clean up feedback timer on unmount
  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    };
  }, []);

  // Audio/vibration helper for scan success
  const playScanTone = () => {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1046.5, ctx.currentTime); // C6
      gain.gain.setValueAtTime(0.2, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.15);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.15);
    } catch (e) {}
  };

  // Audio/vibration helper for duplicate or rejected scan
  const playRejectTone = () => {
    try {
      if (typeof window !== 'undefined' && 'vibrate' in navigator) {
        navigator.vibrate([180, 80, 180]);
      }
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(220, ctx.currentTime); // Low warning buzz
      gain.gain.setValueAtTime(0.25, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.22);
    } catch (e) {}
  };

  // Distinct descending double-tone for Gun 2 (Subtract / Unload)
  const playSubtractTone = () => {
    try {
      if (typeof window !== 'undefined' && 'vibrate' in navigator) {
        navigator.vibrate(60);
      }
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(640, ctx.currentTime);
      osc.frequency.setValueAtTime(420, ctx.currentTime + 0.08);
      gain.gain.setValueAtTime(0.22, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.19);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.19);
    } catch (e) {}
  };

  // Detect 2-gun operation prefix configured on Gun 1 (Add) or Gun 2 (Subtract).
  // Subtract prefixes: "-", "SUB|", "SUB:", "SUB-", "REM|", "REM:", "REMOVE|", "REMOVE:", "DEL|", "DEL:", "MINUS|", "MINUS:"
  // Add prefixes: "+", "ADD|", "ADD:", "PLUS|", "LOAD|", "LOAD:"
  const extractScanOperation = (rawQr) => {
    const trimmed = (rawQr || '').trim();
    if (!trimmed) return { operation: null, cleanCode: '' };

    const upper = trimmed.toUpperCase();
    const subtractPrefixes = [
      'REMOVE|', 'REMOVE:', 'SUB|', 'SUB:', 'SUB-', 'REM|', 'REM:', 'DEL|', 'DEL:', 'MINUS|', 'MINUS:',
    ];
    for (const prefix of subtractPrefixes) {
      if (upper.startsWith(prefix)) {
        return { operation: 'subtract', cleanCode: trimmed.slice(prefix.length).trim() };
      }
    }
    if (trimmed.startsWith('-') && trimmed.length > 1) {
      return { operation: 'subtract', cleanCode: trimmed.slice(1).trim() };
    }

    const addPrefixes = ['ADD|', 'ADD:', 'PLUS|', 'LOAD|', 'LOAD:'];
    for (const prefix of addPrefixes) {
      if (upper.startsWith(prefix)) {
        return { operation: 'add', cleanCode: trimmed.slice(prefix.length).trim() };
      }
    }
    if (trimmed.startsWith('+') && trimmed.length > 1) {
      return { operation: 'add', cleanCode: trimmed.slice(1).trim() };
    }

    return { operation: null, cleanCode: trimmed };
  };

  // Helper: slice the exact trailing serial from rawClean using remaining alphanumeric length R
  const extractTrailingSerial = (rawClean, alnumCount) => {
    if (!rawClean || alnumCount <= 0) return '';
    let seen = 0;
    let startIdx = rawClean.length;
    for (let i = rawClean.length - 1; i >= 0; i--) {
      if (/[a-zA-Z0-9]/.test(rawClean[i])) {
        seen++;
        startIdx = i;
        if (seen >= alnumCount) break;
      }
    }
    return rawClean
      .slice(startIdx)
      .replace(/^[#\-_/:.\s]+/, '')
      .replace(/^(?:sn|s\/n|box|no|ser|serial)[\s:#\-_.]*/i, '')
      .trim()
      .toUpperCase();
  };

  // Universal parser for BarTender & manufacturing QR codes
  // Supports formats:
  // - JSP|Model Name|000001 or JSP|Model Code|261209-ABCD-001 (BarTender pipe-delimited)
  // - JOSPO-ROLEX-35-CG-WG-000001 or JOSPO-ROLEX35CGWG-261209-ABCD-001
  // - ROLEX-35-CG-WG#000001, ROLEX-35:000001, ROLEX-35/000001
  // - Base model QRs without serial (backward compatibility fallback)
  const parseScannedQr = (rawQr, catalog = []) => {
    let clean = (rawQr || '').trim();
    if (!clean) return null;

    // Handle QR codes containing URLs (e.g. https://.../model-serial)
    if (/^https?:\/\//i.test(clean)) {
      try {
        const u = new URL(clean);
        clean = decodeURIComponent(u.pathname.replace(/^\/+/, '') + ' ' + u.search.replace(/^\?+/, ''));
      } catch (e) {
        clean = clean.replace(/^https?:\/\/[^/]+\/?/i, '');
      }
    }

    const effectiveCatalog = (catalog && catalog.length > 0)
      ? [...catalog]
      : [...JOSPO_20_ACTIVE_MODELS];

    const findMatchingModel = (modelCandidate, fallbackBrand = null) => {
      const candBrand = detectBrand(modelCandidate) || fallbackBrand;
      const candStrict = getStrictSignatures(modelCandidate);
      const candAll = getSignatures(modelCandidate);

      let bestModel = null;
      let bestScore = -1;

      for (const m of effectiveCatalog) {
        const mBrand = getModelBrand(m);
        // Strict brand isolation: never cross-match Jospo <-> Turbocare <-> Globeam <-> Neelkamal
        if (candBrand && mBrand !== candBrand) continue;

        const mStrict = [
          ...getStrictSignatures(m.code),
          ...getStrictSignatures(m.name),
          ...getStrictSignatures(m.qr_data),
        ];
        const mAll = [
          ...getSignatures(m.code),
          ...getSignatures(m.name),
          ...getSignatures(m.qr_data),
        ];

        let score = 0;
        if (candStrict.some((sig) => mStrict.includes(sig))) {
          score = 100;
        } else if (candAll.some((sig) => mAll.includes(sig))) {
          score = 50;
        } else {
          continue;
        }

        if (candBrand && mBrand === candBrand) score += 20;
        if (!candBrand && mBrand === 'jospo') score += 10;

        if (score > bestScore) {
          bestScore = score;
          bestModel = m;
        }
      }

      return bestModel;
    };

    // 1. Pipe delimited format: JSP|Jospo Icecool 55 CG WG|000001 or JSP|Model|Batch|001
    if (clean.includes('|')) {
      const parts = clean.split('|').map((s) => s.trim()).filter(Boolean);
      if (parts.length >= 2) {
        // Prefer standard [... , model, serial], then retry without fallbackBrand across all brands,
        // and also support 4+ part BarTender payloads like JSP|Model|Batch|001
        for (let modelIdx = parts.length - 2; modelIdx >= 0; modelIdx--) {
          const modelPart = parts[modelIdx];
          const serialPart = parts.slice(modelIdx + 1).join('-');
          if (!serialPart) continue;
          const brandHint = modelIdx > 0 ? detectBrand(parts[0]) : null;
          const matched =
            findMatchingModel(modelPart, brandHint) ||
            (brandHint ? findMatchingModel(modelPart, null) : null);

          if (matched) {
            const cleanSerial = serialPart
              .replace(/^[#\-_:\s]+/, '')
              .replace(/^(?:sn|box|no|ser|serial)[\s:#\-_]*/i, '')
              .toUpperCase();
            if (cleanSerial) {
              const qrCodeData = String(matched.qr_data || matched.code || '').trim();
              return {
                modelCode: matched.code,
                qrData: qrCodeData,
                matchedModel: matched,
                uniqueId: formatQrSerialUniqueKey(qrCodeData, matched.code, cleanSerial),
                serialNumber: cleanSerial,
                isUnique: true,
                rawQr: clean,
              };
            }
          }
        }
      }
    }

    // 2. Hash / Colon / Slash delimited format: ICECOOL-55-CG-WG#000001, ROLEX-35:000001, ROLEX-35/000001
    for (const sep of ['#', ':', '/']) {
      if (clean.includes(sep)) {
        const sepIdx = clean.lastIndexOf(sep);
        const modelPart = clean.slice(0, sepIdx).trim();
        const serialPart = clean.slice(sepIdx + 1).trim();
        if (modelPart && serialPart) {
          const matched = findMatchingModel(modelPart) || findMatchingModel(modelPart, null);
          if (matched) {
            const cleanSerial = serialPart
              .replace(/^[#\-_:\s]+/, '')
              .replace(/^(?:sn|box|no|ser|serial)[\s:#\-_]*/i, '')
              .toUpperCase();
            if (cleanSerial) {
              const qrCodeData = String(matched.qr_data || matched.code || '').trim();
              return {
                modelCode: matched.code,
                qrData: qrCodeData,
                matchedModel: matched,
                uniqueId: formatQrSerialUniqueKey(qrCodeData, matched.code, cleanSerial),
                serialNumber: cleanSerial,
                isUnique: true,
                rawQr: clean,
              };
            }
          }
        }
      }
    }

    const inputBrand = detectBrand(clean);

    // 3. Exact match check (ONLY true full model QRs without trailing serial number)
    const inputStrictSigs = getStrictSignatures(clean);
    for (const m of effectiveCatalog) {
      const mBrand = getModelBrand(m);
      if (inputBrand && mBrand !== inputBrand) continue;

      const mStrictSigs = [
        ...getStrictSignatures(m.code),
        ...getStrictSignatures(m.qr_data),
        ...getStrictSignatures(m.name),
      ];

      if (inputStrictSigs.some((sig) => mStrictSigs.includes(sig))) {
        return {
          modelCode: m.code,
          matchedModel: m,
          uniqueId: null,
          serialNumber: null,
          isUnique: false,
          rawQr: clean,
        };
      }
    }

    // 4. Prefix matching for serialized codes (with strict brand isolation):
    // e.g. GLOBEAMREGAL35NCGWG000001, JOSPO-ROLEX35CGWG-261209-ABCD-001, J-50-000001
    const normInput = cleanAlphanumeric(clean);
    const normInputNoBrand = stripBrandPrefix(normInput);

    const prefixCandidates = [];
    for (const m of effectiveCatalog) {
      const mBrand = getModelBrand(m);
      if (inputBrand && mBrand !== inputBrand) continue;

      const strictSet = new Set([
        ...getStrictSignatures(m.code),
        ...getStrictSignatures(m.qr_data),
        ...getStrictSignatures(m.name),
      ]);
      const allSigs = Array.from(
        new Set([
          ...strictSet,
          ...getSignatures(m.code),
          ...getSignatures(m.qr_data),
          ...getSignatures(m.name),
        ])
      );

      for (const pref of allSigs) {
        if (!pref || pref.length < 2) continue;
        const isStrict = strictSet.has(pref);
        const brandPriority = inputBrand ? (mBrand === inputBrand ? 1 : 0) : mBrand === 'jospo' ? 1 : 0;
        prefixCandidates.push({
          model: m,
          pref,
          isStrict,
          brandPriority,
        });
      }
    }

    prefixCandidates.sort((a, b) => {
      if (b.brandPriority !== a.brandPriority) return b.brandPriority - a.brandPriority;
      if (b.isStrict !== a.isStrict) return (b.isStrict ? 1 : 0) - (a.isStrict ? 1 : 0);
      return b.pref.length - a.pref.length;
    });

    for (const cand of prefixCandidates) {
      const { model: m, pref, isStrict } = cand;
      const targetStr = normInput.startsWith(pref)
        ? normInput
        : !isStrict && normInputNoBrand.startsWith(pref)
        ? normInputNoBrand
        : null;

      if (targetStr && targetStr.length > pref.length) {
        const rawRemainder = targetStr.slice(pref.length);
        const remainingNorm = rawRemainder.replace(/^(?:sn|box|no|ser|serial)/, '');
        if (remainingNorm.length >= 1 && /\d/.test(remainingNorm)) {
          // Preserve full multi-segment serial (e.g. 261209-ABCD-001) instead of truncating to last segment
          const extracted = extractTrailingSerial(clean, remainingNorm.length);
          const cleanSerial = (extracted || remainingNorm).replace(/^[#\-_\s:]+/, '').toUpperCase();
          if (cleanSerial) {
            const qrCodeData = String(m.qr_data || m.code || '').trim();
            return {
              modelCode: m.code,
              qrData: qrCodeData,
              matchedModel: m,
              uniqueId: formatQrSerialUniqueKey(qrCodeData, m.code, cleanSerial),
              serialNumber: cleanSerial,
              isUnique: true,
              rawQr: clean,
            };
          }
        }
      }
    }

    // Fallback unrecognized
    return {
      modelCode: clean,
      matchedModel: null,
      uniqueId: null,
      serialNumber: null,
      isUnique: false,
      rawQr: clean,
    };
  };

  // QR Scan Handler (supports Gun 1 Add/Load, Gun 2 Subtract/Remove, and Camera QR)
  const handleScan = async (qrData, options = {}) => {
    const { source = 'camera', fromQueue = false } = options;
    if (!fromQueue && scannerArmedRef.current === false) {
      return false;
    }
    const { operation: prefixOp, cleanCode } = extractScanOperation(qrData);
    if (!cleanCode) return true;

    const effectiveOp = prefixOp || scanOperationModeRef.current || 'add';

    // Debounce identical rapid live scans (skipped for sequential queued drain; unique serials still blocked below)
    if (!fromQueue) {
      const nowMs = Date.now();
      const rawBounceMs = source === 'gun' ? 600 : 1500;
      if (
        lastRawScanRef.current.code === cleanCode &&
        lastRawScanRef.current.op === effectiveOp &&
        nowMs - lastRawScanRef.current.time < rawBounceMs
      ) {
        return true;
      }
      lastRawScanRef.current = { code: cleanCode, op: effectiveOp, time: nowMs };
    }

    // Mutex: Return false when busy so queued drains retry instead of dropping scans
    if (isProcessingScanRef.current) {
      return false;
    }
    isProcessingScanRef.current = true;

    try {
      // 1. Parse the QR code using in-memory catalog
      let parsed = parseScannedQr(cleanCode, modelsCatalog);

      // 2. Dynamic DB Fallback: If not found in loaded catalog, search all active models in database!
      if (!parsed || !parsed.matchedModel) {
        try {
          const { data: dbAllModels } = await supabase
            .from('cooler_models')
            .select('*')
            .eq('is_active', true);
          if (dbAllModels && dbAllModels.length > 0) {
            parsed = parseScannedQr(cleanCode, dbAllModels);
            if (parsed && parsed.matchedModel) {
              setModelsCatalog((prev) => {
                if (prev.some((m) => m.id === parsed.matchedModel.id)) return prev;
                return [...prev, parsed.matchedModel];
              });
            }
          }
        } catch (dbErr) {
          console.warn('Dynamic DB lookup error:', dbErr);
        }
      }

      if (!parsed || !parsed.matchedModel) {
        playRejectTone();
        const unknownMsg = `Unrecognized QR: "${cleanCode}". No matching cooler model found.`;
        setLastScannedFeedback({
          text: unknownMsg,
          type: 'error',
        });
        showToast(`Unknown QR: ${cleanCode.slice(0, 32)}`, 'error');
        return { status: 'error', message: unknownMsg };
      }

      const { matchedModel, modelCode, uniqueId, serialNumber, isUnique } = parsed;

      // Resolve real database row (never submit synthetic 'local-model-*' fallback IDs)
      let model = modelsCatalog.find((m) => m.code === modelCode || m.id === matchedModel.id);
      if ((!model || String(model.id).startsWith('local-model-')) && matchedModel?.id && !String(matchedModel.id).startsWith('local-model-')) {
        model = matchedModel;
      }
      if (!model || String(model.id).startsWith('local-model-')) {
        try {
          const { data: dbModel } = await supabase
            .from('cooler_models')
            .select('*')
            .eq('code', modelCode)
            .maybeSingle();
          if (dbModel?.id) {
            model = dbModel;
          }
        } catch (err) {
          console.warn('Could not resolve model UUID:', err);
        }
      }
      if (!model || String(model.id).startsWith('local-model-')) {
        playRejectTone();
        const dbErrMsg = `Database me model "${modelCode}" verify nahi hua. Internet check karke reload karein.`;
        setLastScannedFeedback({
          text: dbErrMsg,
          type: 'error',
        });
        showToast(dbErrMsg, 'error');
        return { status: 'error', message: dbErrMsg };
      }

      // ==================== GUN 2: SUBTRACT / REMOVE BOX ====================
      if (effectiveOp === 'subtract') {
        const currentItems = itemsRef.current || [];
        const existingItem = currentItems.find(
          (item) => item.model_id === model.id || item.model_code === model.code
        );

        const modelQrData = String(model.qr_data || matchedModel.qr_data || model.code || '').trim();

        if (isUnique && uniqueId) {
          const boxKeys = buildUnitUniquenessKeys({
            modelCode: model.code,
            qrData: modelQrData,
            serialNumber,
            rawQr: cleanCode,
          });
          const isTrackedInRef =
            scannedUnitIdsRef.current.has(uniqueId) ||
            boxKeys.some((k) => scannedUnitIdsRef.current.has(k));
          const isInSerialList = existingItem?.scanned_serials?.includes(serialNumber);

          if (!isTrackedInRef && !isInSerialList) {
            playRejectTone();
            const notLoadedMsg = `⚠️ Box #${serialNumber} (${model.name}) is NOT loaded in this dispatch`;
            setLastScannedFeedback({
              text: notLoadedMsg,
              type: 'warning',
            });
            if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
            feedbackTimerRef.current = setTimeout(() => {
              setLastScannedFeedback((prev) => (prev?.type === 'warning' ? null : prev));
            }, 3500);
            return { status: 'warning', message: notLoadedMsg };
          }

          // Release serial + QR uniqueness keys synchronously so the same box can be re-loaded later if needed
          scannedUnitIdsRef.current.delete(uniqueId);
          for (const k of boxKeys) scannedUnitIdsRef.current.delete(k);
          setScannedUnitIds(new Set(scannedUnitIdsRef.current));

          const remainingCount = existingItem ? Math.max(0, existingItem.quantity - 1) : 0;

          playSubtractTone();

          setItems((prev) => {
            const target = prev.find(
              (item) => item.model_id === model.id || item.model_code === model.code
            );
            if (!target) return prev;

            let removedOne = false;
            const remainingSerials = (target.scanned_serials || []).filter((s) => {
              if (!removedOne && s === serialNumber) {
                removedOne = true;
                return false;
              }
              return true;
            });
            let removedQrOne = false;
            const remainingQrs = (target.scanned_qrs || []).filter((q) => {
              if (!removedQrOne && q.serial_number === serialNumber) {
                removedQrOne = true;
                return false;
              }
              return true;
            });

            const newQty = target.quantity - 1;
            const next =
              newQty <= 0
                ? prev.filter((item) => item.model_id !== target.model_id)
                : prev.map((item) =>
                    item.model_id === target.model_id
                      ? { ...item, quantity: newQty, scanned_serials: remainingSerials, scanned_qrs: remainingQrs }
                      : item
                  );
            itemsRef.current = next;
            return next;
          });

          setLastScannedModel((prev) => (prev?.uniqueId === uniqueId ? null : prev));
          setLastScannedFeedback({
            text: `➖ Removed: ${model.name} (#${serialNumber}) · ${remainingCount} left`,
            type: 'removed',
          });
          if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
          feedbackTimerRef.current = setTimeout(() => {
            setLastScannedFeedback((prev) => (prev?.type === 'removed' ? null : prev));
          }, 4000);
          return;
        }

        // Non-unique model QR subtract (decrement 1 unit of matched model with cooldown)
        const subCooldownMs = source === 'gun' ? 1200 : 2000;
        const lastScanTime = lastNonUniqueScanTimeRef.current.get(`sub:${modelCode}`) || 0;
        if (!fromQueue && Date.now() - lastScanTime < subCooldownMs) {
          return;
        }
        lastNonUniqueScanTimeRef.current.set(`sub:${modelCode}`, Date.now());

        if (!existingItem || existingItem.quantity <= 0) {
          playRejectTone();
          const noUnitsMsg = `⚠️ No units of ${model.name} are loaded in this dispatch to remove`;
          setLastScannedFeedback({
            text: noUnitsMsg,
            type: 'warning',
          });
          if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
          feedbackTimerRef.current = setTimeout(() => {
            setLastScannedFeedback((prev) => (prev?.type === 'warning' ? null : prev));
          }, 3500);
          return { status: 'warning', message: noUnitsMsg };
        }

        const remainingCount = Math.max(0, existingItem.quantity - 1);
        const existingSerials = existingItem.scanned_serials || [];
        const existingQrs = existingItem.scanned_qrs || [];
        if (existingSerials.length > 0 && existingSerials.length >= existingItem.quantity) {
          const poppedSerial = existingSerials[existingSerials.length - 1];
          const poppedQr = existingQrs[existingQrs.length - 1];
          for (const k of buildUnitUniquenessKeys({
            modelCode: existingItem.model_code,
            qrData: poppedQr?.qr_data || existingItem.qr_data || modelQrData,
            serialNumber: poppedSerial,
            rawQr: poppedQr?.raw_qr || '',
          })) {
            scannedUnitIdsRef.current.delete(k);
          }
          setScannedUnitIds(new Set(scannedUnitIdsRef.current));
        }

        playSubtractTone();

        setItems((prev) => {
          const target = prev.find(
            (item) => item.model_id === model.id || item.model_code === model.code
          );
          if (!target) return prev;
          const newQty = target.quantity - 1;
          const shouldPop = (target.scanned_serials || []).length >= target.quantity;
          const nextSerials = shouldPop
            ? (target.scanned_serials || []).slice(0, -1)
            : target.scanned_serials || [];
          const nextQrs = shouldPop && (target.scanned_qrs || []).length >= target.quantity
            ? (target.scanned_qrs || []).slice(0, -1)
            : target.scanned_qrs || [];
          const next =
            newQty <= 0
              ? prev.filter((item) => item.model_id !== target.model_id)
              : prev.map((item) =>
                  item.model_id === target.model_id
                    ? { ...item, quantity: newQty, scanned_serials: nextSerials, scanned_qrs: nextQrs }
                    : item
                );
          itemsRef.current = next;
          return next;
        });

        setLastScannedFeedback({
          text: `➖ Removed: ${model.name} · ${remainingCount} left`,
          type: 'removed',
        });
        if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
        feedbackTimerRef.current = setTimeout(() => {
          setLastScannedFeedback((prev) => (prev?.type === 'removed' ? null : prev));
        }, 4000);
        return;
      }

      // ==================== GUN 1: ADD / LOAD BOX ====================
      const modelQrData = String(model.qr_data || matchedModel.qr_data || model.code || '').trim();
      let effectiveSerial = serialNumber;
      let effectiveUniqueId = uniqueId || (serialNumber ? formatQrSerialUniqueKey(modelQrData, model.code, serialNumber) : null);
      let effectiveRawQr = cleanCode;
      let effectiveBoxKeys = [];
      let isAutoGeneratedSerial = false;

      // 1. DUPLICATE CHECK: Has this specific physical box already been scanned in this dispatch?
      if (isUnique && effectiveUniqueId && effectiveSerial) {
        effectiveBoxKeys = buildUnitUniquenessKeys({
          modelCode: model.code,
          qrData: modelQrData,
          serialNumber: effectiveSerial,
          rawQr: effectiveRawQr,
        });

        // SYNCHRONOUS REF CHECK + SELF-HEALING ITEMS VERIFICATION:
        // Only treat as "already in truck" if itemsRef.current actually holds this box (purges any stale phantom keys)
        const hasRefMatch =
          scannedUnitIdsRef.current.has(effectiveUniqueId) ||
          effectiveBoxKeys.some((k) => scannedUnitIdsRef.current.has(k));
        const actuallyLoadedInItems =
          hasRefMatch &&
          (itemsRef.current || []).some((it) => {
            const sameModel = it.model_id === model.id || it.model_code === model.code;
            if (sameModel && effectiveSerial && (it.scanned_serials || []).includes(effectiveSerial)) {
              return true;
            }
            return (it.scanned_qrs || []).some((q) => {
              const qKeys = buildUnitUniquenessKeys({
                modelCode: q.model_code || it.model_code,
                qrData: q.qr_data || it.qr_data || '',
                serialNumber: q.serial_number,
                rawQr: q.raw_qr || '',
              });
              return qKeys.includes(effectiveUniqueId) || effectiveBoxKeys.some((k) => qKeys.includes(k));
            });
          });

        if (hasRefMatch && !actuallyLoadedInItems) {
          scannedUnitIdsRef.current.delete(effectiveUniqueId);
          for (const k of effectiveBoxKeys) scannedUnitIdsRef.current.delete(k);
          setScannedUnitIds(new Set(scannedUnitIdsRef.current));
        }

        if (actuallyLoadedInItems) {
          playRejectTone();
          const dupMsg = `⚠️ Box #${effectiveSerial} (${matchedModel.name}) is ALREADY LOADED in this truck (Skipped)`;
          setLastScannedFeedback({
            text: dupMsg,
            type: 'duplicate',
          });
          showToast(dupMsg, 'warning');
          if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
          feedbackTimerRef.current = setTimeout(() => {
            setLastScannedFeedback((prev) => (prev?.type === 'duplicate' ? null : prev));
          }, 5000);
          return { status: 'duplicate', message: dupMsg };
        }

        // CROSS-TRUCK DUPLICATE CHECK: Block if this QR / model / serial is already active in another truck
        const externalMatch =
          externalSerialMapRef.current?.[effectiveUniqueId] ||
          effectiveBoxKeys.map((k) => externalSerialMapRef.current?.[k]).find(Boolean);
        if (externalMatch) {
          playRejectTone();
          const crossMsg = `🚫 Box #${effectiveSerial} (${matchedModel.name}) is ALREADY on Truck ${externalMatch.vehicle_number} (${externalMatch.challan_number || externalMatch.dispatch_date})!`;
          setLastScannedFeedback({
            text: crossMsg,
            type: 'error',
          });
          showToast(`Duplicate across trucks: #${effectiveSerial} on ${externalMatch.vehicle_number}`, 'error');
          if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
          feedbackTimerRef.current = setTimeout(() => {
            setLastScannedFeedback((prev) => (prev?.type === 'error' ? null : prev));
          }, 4500);
          return { status: 'error', message: crossMsg };
        }

        // IMMEDIATELY register all uniqueness keys synchronously BEFORE any async action or state dispatch!
        scannedUnitIdsRef.current.add(effectiveUniqueId);
        for (const k of effectiveBoxKeys) scannedUnitIdsRef.current.add(k);
        setScannedUnitIds(new Set(scannedUnitIdsRef.current));
      } else {
        // NON-UNIQUE / STATIC MODEL QR:
        // Enforce rate-limit for both camera dwell and barcode gun bounce on static model QRs (skip when draining queued scans)
        const nonUniqueCooldownMs = source === 'gun' ? 1200 : 2000;
        const lastScanTime = lastNonUniqueScanTimeRef.current.get(modelCode) || 0;
        if (!fromQueue && Date.now() - lastScanTime < nonUniqueCooldownMs) {
          return;
        }
        lastNonUniqueScanTimeRef.current.set(modelCode, Date.now());

        // Assign a guaranteed unique dispatch-scan serial so every scanned unit is tracked with QR + Model + Serial
        const nowDate = new Date();
        const yy = String(nowDate.getFullYear()).slice(-2);
        const mm = String(nowDate.getMonth() + 1).padStart(2, '0');
        const dd = String(nowDate.getDate()).padStart(2, '0');
        const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        let rand = '';
        for (let idx = 0; idx < 5; idx++) {
          rand += chars.charAt(Math.floor(Math.random() * chars.length));
        }
        effectiveSerial = `SCAN-${yy}${mm}${dd}-${rand}`;
        effectiveUniqueId = formatQrSerialUniqueKey(modelQrData, model.code, effectiveSerial);
        effectiveRawQr = modelQrData ? `${modelQrData}-${effectiveSerial}` : `${model.code}-${effectiveSerial}`;
        effectiveBoxKeys = buildUnitUniquenessKeys({
          modelCode: model.code,
          qrData: modelQrData,
          serialNumber: effectiveSerial,
          rawQr: effectiveRawQr,
        });
        isAutoGeneratedSerial = true;

        scannedUnitIdsRef.current.add(effectiveUniqueId);
        for (const k of effectiveBoxKeys) scannedUnitIdsRef.current.add(k);
        setScannedUnitIds(new Set(scannedUnitIdsRef.current));
      }

      const scannedQrRecord = {
        serial_number: effectiveSerial,
        model_code: model.code,
        qr_data: modelQrData,
        raw_qr: effectiveRawQr,
      };

      // Get current stock
      let currentStock = stockMap[model.id] ?? 0;

      // 3. Play crisp positive confirmation chime
      playScanTone();

      // 4. Increment or Add item synchronously via commitItems so itemsRef & React UI always match
      const nextItems = commitItems((prev) => {
        const existing = prev.find(
          (item) => item.model_id === model.id || item.model_code === model.code
        );

        if (existing) {
          const currentSerials = existing.scanned_serials || [];
          const updatedSerials = effectiveSerial ? [...currentSerials, effectiveSerial] : currentSerials;
          const currentQrs = existing.scanned_qrs || [];
          const updatedQrs = effectiveSerial ? [...currentQrs, scannedQrRecord] : currentQrs;
          return prev.map((item) =>
            item.model_id === existing.model_id
              ? {
                  ...item,
                  qr_data: item.qr_data || modelQrData,
                  quantity: item.quantity + 1,
                  scanned_serials: updatedSerials,
                  scanned_qrs: updatedQrs,
                }
              : item
          );
        }

        return [
          ...prev,
          {
            model_id: model.id || `temp-${model.code}`,
            model_name: model.name,
            model_code: model.code,
            qr_data: modelQrData,
            quantity: 1,
            available_stock: currentStock,
            scanned_serials: effectiveSerial ? [effectiveSerial] : [],
            scanned_qrs: effectiveSerial ? [scannedQrRecord] : [],
          },
        ];
      });

      const updatedEntry = nextItems.find(
        (item) => item.model_id === model.id || item.model_code === model.code
      );
      const predictedCount = updatedEntry ? updatedEntry.quantity : 1;

      setLastScannedFeedback({
        text: isAutoGeneratedSerial
          ? `✓ Added: ${model.name} [${modelQrData} + #${effectiveSerial} · Static QR] · ${predictedCount} loaded`
          : `✓ Added: ${model.name} [${modelQrData} + #${effectiveSerial}] · ${predictedCount} loaded`,
        type: predictedCount > currentStock ? 'warning' : 'success',
      });
      showToast(`✓ +1 ${model.name} (#${effectiveSerial}) · ${predictedCount} pcs`, 'success');

      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = setTimeout(() => {
        setLastScannedFeedback((prev) => (prev?.type === 'success' || prev?.type === 'warning' ? null : prev));
      }, 8000);

      setLastScannedModel({
        model_id: model.id,
        model_code: model.code,
        model_name: model.name,
        qr_data: modelQrData,
        raw_qr: effectiveRawQr,
        uniqueId: effectiveUniqueId || null,
        boxKeys: effectiveBoxKeys,
        serialNumber: effectiveSerial || null,
        timestamp: Date.now(),
      });
      return {
        status: 'added',
        message: `+1 ${model.name} (#${effectiveSerial}) · ${predictedCount} pcs`,
      };
    } finally {
      if (fromQueue) {
        isProcessingScanRef.current = false;
      } else {
        // Hardware guns can fire rapid consecutive triggers (40ms); keep 250ms debounce for camera dwell
        const releaseDelay = source === 'gun' ? 40 : 250;
        setTimeout(() => {
          isProcessingScanRef.current = false;
        }, releaseDelay);
      }
    }
  };
  handleScanRef.current = handleScan;

  // Remove an individual box serial number from an item
  const handleRemoveSerial = (modelId, serialToRemove) => {
    commitItems((prev) => {
      const target = prev.find((item) => item.model_id === modelId);
      if (!target) return prev;

      const remainingSerials = (target.scanned_serials || []).filter((s) => s !== serialToRemove);
      const removedQrObj = (target.scanned_qrs || []).find((q) => q.serial_number === serialToRemove);
      const remainingQrs = (target.scanned_qrs || []).filter((q) => q.serial_number !== serialToRemove);
      const newQty = target.quantity - 1;

      // Free from scannedUnitIdsRef synchronously using all uniqueness keys
      const boxKeys = buildUnitUniquenessKeys({
        modelCode: target.model_code,
        qrData: removedQrObj?.qr_data || target.qr_data || '',
        serialNumber: serialToRemove,
        rawQr: removedQrObj?.raw_qr || '',
      });
      scannedUnitIdsRef.current.delete(`${target.model_code}::${serialToRemove}`);
      for (const k of boxKeys) scannedUnitIdsRef.current.delete(k);
      setScannedUnitIds(new Set(scannedUnitIdsRef.current));

      if (newQty <= 0) {
        return prev.filter((item) => item.model_id !== modelId);
      }

      return prev.map((item) =>
        item.model_id === modelId
          ? { ...item, quantity: newQty, scanned_serials: remainingSerials, scanned_qrs: remainingQrs }
          : item
      );
    });

    playUndoTone();
    showToast(`Removed Box #${serialToRemove}`, 'info');
  };

  // Audio helper for Undo
  const playUndoTone = () => {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(550, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(320, ctx.currentTime + 0.12);
      gain.gain.setValueAtTime(0.2, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.12);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.12);
    } catch (e) {}
  };

  // Undo Last Scan handler
  const handleUndoLastScan = () => {
    if (!lastScannedModel) return;

    // Release unique ID & composite QR keys from duplicate tracking synchronously if undone
    if (lastScannedModel.uniqueId) {
      scannedUnitIdsRef.current.delete(lastScannedModel.uniqueId);
    }
    for (const k of lastScannedModel.boxKeys || []) {
      scannedUnitIdsRef.current.delete(k);
    }
    setScannedUnitIds(new Set(scannedUnitIdsRef.current));

    commitItems((prev) => {
      const existing = prev.find(
        (item) => item.model_id === lastScannedModel.model_id || item.model_code === lastScannedModel.model_code
      );
      if (!existing) return prev;

      playUndoTone();
      const newQty = existing.quantity - 1;

      if (newQty <= 0) {
        return prev.filter((item) => item.model_id !== existing.model_id);
      }

      // Pop last serial & QR record if present
      const remainingSerials = (existing.scanned_serials || []).slice(0, -1);
      const remainingQrs = (existing.scanned_qrs || []).slice(0, -1);

      return prev.map((item) =>
        item.model_id === existing.model_id
          ? { ...item, quantity: newQty, scanned_serials: remainingSerials, scanned_qrs: remainingQrs }
          : item
      );
    });

    setLastScannedFeedback({
      text: `Undid last scan: -1 ${lastScannedModel.model_code}${lastScannedModel.serialNumber ? ` (#${lastScannedModel.serialNumber})` : ''}`,
      type: 'warning',
    });

    showToast(`↩️ Removed 1 unit of ${lastScannedModel.model_code}`, 'info');
    setLastScannedModel(null);
  };

  // Barcode gun / manual input submit
  const handleBarcodeSubmit = (e) => {
    if (e) e.preventDefault();
    if (scannerArmed === false) {
      showToast('Scanner paused hai — scan karne ke liye "Resume Scanning" click karein.', 'warning');
      return;
    }
    const val = barcodeInput.trim();
    if (!val) return;
    setEntryMode('scan');
    if (handleScanRef.current) {
      handleScanRef.current(val, { source: 'gun' });
    } else {
      handleScan(val, { source: 'gun' });
    }
    setBarcodeInput('');
  };

  // Global keydown listener for hardware USB/Bluetooth barcode scanner guns (paused when scannerArmed === false)
  useEffect(() => {
    if (currentStep !== 2 || scannerArmed === false) return;

    const handleKeyDown = (e) => {
      // Don't intercept if user is typing into an active input or textarea
      const targetTag = e.target?.tagName?.toLowerCase();
      if (targetTag === 'input' || targetTag === 'textarea' || targetTag === 'select') {
        return;
      }

      const now = Date.now();
      if (e.key === 'Enter') {
        const scannedCode = barcodeBufferRef.current.trim();
        barcodeBufferRef.current = '';
        if (scannedCode.length >= 3) {
          e.preventDefault();
          setEntryMode('scan');
          if (handleScanRef.current) {
            handleScanRef.current(scannedCode, { source: 'gun' });
          }
        }
      } else if (e.key.length === 1) {
        if (e.key === ' ') {
          // Prevent Space key inside barcode data from clicking a focused button
          e.preventDefault();
        }
        if (now - lastKeyTimeRef.current > 300) {
          barcodeBufferRef.current = e.key;
        } else {
          barcodeBufferRef.current += e.key;
        }
        lastKeyTimeRef.current = now;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentStep, scannerArmed]);

  // Manual Add Item
  const handleManualAdd = (e) => {
    e.preventDefault();
    if (!manualModelId) {
      showToast('Please choose a cooler model to add.', 'warning');
      return;
    }
    const qty = parseInt(manualQuantity, 10);
    if (isNaN(qty) || qty <= 0) {
      showToast('Quantity must be greater than 0', 'warning');
      return;
    }

    const model = modelsCatalog.find((m) => m.id === manualModelId);
    if (!model) return;

    const availableStock = stockMap[model.id] ?? 0;

    commitItems((prev) => {
      const existing = prev.find((item) => item.model_id === model.id);
      if (existing) {
        return prev.map((item) =>
          item.model_id === model.id ? { ...item, quantity: item.quantity + qty } : item
        );
      }
      return [
        ...prev,
        {
          model_id: model.id,
          model_name: model.name,
          model_code: model.code,
          quantity: qty,
          available_stock: availableStock,
        },
      ];
    });

    setManualModelId('');
    setManualQuantity(1);
    showToast(`Added ${qty} × ${model.code}`, 'success');
  };

  // Adjust item quantity
  const handleUpdateQuantity = (modelId, delta) => {
    commitItems((prev) => {
      return prev
        .map((item) => {
          if (item.model_id === modelId) {
            const nextQty = item.quantity + delta;
            if (nextQty <= 0) {
              if (item.scanned_serials?.length || item.scanned_qrs?.length) {
                for (const s of item.scanned_serials || []) {
                  scannedUnitIdsRef.current.delete(`${item.model_code}::${s}`);
                }
                for (const q of item.scanned_qrs || []) {
                  for (const k of buildUnitUniquenessKeys({
                    modelCode: q.model_code || item.model_code,
                    qrData: q.qr_data || item.qr_data || '',
                    serialNumber: q.serial_number,
                    rawQr: q.raw_qr || '',
                  })) {
                    scannedUnitIdsRef.current.delete(k);
                  }
                }
                setScannedUnitIds(new Set(scannedUnitIdsRef.current));
              }
              return null;
            }

            let nextSerials = item.scanned_serials || [];
            let nextQrs = item.scanned_qrs || [];
            if (delta < 0 && nextSerials.length > 0) {
              const removedSerial = nextSerials[nextSerials.length - 1];
              const removedQr = nextQrs[nextQrs.length - 1];
              nextSerials = nextSerials.slice(0, -1);
              if (nextQrs.length > 0) nextQrs = nextQrs.slice(0, -1);
              scannedUnitIdsRef.current.delete(`${item.model_code}::${removedSerial}`);
              for (const k of buildUnitUniquenessKeys({
                modelCode: item.model_code,
                qrData: removedQr?.qr_data || item.qr_data || '',
                serialNumber: removedSerial,
                rawQr: removedQr?.raw_qr || '',
              })) {
                scannedUnitIdsRef.current.delete(k);
              }
              setScannedUnitIds(new Set(scannedUnitIdsRef.current));
            }

            return { ...item, quantity: nextQty, scanned_serials: nextSerials, scanned_qrs: nextQrs };
          }
          return item;
        })
        .filter(Boolean);
    });
  };

  // Set quantity directly (allow empty & intermediate typing; truncate excess serials on blur)
  const handleSetExactQuantity = (modelId, newQty) => {
    if (newQty === '' || newQty === undefined) {
      commitItems((prev) =>
        prev.map((it) => (it.model_id === modelId ? { ...it, quantity: '' } : it))
      );
      return;
    }
    const val = parseInt(newQty, 10);
    if (isNaN(val) || val < 0) return;
    commitItems((prev) =>
      prev.map((item) => (item.model_id === modelId ? { ...item, quantity: val } : item))
    );
  };

  const handleBlurQuantity = (modelId) => {
    commitItems((prev) =>
      prev.map((item) => {
        if (item.model_id !== modelId) return item;
        let val = parseInt(item.quantity, 10);
        if (isNaN(val) || val < 1) val = 1;
        let nextSerials = item.scanned_serials || [];
        let nextQrs = item.scanned_qrs || [];
        if (nextSerials.length > val) {
          const removedSerials = nextSerials.slice(val);
          const removedQrs = nextQrs.slice(val);
          for (let i = 0; i < removedSerials.length; i++) {
            const sn = removedSerials[i];
            const qrObj = removedQrs[i];
            scannedUnitIdsRef.current.delete(`${item.model_code}::${sn}`);
            for (const k of buildUnitUniquenessKeys({
              modelCode: qrObj?.model_code || item.model_code,
              qrData: qrObj?.qr_data || item.qr_data || '',
              serialNumber: sn,
              rawQr: qrObj?.raw_qr || '',
            })) {
              scannedUnitIdsRef.current.delete(k);
            }
          }
          setScannedUnitIds(new Set(scannedUnitIdsRef.current));
          nextSerials = nextSerials.slice(0, val);
          nextQrs = nextQrs.slice(0, val);
        }
        return { ...item, quantity: val, scanned_serials: nextSerials, scanned_qrs: nextQrs };
      })
    );
  };

  // Remove item
  const handleRemoveItem = (modelId) => {
    commitItems((prev) => {
      const target = prev.find((item) => item.model_id === modelId);
      if (target?.scanned_serials?.length || target?.scanned_qrs?.length) {
        for (const s of target.scanned_serials || []) {
          scannedUnitIdsRef.current.delete(`${target.model_code}::${s}`);
        }
        for (const q of target.scanned_qrs || []) {
          for (const k of buildUnitUniquenessKeys({
            modelCode: q.model_code || target.model_code,
            qrData: q.qr_data || target.qr_data || '',
            serialNumber: q.serial_number,
            rawQr: q.raw_qr || '',
          })) {
            scannedUnitIdsRef.current.delete(k);
          }
        }
        setScannedUnitIds(new Set(scannedUnitIdsRef.current));
      }
      return prev.filter((item) => item.model_id !== modelId);
    });
  };

  // Total Items Count
  const totalQuantity = useMemo(() => {
    return items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
  }, [items]);

  // Stock check: determine if any item exceeds available stock
  const stockDeficits = useMemo(() => {
    return items.filter((item) => (Number(item.quantity) || 0) > item.available_stock);
  }, [items]);

  // Validation
  const isSamePlant = dispatchType === 'local' && normalizePlant(destination) === normalizePlant(fromLocation);
  const isStep1Valid = Boolean(vehicleNumber.trim() && destination.trim() && dispatchDate && !isSamePlant);
  const isStep2Valid = items.length > 0 && totalQuantity > 0 && items.every((i) => (Number(i.quantity) || 0) > 0);

  // Format remarks to include verified unique box serial numbers + QR code data + model code
  const getCompiledRemarks = () => {
    const serialEntries = items
      .filter((i) => i.scanned_serials?.length > 0 || i.scanned_qrs?.length > 0)
      .map((i) => {
        const modelInfo = modelsCatalog.find((m) => m.id === i.model_id || m.code === i.model_code);
        const lineQrData = (i.qr_data || modelInfo?.qr_data || i.model_code || '').trim();
        const header = lineQrData && lineQrData !== i.model_code
          ? `${i.model_code} | ${lineQrData}`
          : i.model_code;

        const qrMapBySn = new Map((i.scanned_qrs || []).map((q) => [q.serial_number, q]));
        const formattedTokens = (i.scanned_serials || []).map((sn) => {
          const qrEntry = qrMapBySn.get(sn);
          const rawQr = qrEntry?.raw_qr ? qrEntry.raw_qr.replace(/[()]/g, '').trim() : '';
          return rawQr ? `#${sn} (${rawQr})` : `#${sn}`;
        });
        return `${header}: ${formattedTokens.join(', ')}`;
      });

    let finalRemarks = cleanPlantRemarks(remarks);
    if (serialEntries.length > 0) {
      const serialsTag = `Verified Box Serials:\n${serialEntries.join('\n')}`;
      finalRemarks = finalRemarks ? `${finalRemarks}\n\n${serialsTag}` : serialsTag;
    }
    const isCoLoad = dispatchType === 'party' && Boolean(isCoLoading);
    const formatted = formatDispatchRemarks(finalRemarks, dispatchType, {
      isCoLoading: isCoLoad,
      nextLoadingPlant: isCoLoad ? nextLoadingPlant : null,
      status: isCoLoad ? 'part_loaded' : null,
    });
    const destPlant = dispatchType === 'local' ? normalizePlant(destination) : null;
    return formatPlantRemarks(formatted, {
      plant: fromLocation,
      destinationPlant: destPlant,
      transferStatus: dispatchType === 'local' ? 'in_transit' : 'completed',
    });
  };

  // Save as Draft
  const handleSaveAsDraft = async () => {
    if (!employee?.id) {
      showToast('Employee profile missing. Please log in again.', 'error');
      return;
    }
    if (dispatchType === 'local' && normalizePlant(destination) === normalizePlant(fromLocation)) {
      showToast(`Invalid Destination: Transfer cannot be sent to the same plant (${normalizePlant(fromLocation)}). Please select a different receiving plant.`, 'error');
      return;
    }
    if (items.length === 0) {
      showToast('Cannot save empty dispatch. Please scan or add items.', 'warning');
      return;
    }

    try {
      setSubmitting(true);

      const originPlant = normalizePlant(fromLocation);
      const destPlant = dispatchType === 'local' ? normalizePlant(destination) : null;
      const transferStatus = dispatchType === 'local' ? 'in_transit' : 'completed';
      const isCoLoad = dispatchType === 'party' && Boolean(isCoLoading);
      const nextPlant = isCoLoad ? normalizePlant(nextLoadingPlant) : null;

      let targetDispatchId = editId;

      if (editId) {
        // Update existing dispatch via API (handles headers, items, and atomic stock adjustments for confirmed status)
        const res = await fetch(`/api/dispatch/${editId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            vehicle_number: vehicleNumber.trim().toUpperCase(),
            from_location: originPlant,
            destination: destination.trim(),
            destination_plant: destPlant,
            transfer_status: transferStatus,
            dispatch_date: dispatchDate,
            dispatch_type: dispatchType,
            is_coloading: isCoLoad,
            next_loading_plant: isCoLoad && (editCoLoadingStatus || 'part_loaded') === 'part_loaded' ? nextPlant : null,
            coloading_status: isCoLoad ? (editCoLoadingStatus || 'part_loaded') : 'not_applicable',
            second_plant: isCoLoad ? editSecondPlant : null,
            third_plant: isCoLoad ? editThirdPlant : null,
            party_id: dispatchType === 'party' ? partyId : null,
            party_gstin: dispatchType === 'party' ? partyGstin : '',
            party_phone: dispatchType === 'party' ? partyPhone : '',
            party_city: dispatchType === 'party' ? partyCity : '',
            party_address: dispatchType === 'party' ? partyAddress : '',
            driver_name: driverName,
            driver_phone: driverPhone,
            transporter_name: transporterName,
            lr_number: lrNumber,
            eway_bill_no: ewayBillNo,
            invoice_number: invoiceNumber,
            seal_number: sealNumber,
            remarks: getCompiledRemarks(),
            items: items.map((item) => ({
              model_id: item.model_id,
              model_code: item.model_code,
              qr_data: item.qr_data || '',
              quantity: parseInt(item.quantity, 10) || 1,
              loaded_plant: item.loaded_plant || originPlant,
              scanned_serials: item.scanned_serials || [],
              scanned_qrs: item.scanned_qrs || [],
            })),
          }),
        });

        const resData = await res.json();
        if (!res.ok) {
          throw new Error(resData.error || 'Failed to update dispatch');
        }
        targetDispatchId = editId;
      } else {
        // Insert new draft dispatch via authenticated server API
        const res = await fetch('/api/dispatch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            vehicle_number: vehicleNumber.trim().toUpperCase(),
            from_location: originPlant,
            destination: destination.trim(),
            destination_plant: destPlant,
            dispatch_date: dispatchDate,
            remarks: getCompiledRemarks(),
            dispatch_type: dispatchType,
            is_coloading: isCoLoad,
            next_loading_plant: nextPlant,
            party_id: dispatchType === 'party' ? partyId : null,
            party_gstin: dispatchType === 'party' ? partyGstin : '',
            party_phone: dispatchType === 'party' ? partyPhone : '',
            party_city: dispatchType === 'party' ? partyCity : '',
            party_address: dispatchType === 'party' ? partyAddress : '',
            driver_name: driverName,
            driver_phone: driverPhone,
            transporter_name: transporterName,
            lr_number: lrNumber,
            eway_bill_no: ewayBillNo,
            invoice_number: invoiceNumber,
            seal_number: sealNumber,
            items: items.map((item) => ({
              model_id: item.model_id,
              model_code: item.model_code,
              qr_data: item.qr_data || '',
              quantity: parseInt(item.quantity, 10) || 1,
              scanned_serials: item.scanned_serials || [],
              scanned_qrs: item.scanned_qrs || [],
            })),
            auto_confirm: false,
          }),
        });
        const resData = await res.json();
        if (!res.ok) {
          throw new Error(resData.error || 'Failed to save dispatch draft');
        }
        targetDispatchId = resData.data?.id;
      }

      // Clear local auto-save draft, disarm scanner, & invalidate SWR caches upon successful server save
      disarmScanner?.({ clearQueue: true });
      try {
        if (typeof window !== 'undefined') {
          localStorage.removeItem(DISPATCH_DRAFT_KEY);
          sessionStorage.removeItem('jospo_cached_dispatches');
          sessionStorage.removeItem('jospo_dashboard_cache');
          Object.keys(sessionStorage).forEach((k) => {
            if (k.startsWith('jospo_cached_stock_')) sessionStorage.removeItem(k);
          });
        }
      } catch (e) {}

      showToast(
        existingDispatchStatus === 'confirmed'
          ? 'Confirmed dispatch and inventory stock updated successfully!'
          : 'Dispatch draft saved successfully!',
        'success'
      );
      router.push('/dispatch');
    } catch (err) {
      console.error('Error saving dispatch:', err);
      showToast(err.message || 'Failed to save dispatch', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // Discard draft / reset active loading session
  const handleDiscardDraft = () => {
    const totalUnits = items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
    const msg = totalUnits > 0
      ? `Clear active dispatch for ${vehicleNumber || 'this vehicle'} (${totalUnits} units loaded)?\n\nAll scanned boxes will be cleared so you can start a fresh dispatch.`
      : 'Clear current dispatch draft?';

    if (window.confirm(msg)) {
      disarmScanner?.({ clearQueue: true });
      try {
        if (typeof window !== 'undefined') {
          localStorage.removeItem(DISPATCH_DRAFT_KEY);
        }
      } catch (e) {}

      setVehicleNumber('');
      setDestination('');
      setFromLocation(defaultPlant);
      setDispatchDate(todayStr);
      setRemarks('');
      setPartyId(null);
      setPartyGstin('');
      setPartyPhone('');
      setPartyCity('');
      setPartyAddress('');
      setDriverName('');
      setDriverPhone('');
      setTransporterName('');
      setLrNumber('');
      setEwayBillNo('');
      setInvoiceNumber('');
      setSealNumber('');
      commitItems([]);
      scannedUnitIdsRef.current.clear();
      setScannedUnitIds(new Set());
      setLastScannedFeedback(null);
      setLastScannedModel(null);
      setCurrentStep(1);
      setDraftRestored(false);
      setDraftInfo(null);
      showToast('Loading session cleared. Ready for new vehicle.', 'info');
    }
  };

  // Confirm Dispatch (Atomic Stock Deduction)
  const handleConfirmDispatch = async () => {
    if (existingDispatchStatus === 'confirmed') {
      return handleSaveAsDraft();
    }
    if (!employee?.id) {
      showToast('Employee profile missing. Please log in again.', 'error');
      return;
    }
    if (items.length === 0) {
      showToast('Cannot confirm empty dispatch. Add at least one item.', 'warning');
      return;
    }

    if (dispatchType === 'local' && normalizePlant(destination) === normalizePlant(fromLocation)) {
      showToast(`Invalid Destination: Transfer cannot be sent to the same plant (${normalizePlant(fromLocation)}). Please select a different receiving plant.`, 'error');
      return;
    }

    if (stockDeficits.length > 0) {
      showToast(
        `⚡ Advance Dispatch: Confirming with negative stock balance for ${stockDeficits.map((d) => d.model_code).join(', ')}.`,
        'info'
      );
    }

    try {
      setSubmitting(true);

      const originPlant = normalizePlant(fromLocation);
      const destPlant = dispatchType === 'local' ? normalizePlant(destination) : null;
      const transferStatus = dispatchType === 'local' ? 'in_transit' : 'completed';

      let targetDispatchId = editId;
      let assignedChallanNo = null;
      const isCoLoad = dispatchType === 'party' && Boolean(isCoLoading);
      const nextPlant = isCoLoad ? normalizePlant(nextLoadingPlant) : null;

      if (editId) {
        // Update draft via authenticated PUT API, then confirm
        const putRes = await fetch(`/api/dispatch/${editId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            vehicle_number: vehicleNumber.trim().toUpperCase(),
            from_location: originPlant,
            destination: destination.trim(),
            destination_plant: destPlant,
            transfer_status: transferStatus,
            dispatch_date: dispatchDate,
            dispatch_type: dispatchType,
            is_coloading: isCoLoad,
            next_loading_plant: isCoLoad && (editCoLoadingStatus || 'part_loaded') === 'part_loaded' ? nextPlant : null,
            coloading_status: isCoLoad ? (editCoLoadingStatus || 'part_loaded') : 'not_applicable',
            second_plant: isCoLoad ? editSecondPlant : null,
            third_plant: isCoLoad ? editThirdPlant : null,
            party_id: dispatchType === 'party' ? partyId : null,
            party_gstin: dispatchType === 'party' ? partyGstin : '',
            party_phone: dispatchType === 'party' ? partyPhone : '',
            party_city: dispatchType === 'party' ? partyCity : '',
            party_address: dispatchType === 'party' ? partyAddress : '',
            driver_name: driverName,
            driver_phone: driverPhone,
            transporter_name: transporterName,
            lr_number: lrNumber,
            eway_bill_no: ewayBillNo,
            invoice_number: invoiceNumber,
            seal_number: sealNumber,
            remarks: getCompiledRemarks(),
            items: items.map((item) => ({
              model_id: item.model_id,
              model_code: item.model_code,
              qr_data: item.qr_data || '',
              quantity: parseInt(item.quantity, 10) || 1,
              loaded_plant: item.loaded_plant || originPlant,
              scanned_serials: item.scanned_serials || [],
              scanned_qrs: item.scanned_qrs || [],
            })),
          }),
        });
        const putData = await putRes.json();
        if (!putRes.ok) {
          throw new Error(putData.error || 'Failed to update draft before confirmation');
        }
        assignedChallanNo = putData.data?.challan_number || null;

        const confirmRes = await fetch(`/api/dispatch/${targetDispatchId}/confirm`, {
          method: 'POST',
        });
        const confirmData = await confirmRes.json();
        if (!confirmRes.ok || confirmData.success === false) {
          throw new Error(confirmData.error || 'Stock deduction failed during confirmation');
        }
      } else {
        // Create & auto-confirm in ONE authenticated server API call
        const postRes = await fetch('/api/dispatch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            vehicle_number: vehicleNumber.trim().toUpperCase(),
            from_location: originPlant,
            destination: destination.trim(),
            destination_plant: destPlant,
            dispatch_date: dispatchDate,
            remarks: getCompiledRemarks(),
            dispatch_type: dispatchType,
            is_coloading: isCoLoad,
            next_loading_plant: nextPlant,
            party_id: dispatchType === 'party' ? partyId : null,
            party_gstin: dispatchType === 'party' ? partyGstin : '',
            party_phone: dispatchType === 'party' ? partyPhone : '',
            party_city: dispatchType === 'party' ? partyCity : '',
            party_address: dispatchType === 'party' ? partyAddress : '',
            driver_name: driverName,
            driver_phone: driverPhone,
            transporter_name: transporterName,
            lr_number: lrNumber,
            eway_bill_no: ewayBillNo,
            invoice_number: invoiceNumber,
            seal_number: sealNumber,
            items: items.map((item) => ({
              model_id: item.model_id,
              model_code: item.model_code,
              qr_data: item.qr_data || '',
              quantity: parseInt(item.quantity, 10) || 1,
              scanned_serials: item.scanned_serials || [],
              scanned_qrs: item.scanned_qrs || [],
            })),
            auto_confirm: true,
            plan_id: linkedPlanId || null,
          }),
        });
        const postData = await postRes.json();
        if (!postRes.ok || !postData.success) {
          throw new Error(postData.error || 'Failed to create and confirm dispatch');
        }
        targetDispatchId = postData.data?.id;
        assignedChallanNo = postData.data?.challan_number || null;
      }

      // Clear local auto-save draft, disarm scanner, & invalidate SWR caches upon successful confirmation
      disarmScanner?.({ clearQueue: true });
      try {
        if (typeof window !== 'undefined') {
          localStorage.removeItem(DISPATCH_DRAFT_KEY);
          sessionStorage.removeItem('jospo_cached_dispatches');
          sessionStorage.removeItem('jospo_dashboard_cache');
          Object.keys(sessionStorage).forEach((k) => {
            if (k.startsWith('jospo_cached_stock_')) sessionStorage.removeItem(k);
          });
        }
      } catch (e) {}

      // Sync linked plan status to completed
      if (linkedPlanId) {
        try {
          await fetch('/api/planning', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: linkedPlanId,
              status: 'completed',
              linked_dispatch_id: targetDispatchId,
            }),
          });
        } catch (planSyncErr) {
          console.warn('Could not sync plan status to completed:', planSyncErr);
        }
      }

      // Success screen
      setSubmissionSuccess({
        dispatchId: targetDispatchId,
        challanNumber: assignedChallanNo,
        vehicleNumber: vehicleNumber.trim().toUpperCase(),
        destination: destination.trim(),
        totalQty: totalQuantity,
        itemsCount: items.length,
        dispatchType,
        isCoLoading: isCoLoad,
        nextLoadingPlant: nextPlant,
      });

      showToast(
        isCoLoad
          ? `Part-load confirmed! Vehicle routed to ${nextPlant} Plant for remaining models.`
          : 'Dispatch confirmed and stock deducted successfully!',
        'success'
      );
    } catch (err) {
      console.error('Error confirming dispatch:', err);
      showToast(err.message || 'Failed to confirm dispatch', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // SUCCESS SCREEN
  if (submissionSuccess) {
    return (
      <>
        <div className={showChallanModal ? 'max-w-xl mx-auto py-12 px-4 text-center print:hidden' : 'max-w-xl mx-auto py-12 px-4 text-center'}>
          <div className="card p-8 shadow-2xl border-emerald-200">
            <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center text-3xl mx-auto mb-4 animate-bounce">
              ✓
            </div>
            <h2 className="text-2xl font-extrabold text-gray-900 mb-1">
              {submissionSuccess.isCoLoading ? 'Part-Load Dispatched & Routed!' : 'Dispatch Confirmed!'}
            </h2>
            <p className="text-sm text-gray-600 mb-6">
              {submissionSuccess.isCoLoading
                ? `Origin stock deducted. Vehicle is now routed to ${submissionSuccess.nextLoadingPlant} Plant to load remaining models.`
                : 'Stock ledger has been atomically updated and vehicle record is locked.'}
            </p>

            <div className="bg-gray-50 border border-gray-200 rounded-2xl p-4 text-left text-sm space-y-2.5 mb-6">
              {submissionSuccess.challanNumber && (
                <div className="flex justify-between">
                  <span className="text-gray-500">Challan No:</span>
                  <span className="font-mono font-bold text-primary-700">{submissionSuccess.challanNumber}</span>
                </div>
              )}
              <div className="flex justify-between items-center">
                <span className="text-gray-500">Dispatch Category:</span>
                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold ${
                  submissionSuccess.dispatchType === 'local' ? 'bg-amber-100 text-amber-800' : 'bg-blue-100 text-blue-800'
                }`}>
                  {submissionSuccess.dispatchType === 'local' ? '🏭 Local Dispatch (Other Plant)' : '🏢 Party Dispatch'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">Vehicle Number:</span>
                <span className="font-mono font-bold text-gray-900">{submissionSuccess.vehicleNumber}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">{submissionSuccess.dispatchType === 'local' ? 'Destination Plant:' : 'Destination:'}</span>
                <span className="font-semibold text-gray-900">{submissionSuccess.destination}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">Total Units Loaded:</span>
                <span className="font-bold text-emerald-700">{submissionSuccess.totalQty} coolers</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">Models Loaded:</span>
                <span className="font-semibold text-gray-800">{submissionSuccess.itemsCount} model types</span>
              </div>
              {submissionSuccess.isCoLoading && (
                <div className="pt-2 border-t border-gray-200">
                  <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-center space-x-2">
                    <span className="text-lg">🚚</span>
                    <div>
                      <span className="font-bold block">Next Stop: {submissionSuccess.nextLoadingPlant} Plant</span>
                      <span className="text-[11px] text-amber-800">
                        Gaadi abhi {submissionSuccess.nextLoadingPlant} plant par jayegi aur baaki cooler models wahan load honge.
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <p className="text-xs text-gray-500 mb-6">
              {showChallanModal ? (
                <span>Auto-redirect paused while Delivery Challan is open.</span>
              ) : (
                <>Redirecting to dispatch dashboard in <strong className="text-primary-600">{countdown}</strong> seconds...</>
              )}
            </p>

            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <button
                type="button"
                onClick={() => setShowChallanModal(true)}
                className="btn-success text-sm py-2 px-5 inline-flex items-center justify-center space-x-1.5 font-bold shadow-md"
              >
                <span>🖨️ Print Delivery Challan</span>
              </button>
              <Link href="/dispatch" className="btn-primary text-sm py-2 px-5 text-center">
                Go to Dispatch List
              </Link>
              <button
                type="button"
                onClick={() => {
                  setShowChallanModal(false);
                  setCountdown(3);
                  setSubmissionSuccess(null);
                  commitItems([]);
                  scannedUnitIdsRef.current.clear();
                  setScannedUnitIds(new Set());
                  barcodeBufferRef.current = '';
                  setLastScannedFeedback(null);
                  setLastScannedModel(null);
                  setIsCoLoading(false);
                  setNextLoadingPlant(getOtherPlants(fromLocation)[0]?.id || 'D4');
                  setLinkedPlanId(null);
                  setActivePlanData(null);
                  setVehicleNumber('');
                  setDestination('');
                  setPartyId(null);
                  setPartyGstin('');
                  setPartyPhone('');
                  setPartyCity('');
                  setPartyAddress('');
                  setDriverName('');
                  setDriverPhone('');
                  setTransporterName('');
                  setLrNumber('');
                  setEwayBillNo('');
                  setInvoiceNumber('');
                  setSealNumber('');
                  setRemarks('');
                  setDispatchType('party');
                  setCurrentStep(1);
                }}
                className="btn-secondary text-sm py-2 px-5"
              >
                Scan Another Vehicle
              </button>
            </div>
          </div>
        </div>

        {showChallanModal && (
          <DeliveryChallanModal
            dispatch={{
              id: submissionSuccess.dispatchId,
              challan_number: submissionSuccess.challanNumber,
              dispatch_type: submissionSuccess.dispatchType,
              is_coloading: submissionSuccess.isCoLoading,
              coloading_status: submissionSuccess.isCoLoading ? 'part_loaded' : 'not_applicable',
              next_loading_plant: submissionSuccess.nextLoadingPlant || null,
              vehicle_number: submissionSuccess.vehicleNumber,
              destination: submissionSuccess.destination,
              dispatch_date: dispatchDate,
              from_location: fromLocation,
              driver_name: driverName,
              driver_phone: driverPhone,
              transporter_name: transporterName,
              lr_number: lrNumber,
              eway_bill_no: ewayBillNo,
              invoice_number: invoiceNumber,
              seal_number: sealNumber,
              parties: {
                id: partyId,
                name: submissionSuccess.destination,
                gstin: partyGstin,
                phone: partyPhone,
                city: partyCity,
                address: partyAddress,
              },
              employees: employee,
              dispatch_items: items.map((it) => ({
                id: it.model_id,
                quantity: it.quantity,
                loaded_plant: it.loaded_plant || fromLocation,
                cooler_models: { code: it.model_code, name: it.model_name },
              })),
              dispatch_serials: items.flatMap((it) => {
                const qrMapBySn = new Map((it.scanned_qrs || []).map((q) => [q.serial_number, q]));
                return (it.scanned_serials || []).map((sn) => {
                  const qrEntry = qrMapBySn.get(sn);
                  const qrData = qrEntry?.qr_data || it.qr_data || '';
                  const rawQr = qrEntry?.raw_qr || '';
                  return {
                    model_code: it.model_code,
                    qr_data: qrData,
                    raw_qr: rawQr,
                    serial_number: sn,
                    unique_key: formatQrSerialUniqueKey(qrData, it.model_code, sn) || `${it.model_code}::${sn}`,
                    loaded_plant: it.loaded_plant || fromLocation,
                    is_active: true,
                  };
                });
              }),
              remarks,
            }}
            onClose={() => setShowChallanModal(false)}
          />
        )}
      </>
    );
  }

  if (loadingInitial) {
    return (
      <div className="py-20 text-center">
        <LoadingSpinner message="Loading draft dispatch details..." size="lg" />
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto space-y-6 pb-12">
      {/* Top Header */}
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center space-x-2 text-xs text-gray-500 mb-1">
            <Link href="/dispatch" className="hover:text-primary-600">
              ← Back to Dispatches
            </Link>
            <span>/</span>
            <span className="text-gray-700 font-medium">
              {editId ? (existingDispatchStatus === 'confirmed' ? 'Edit Confirmed Dispatch' : 'Edit Draft') : 'New Dispatch'}
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-gray-900 tracking-tight">
            {editId ? (existingDispatchStatus === 'confirmed' ? 'Edit Confirmed Dispatch' : 'Edit Draft Dispatch') : 'New Cooler Dispatch'}
          </h1>
        </div>
        <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-primary-100 text-primary-800">
          📱 Mobile Scanner
        </span>
      </div>

      {/* Confirmed Dispatch Admin Banner */}
      {existingDispatchStatus === 'confirmed' && (
        <div className="bg-indigo-50 border border-indigo-200 rounded-xl p-3.5 flex items-center space-x-3 text-xs text-indigo-950 shadow-xs">
          <span className="text-xl flex-shrink-0">✏️</span>
          <div>
            <p className="font-bold text-indigo-900">Admin Dispatch Modification Mode</p>
            <p className="text-indigo-700">
              You are editing an already confirmed dispatch. Any changes to line item quantities will automatically recalculate and adjust warehouse inventory.
            </p>
          </div>
        </div>
      )}

      {/* Active Session Restored Notification */}
      {draftRestored && draftInfo && (
        <div className="bg-sky-50 border border-sky-200 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-sky-950 shadow-xs animate-fadeIn">
          <div className="flex items-center space-x-2.5">
            <span className="text-xl flex-shrink-0">📦</span>
            <div>
              <p className="font-bold text-sky-900">
                Resumed Active Session: Vehicle{' '}
                <span className="font-mono bg-white px-1.5 py-0.5 rounded border border-sky-200 font-bold">
                  {draftInfo.vehicle}
                </span>{' '}
                ({draftInfo.totalQty} units loaded)
              </p>
              <p className="text-[11px] text-sky-700 mt-0.5">
                Your previously scanned boxes and vehicle details were automatically restored.
                {draftInfo.savedAt && ` (Saved at ${draftInfo.savedAt})`}
              </p>
            </div>
          </div>
          <div className="flex items-center space-x-2 flex-shrink-0 justify-end">
            <button
              type="button"
              onClick={() => setDraftRestored(false)}
              className="px-3 py-1.5 bg-sky-600 hover:bg-sky-700 text-white rounded-lg font-semibold text-xs transition-colors shadow-sm"
            >
              Continue Loading
            </button>
            <button
              type="button"
              onClick={handleDiscardDraft}
              className="px-3 py-1.5 bg-white hover:bg-rose-50 text-rose-600 border border-rose-200 rounded-lg font-semibold text-xs transition-colors"
            >
              Discard & Start New
            </button>
          </div>
        </div>
      )}

      {/* Progress Stepper Bar */}
      <div className="grid grid-cols-3 gap-2 p-1.5 bg-gray-100 rounded-xl text-center text-xs font-semibold">
        <button
          type="button"
          onClick={() => setCurrentStep(1)}
          className={`py-2 px-2 rounded-lg transition-all ${
            currentStep === 1
              ? 'bg-white text-primary-700 shadow-sm font-bold'
              : 'text-gray-600 hover:text-gray-900'
          }`}
        >
          1. Vehicle Info
        </button>
        <button
          type="button"
          onClick={() => isStep1Valid && setCurrentStep(2)}
          disabled={!isStep1Valid}
          className={`py-2 px-2 rounded-lg transition-all ${
            currentStep === 2
              ? 'bg-white text-primary-700 shadow-sm font-bold'
              : isStep1Valid
              ? 'text-gray-600 hover:text-gray-900'
              : 'text-gray-400 cursor-not-allowed opacity-60'
          }`}
        >
          2. Box Entry ({totalQuantity})
        </button>
        <button
          type="button"
          onClick={() => isStep1Valid && isStep2Valid && setCurrentStep(3)}
          disabled={!isStep1Valid || !isStep2Valid}
          className={`py-2 px-2 rounded-lg transition-all ${
            currentStep === 3
              ? 'bg-white text-primary-700 shadow-sm font-bold'
              : isStep1Valid && isStep2Valid
              ? 'text-gray-600 hover:text-gray-900'
              : 'text-gray-400 cursor-not-allowed opacity-60'
          }`}
        >
          3. Review & Confirm
        </button>
      </div>

      {/* STEP 1: VEHICLE DETAILS */}
      {currentStep === 1 && (
        <div className="card space-y-5 animate-fadeIn">
          {/* Today's Owner Dispatch Plans Banner */}
          {todayPlans.length > 0 && !editId && (
            <div className="bg-gradient-to-r from-indigo-50/80 to-blue-50/80 border-2 border-indigo-200 rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <span className="text-xl">📋</span>
                  <div>
                    <h3 className="font-extrabold text-xs sm:text-sm text-indigo-950">
                      Owner Planned Dispatches for Today ({todayPlans.length} Available)
                    </h3>
                    <p className="text-[11px] text-indigo-700">
                      Click any vehicle plan to auto-fill route details &amp; track model checklist:
                    </p>
                  </div>
                </div>
                <Link
                  href="/planning"
                  className="text-xs text-indigo-700 hover:text-indigo-900 font-bold underline whitespace-nowrap pl-2"
                >
                  Manage Plans →
                </Link>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {todayPlans.map((plan) => {
                  const isSelected = linkedPlanId === plan.id;
                  return (
                    <button
                      key={plan.id}
                      type="button"
                      onClick={() => handleSelectPlan(plan)}
                      className={`p-3 rounded-xl border text-left transition-all relative ${
                        isSelected
                          ? 'bg-white border-indigo-600 ring-2 ring-indigo-500 shadow-sm'
                          : 'bg-white border-indigo-100 hover:border-indigo-300 hover:shadow-xs'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-extrabold text-xs sm:text-sm text-gray-900 truncate pr-1">
                          🏢 {plan.destination}
                        </span>
                        {plan.priority === 'urgent' && (
                          <span className="text-[9px] font-extrabold bg-rose-600 text-white px-1.5 py-0.5 rounded flex-shrink-0">
                            URGENT
                          </span>
                        )}
                        {isSelected && (
                          <span className="text-[10px] font-extrabold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded flex-shrink-0">
                            ✓ ACTIVE
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-gray-600 font-mono mt-1 flex items-center space-x-1">
                        {plan.vehicle_number ? (
                          <span className="bg-gray-100 px-1.5 py-0.5 rounded border border-gray-200 font-bold">
                            🚚 {plan.vehicle_number}
                          </span>
                        ) : (
                          <span className="text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200 font-semibold text-[11px]">
                            ⏳ Vehicle Pending
                          </span>
                        )}
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-gray-500 mt-2 pt-2 border-t border-gray-100">
                        <span>🏭 {plan.plant === 'MULTI' ? 'Multi-Plant' : plan.plant}</span>
                        <span className="font-extrabold text-indigo-700">
                          {plan.total_planned_quantity} units
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {linkedPlanId && (
                <div className="flex items-center justify-between text-xs pt-1 border-t border-indigo-200/60">
                  <span className="text-emerald-800 font-semibold">
                    ✓ Route &amp; model checklist synced with plan <strong>{vehicleNumber}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setLinkedPlanId(null);
                      setActivePlanData(null);
                    }}
                    className="text-gray-500 hover:text-rose-600 text-[11px] underline"
                  >
                    Unlink Plan (Manual Entry)
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="border-b border-gray-100 pb-3 flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-gray-900">Step 1: Vehicle & Route Information</h2>
              <p className="text-xs text-gray-500">Enter vehicle registration and destination details</p>
            </div>
            <span className="text-2xl">🚛</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Dispatch Category (Local Plant vs Party) */}
            <div className="sm:col-span-2">
              <label className="label text-xs font-bold text-gray-700">
                Dispatch Category <span className="text-red-500">*</span>
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-1">
                <button
                  type="button"
                  onClick={() => {
                    setDispatchType('party');
                    if (['E41 G2', 'D4', 'C116', 'F37'].includes(destination)) {
                      setDestination('');
                    }
                  }}
                  className={`p-3.5 rounded-xl border text-left transition-all flex items-start space-x-3 ${
                    dispatchType === 'party'
                      ? 'bg-blue-50/80 border-blue-500 ring-2 ring-blue-500/20 shadow-xs'
                      : 'bg-white border-gray-200 hover:border-gray-300 hover:bg-gray-50'
                  }`}
                >
                  <div className={`w-9 h-9 rounded-lg flex items-center justify-center text-lg flex-shrink-0 ${
                    dispatchType === 'party' ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-600'
                  }`}>
                    🏢
                  </div>
                  <div>
                    <div className="flex items-center space-x-1.5">
                      <span className="font-bold text-sm text-gray-900">Party Dispatch</span>
                      {dispatchType === 'party' && (
                        <span className="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-blue-100 text-blue-800">
                          SELECTED
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-gray-500 mt-0.5 leading-snug">
                      Shipment to customer, dealer, or commercial buyer
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setDispatchType('local');
                    if (!destination || destination === 'Party' || !['E41 G2', 'D4', 'C116', 'F37'].includes(destination)) {
                      const defaultDest = (fromLocation === 'E41 G2' || fromLocation === 'C116') ? 'D4' : (getOtherPlants(fromLocation)[0]?.id || 'E41 G2');
                      setDestination(defaultDest);
                    }
                  }}
                  className={`p-3.5 rounded-xl border text-left transition-all flex items-start space-x-3 ${
                    dispatchType === 'local'
                      ? 'bg-purple-50/80 border-purple-500 ring-2 ring-purple-500/20 shadow-xs'
                      : 'bg-white border-gray-200 hover:border-gray-300 hover:bg-gray-50'
                  }`}
                >
                  <div className={`w-9 h-9 rounded-lg flex items-center justify-center text-lg flex-shrink-0 ${
                    dispatchType === 'local' ? 'bg-purple-600 text-white' : 'bg-gray-100 text-gray-600'
                  }`}>
                    🏭
                  </div>
                  <div>
                    <div className="flex items-center space-x-1.5">
                      <span className="font-bold text-sm text-gray-900">Local Dispatch</span>
                      {dispatchType === 'local' && (
                        <span className="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-purple-100 text-purple-800">
                          SELECTED
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-gray-500 mt-0.5 leading-snug">
                      Internal transfer to our other manufacturing plant / unit
                    </p>
                  </div>
                </button>
              </div>
            </div>

            {/* Vehicle Number */}
            <div className="sm:col-span-2">
              <label htmlFor="vehicleNumber" className="label">
                Vehicle Registration Number <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <input
                  id="vehicleNumber"
                  type="text"
                  required
                  placeholder="e.g. MP09 AB 1234, DL01 CA 5566"
                  value={vehicleNumber}
                  onChange={(e) => setVehicleNumber(e.target.value.toUpperCase())}
                  className="input-field font-mono font-bold uppercase tracking-wider text-base"
                />
              </div>
              <p className="text-[11px] text-gray-500 mt-1">
                Enter license plate number of the loading vehicle or truck.
              </p>
            </div>

            {/* From Location (Origin Plant) */}
            <div>
              <label htmlFor="fromLocation" className="label text-xs font-bold text-gray-700">
                Origin Plant (Dispatch Source) <span className="text-red-500">*</span>
              </label>
              {activePlant === ALL_PLANTS_ID && isOwner ? (
                <div>
                  <div className="flex rounded-lg shadow-xs overflow-hidden border border-gray-300">
                    {PLANTS.map((p) => {
                      const isSelected = normalizePlant(fromLocation) === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            if (normalizePlant(fromLocation) !== p.id && items.length > 0 && !editId) {
                              commitItems([]);
                              scannedUnitIdsRef.current.clear();
                              setScannedUnitIds(new Set());
                              setLastScannedFeedback(null);
                              setLastScannedModel(null);
                            }
                            if (p.id === 'F37') {
                              disarmScanner?.({ clearQueue: false });
                            }
                            setFromLocation(p.id);
                            loadModelsAndStock(p.id);
                            if (dispatchType === 'local' && normalizePlant(destination) === p.id) {
                              const other = getOtherPlants(p.id)[0]?.id || '';
                              setDestination(other);
                            }
                          }}
                          className={`flex-1 py-2 px-2 text-xs font-bold text-center transition-colors ${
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
                  <p className="text-[11px] text-gray-500 mt-1">
                    Consolidated View: Select physical plant where truck is loading.
                  </p>
                </div>
              ) : (
                <div className="flex items-center space-x-2 px-3 py-2.5 rounded-lg border border-gray-200 bg-gray-50 text-gray-800 text-xs font-bold">
                  <span>🏭</span>
                  <span>{normalizePlant(fromLocation)} Plant</span>
                  <span className="text-[10px] text-primary-600 font-semibold ml-auto bg-primary-50 px-2 py-0.5 rounded border border-primary-200">
                    Selected Plant
                  </span>
                </div>
              )}
            </div>

            {/* Destination */}
            <div>
              <label htmlFor="destination" className="label text-xs font-bold text-gray-700">
                {dispatchType === 'local' ? 'Destination Plant (Receiving Unit)' : 'Party / Customer Name & City'}{' '}
                <span className="text-red-500">*</span>
              </label>

              {dispatchType === 'local' ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-1">
                    {getOtherPlants(fromLocation).map((otherPlant) => {
                      const isSelected = normalizePlant(destination) === otherPlant.id;
                      return (
                        <button
                          key={otherPlant.id}
                          type="button"
                          onClick={() => setDestination(otherPlant.id)}
                          className={`p-3 rounded-xl border text-left transition-all flex items-center space-x-2.5 ${
                            isSelected
                              ? 'bg-purple-600 text-white border-purple-600 shadow-sm ring-2 ring-purple-300 font-bold'
                              : 'bg-white border-gray-200 hover:border-gray-300 text-gray-700 hover:bg-gray-50'
                          }`}
                        >
                          <span className="text-xl">🏭</span>
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-bold leading-tight">{otherPlant.name}</div>
                            <div className={`text-[10px] mt-0.5 ${isSelected ? 'text-purple-100' : 'text-gray-400'}`}>
                              Receiving Unit
                            </div>
                          </div>
                          {isSelected && <span className="text-white text-xs font-bold">✓</span>}
                        </button>
                      );
                    })}
                  </div>

                  {isSamePlant && (
                    <div className="bg-red-50 border border-red-200 rounded-lg p-2 text-xs text-red-700 flex items-center space-x-1.5 font-bold">
                      <span>⚠️</span>
                      <span>Origin and Destination cannot be the same plant. Please select an alternate plant above.</span>
                    </div>
                  )}

                  <p className="text-[11px] text-gray-500">
                    Stock will transfer out of <strong>{normalizePlant(fromLocation)}</strong> and await verification &amp; acceptance at <strong>{destination ? normalizePlant(destination) : 'selected plant'}</strong>.
                  </p>
                </div>
              ) : (
                <div className="relative">
                  <div className="flex items-center gap-1.5">
                    <div className="relative flex-1">
                      <input
                        id="destination"
                        type="text"
                        required
                        autoComplete="off"
                        placeholder="Type or select Party / Dealer (e.g. Shree Ram Electronics, Jaipur)"
                        value={destination}
                        onFocus={() => setShowPartyDropdown(true)}
                        onBlur={() => setTimeout(() => setShowPartyDropdown(false), 180)}
                        onChange={(e) => {
                          setDestination(e.target.value);
                          setPartyId(null);
                          setShowPartyDropdown(true);
                        }}
                        className="input-field pr-8"
                      />
                      {partyId && (
                        <span
                          className="absolute inset-y-0 right-2.5 flex items-center text-emerald-600 text-xs font-bold"
                          title="Linked to Party Master"
                        >
                          ✓
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowPartyExtraFields((v) => !v)}
                      className={`px-2.5 py-2 rounded-lg border text-[11px] font-semibold whitespace-nowrap transition-colors ${
                        showPartyExtraFields || partyGstin || partyPhone
                          ? 'bg-blue-50 border-blue-300 text-blue-700'
                          : 'bg-gray-50 border-gray-200 text-gray-600 hover:bg-gray-100'
                      }`}
                      title="Add/View Party GSTIN, Phone & Address"
                    >
                      {showPartyExtraFields ? 'Hide Party Info' : '+ GSTIN / Ph'}
                    </button>
                  </div>

                  {showPartyDropdown && partiesList.length > 0 && (
                    <div className="absolute z-30 mt-1 w-full max-h-52 overflow-y-auto bg-white border border-gray-200 rounded-xl shadow-lg divide-y divide-gray-100">
                      {partiesList
                        .filter((p) => {
                          const q = destination.trim().toLowerCase();
                          if (!q) return true;
                          return (
                            p.name?.toLowerCase().includes(q) ||
                            p.city?.toLowerCase().includes(q) ||
                            p.gstin?.toLowerCase().includes(q)
                          );
                        })
                        .slice(0, 12)
                        .map((p, idx) => (
                          <button
                            key={p.id || `hist-${idx}`}
                            type="button"
                            onMouseDown={(e) => {
                              e.preventDefault();
                              setDestination(p.name);
                              setPartyId(p.id || null);
                              setPartyGstin(p.gstin || '');
                              setPartyPhone(p.phone || '');
                              setPartyCity(p.city || '');
                              setPartyAddress(p.address || '');
                              if (p.gstin || p.phone || p.address) setShowPartyExtraFields(true);
                              setShowPartyDropdown(false);
                            }}
                            className="w-full text-left px-3 py-2 hover:bg-primary-50 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="font-bold text-gray-900 truncate">{p.name}</div>
                              {(p.city || p.gstin || p.phone) && (
                                <div className="text-[10px] text-gray-500 truncate">
                                  {[p.city, p.gstin ? `GST: ${p.gstin}` : '', p.phone].filter(Boolean).join(' · ')}
                                </div>
                              )}
                            </div>
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded font-semibold flex-shrink-0 ${
                                p.id ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-100 text-gray-500'
                              }`}
                            >
                              {p.id ? 'Master' : 'Recent'}
                            </span>
                          </button>
                        ))}
                    </div>
                  )}

                  {showPartyExtraFields && (
                    <div className="mt-2 p-2.5 bg-blue-50/50 border border-blue-200 rounded-xl grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                      <input
                        type="text"
                        placeholder="Party GSTIN (Optional)"
                        value={partyGstin}
                        onChange={(e) => setPartyGstin(e.target.value.toUpperCase())}
                        className="input-field text-xs font-mono uppercase py-1.5"
                      />
                      <input
                        type="text"
                        placeholder="Party Phone"
                        value={partyPhone}
                        onChange={(e) => setPartyPhone(e.target.value)}
                        className="input-field text-xs py-1.5"
                      />
                      <input
                        type="text"
                        placeholder="City / Address"
                        value={partyAddress || partyCity}
                        onChange={(e) => {
                          setPartyAddress(e.target.value);
                          setPartyCity(e.target.value);
                        }}
                        className="input-field text-xs py-1.5"
                      />
                    </div>
                  )}

                  <p className="text-[11px] text-gray-500 mt-1">
                    Select from Party Master or type a new dealer/warehouse (auto-saved for future dispatches).
                  </p>
                </div>
              )}
            </div>

            {/* Dispatch Date */}
            <div>
              <label htmlFor="dispatchDate" className="label">
                Dispatch Date <span className="text-red-500">*</span>
              </label>
              <input
                id="dispatchDate"
                type="date"
                required
                value={dispatchDate}
                onChange={(e) => setDispatchDate(e.target.value)}
                className="input-field"
              />
            </div>

            {/* Dispatch Staff */}
            <div>
              <label className="label">Dispatch Officer</label>
              <input
                type="text"
                disabled
                value={employee?.name ? `${employee.name} (${employee.role})` : 'Current Employee'}
                className="input-field bg-gray-50 text-gray-600"
              />
            </div>

            {/* Transport, Driver, LR / Bilty & E-Way Bill Compliance (Optional) */}
            <div className="sm:col-span-2">
              <button
                type="button"
                onClick={() => setShowLogisticsFields((v) => !v)}
                className="w-full flex items-center justify-between px-3 py-2 rounded-xl border border-gray-200 bg-gray-50 hover:bg-gray-100 text-xs font-bold text-gray-800 transition-colors"
              >
                <span className="flex items-center space-x-2">
                  <span>🚛</span>
                  <span>Driver, Transporter, LR / Bilty, E-Way Bill &amp; Seal (Optional)</span>
                </span>
                <span className="text-primary-700 font-semibold">
                  {showLogisticsFields ? '▲ Hide' : '+ Fill Logistics'}
                </span>
              </button>

              {showLogisticsFields && (
                <div className="mt-2 p-3 bg-gray-50/80 border border-gray-200 rounded-xl grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs animate-fadeIn">
                  <div>
                    <label className="block text-[11px] font-semibold text-gray-600 mb-1">Driver Name</label>
                    <input
                      type="text"
                      placeholder="e.g. Ramesh Kumar"
                      value={driverName}
                      onChange={(e) => setDriverName(e.target.value)}
                      className="input-field text-xs py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-gray-600 mb-1">Driver Mobile</label>
                    <input
                      type="tel"
                      placeholder="e.g. 9876543210"
                      value={driverPhone}
                      onChange={(e) => setDriverPhone(e.target.value)}
                      className="input-field text-xs py-1.5 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-gray-600 mb-1">Transporter Name</label>
                    <input
                      type="text"
                      placeholder="e.g. VRL / SafeExpress"
                      value={transporterName}
                      onChange={(e) => setTransporterName(e.target.value)}
                      className="input-field text-xs py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-gray-600 mb-1">LR / Bilty No.</label>
                    <input
                      type="text"
                      placeholder="e.g. LR-88421"
                      value={lrNumber}
                      onChange={(e) => setLrNumber(e.target.value.toUpperCase())}
                      className="input-field text-xs py-1.5 font-mono uppercase"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-gray-600 mb-1">E-Way Bill No.</label>
                    <input
                      type="text"
                      placeholder="12-digit E-Way Bill"
                      value={ewayBillNo}
                      onChange={(e) => setEwayBillNo(e.target.value)}
                      className="input-field text-xs py-1.5 font-mono"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-semibold text-gray-600 mb-1">Invoice No.</label>
                      <input
                        type="text"
                        placeholder="INV-..."
                        value={invoiceNumber}
                        onChange={(e) => setInvoiceNumber(e.target.value)}
                        className="input-field text-xs py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-gray-600 mb-1">Seal No.</label>
                      <input
                        type="text"
                        placeholder="Seal #"
                        value={sealNumber}
                        onChange={(e) => setSealNumber(e.target.value)}
                        className="input-field text-xs py-1.5 font-mono"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Remarks */}
            <div className="sm:col-span-2">
              <label htmlFor="remarks" className="label">
                Remarks / Additional Notes (Optional)
              </label>
              <textarea
                id="remarks"
                rows={2}
                placeholder={
                  dispatchType === 'local'
                    ? 'e.g. Inter-plant transfer memo #, receiving plant supervisor name, seal #4829'
                    : 'e.g. Driver Ramesh (Ph: 9876543210), party contact, e-way bill #, seal #4829'
                }
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                className="input-field text-sm"
              />
            </div>
          </div>

          <div className="pt-4 border-t border-gray-100 flex justify-end">
            <button
              type="button"
              disabled={!isStep1Valid}
              onClick={() => setCurrentStep(2)}
              className="btn-primary text-sm py-2.5 px-6 inline-flex items-center space-x-2"
            >
              <span>Proceed to Load Items</span>
              <span>→</span>
            </button>
          </div>
        </div>
      )}

      {/* STEP 2: QR SCANNING & ITEM ENTRY */}
      {currentStep === 2 && (
        <div className="space-y-6 animate-fadeIn">
          {/* Vehicle mini-summary banner */}
          <div className="bg-primary-50 border border-primary-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center space-x-2">
              {dispatchType === 'local' ? (
                <span className="px-2 py-0.5 rounded text-[10px] font-extrabold bg-purple-100 text-purple-800 border border-purple-200">
                  🏭 Local Plant
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded text-[10px] font-extrabold bg-blue-100 text-blue-800 border border-blue-200">
                  🏢 Party
                </span>
              )}
              <span className="font-mono font-bold text-gray-900 bg-white px-2 py-0.5 rounded border border-primary-200">
                {vehicleNumber}
              </span>
              <span className="text-gray-500">→</span>
              <span className="font-bold text-gray-800">{destination}</span>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-300">
                📦 Loaded: {totalQuantity} pcs ({items.length} model{items.length === 1 ? '' : 's'})
              </span>
              <button
                type="button"
                onClick={() => setCurrentStep(1)}
                className="text-primary-700 hover:text-primary-900 font-semibold underline"
              >
                Edit Route
              </button>
              <button
                type="button"
                onClick={handleDiscardDraft}
                className="text-rose-600 hover:text-rose-800 font-semibold underline"
                title="Discard this loading session and start fresh"
              >
                Clear / Reset
              </button>
            </div>
          </div>

          {/* Live Scan Result & Loaded Summary Strip (Always visible at top of Step 2 without scrolling) */}
          {lastScannedFeedback && (
            <div
              className={`p-3 rounded-xl border text-xs font-semibold flex items-center justify-between transition-all duration-300 shadow-xs animate-fadeIn ${
                lastScannedFeedback.type === 'error'
                  ? 'bg-rose-50 border-rose-200 text-rose-800'
                  : lastScannedFeedback.type === 'removed'
                  ? 'bg-orange-50 border-orange-300 text-orange-900 ring-2 ring-orange-300/40'
                  : lastScannedFeedback.type === 'duplicate' || lastScannedFeedback.type === 'warning'
                  ? 'bg-amber-50 border-amber-300 text-amber-900 ring-2 ring-amber-300/40'
                  : 'bg-emerald-50 border-emerald-300 text-emerald-900 ring-2 ring-emerald-300/40'
              }`}
            >
              <div className="flex items-center space-x-2.5">
                <span className="text-base flex-shrink-0">
                  {lastScannedFeedback.type === 'error'
                    ? '❌'
                    : lastScannedFeedback.type === 'removed'
                    ? '➖'
                    : lastScannedFeedback.type === 'duplicate' || lastScannedFeedback.type === 'warning'
                    ? '⚠️'
                    : '✅'}
                </span>
                <span>{lastScannedFeedback.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setLastScannedFeedback(null)}
                className="text-gray-400 hover:text-gray-600 ml-2 text-sm leading-none"
              >
                ✕
              </button>
            </div>
          )}

          {items.length > 0 && (
            <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl px-3 py-2 flex flex-wrap items-center gap-1.5 text-xs">
              <span className="font-bold text-emerald-900 mr-1">📦 In Truck ({totalQuantity} pcs):</span>
              {items.map((it) => (
                <span
                  key={`live-${it.model_id}`}
                  className="inline-flex items-center gap-1 bg-white border border-emerald-300 text-emerald-900 px-2 py-0.5 rounded-md font-semibold shadow-2xs"
                >
                  <span>{it.model_name}</span>
                  <span className="font-mono text-emerald-700 font-extrabold">×{it.quantity}</span>
                </span>
              ))}
            </div>
          )}

          {/* OWNER DISPATCH PLAN CHECKLIST (Plan vs Actual Progress) */}
          {activePlanData && Array.isArray(activePlanData.dispatch_plan_items) && activePlanData.dispatch_plan_items.length > 0 && (
            <div className="bg-white border-2 border-indigo-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-3.5">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-gray-100 pb-2.5">
                <div className="flex items-center space-x-2">
                  <span className="text-xl">🎯</span>
                  <div>
                    <h3 className="font-extrabold text-sm sm:text-base text-gray-900">
                      Owner Planned Checklist: {activePlanData.vehicle_number}
                    </h3>
                    <p className="text-[11px] text-gray-500">
                      Target cooler model quantities scheduled for this vehicle
                    </p>
                  </div>
                </div>
                <div className="flex items-center space-x-2 self-start sm:self-auto">
                  <span className="text-xs font-bold text-gray-600">Total Loaded:</span>
                  <span className="text-sm font-extrabold text-indigo-700 bg-indigo-50 px-2.5 py-0.5 rounded-lg border border-indigo-200">
                    {totalQuantity} / {activePlanData.total_planned_quantity || activePlanData.dispatch_plan_items.reduce((acc, it) => acc + Number(it.planned_quantity || 0), 0)} pcs
                  </span>
                </div>
              </div>

              {/* Model Progress Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {activePlanData.dispatch_plan_items.map((planItem) => {
                  const targetQty = Number(planItem.planned_quantity || 0);
                  const currentItem = items.find((i) => i.model_id === planItem.model_id);
                  const loadedQty = currentItem ? Number(currentItem.quantity || 0) : 0;
                  const isDone = loadedQty >= targetQty;
                  const isOver = loadedQty > targetQty;
                  const percent = targetQty > 0 ? Math.min(100, Math.round((loadedQty / targetQty) * 100)) : 0;

                  return (
                    <div
                      key={planItem.id}
                      className={`p-3 rounded-xl border transition-all ${
                        isOver
                          ? 'bg-amber-50/70 border-amber-300 ring-1 ring-amber-300'
                          : isDone
                          ? 'bg-emerald-50/70 border-emerald-300 ring-1 ring-emerald-300'
                          : loadedQty > 0
                          ? 'bg-blue-50/50 border-blue-200'
                          : 'bg-gray-50/80 border-gray-200'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-bold text-xs text-gray-900 bg-white px-1.5 py-0.5 rounded border border-gray-200">
                          {planItem.cooler_models?.code || 'MODEL'}
                        </span>
                        <span
                          className={`text-xs font-extrabold ${
                            isDone ? 'text-emerald-700' : 'text-gray-800'
                          }`}
                        >
                          {loadedQty} / {targetQty} pcs
                        </span>
                      </div>
                      <div className="text-xs text-gray-700 font-semibold truncate mt-1 flex items-center justify-between">
                        <span className="truncate">{planItem.cooler_models?.name || 'Cooler Model'}</span>
                        <span className="text-[10px] font-bold text-gray-600 bg-gray-100 px-1.5 py-0.5 rounded flex-shrink-0 ml-1">
                          🏭 {planItem.plant || planItem.cooler_models?.manufacturing_plant || 'E41 G2'}
                        </span>
                      </div>
                      {/* Progress Bar */}
                      <div className="w-full bg-gray-200 rounded-full h-2 overflow-hidden mt-2">
                        <div
                          className={`h-2 rounded-full transition-all duration-300 ${
                            isDone ? 'bg-emerald-500' : 'bg-indigo-600'
                          }`}
                          style={{ width: `${percent}%` }}
                        />
                      </div>
                      <div className="mt-1.5 flex items-center justify-between text-[11px]">
                        {isOver ? (
                          <span className="text-amber-700 font-bold">⚠️ +{loadedQty - targetQty} extra!</span>
                        ) : isDone ? (
                          <span className="text-emerald-700 font-bold">✅ Target Met!</span>
                        ) : loadedQty > 0 ? (
                          <span className="text-blue-700 font-semibold">Need {targetQty - loadedQty} more</span>
                        ) : (
                          <span className="text-gray-500 font-medium">Pending load</span>
                        )}
                        <span className="text-gray-400 font-bold">{percent}%</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* OPTION SELECTOR: Scan Box vs Manual Entry (Hidden for F37 - no QR system) */}
          {entryMode === null && normalizePlant(fromLocation) !== 'F37' && (
            <div className="card p-5 sm:p-6 bg-white border border-gray-200 shadow-sm space-y-4">
              <div className="text-center sm:text-left">
                <h3 className="text-base font-bold text-gray-900">
                  Choose How to Load Coolers
                </h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  Select an option below to start adding cooler boxes into this dispatch:
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                {/* Option 1: Scan Box */}
                <button
                  type="button"
                  onClick={enterScanMode}
                  className="p-5 rounded-2xl border-2 border-primary-200 bg-gradient-to-br from-white to-primary-50/40 hover:border-primary-500 hover:from-primary-50/60 hover:to-primary-100/40 text-left transition-all shadow-xs hover:shadow-md group flex items-start space-x-4 cursor-pointer"
                >
                  <div className="w-12 h-12 rounded-xl bg-primary-100 text-primary-700 flex items-center justify-center text-2xl flex-shrink-0 group-hover:scale-110 group-hover:bg-primary-600 group-hover:text-white transition-all shadow-xs">
                    📷
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-1">
                      <h4 className="font-extrabold text-base text-gray-900 group-hover:text-primary-700">
                        Scan Box
                      </h4>
                      <span className="text-[10px] font-extrabold text-primary-700 bg-primary-100 px-2 py-0.5 rounded-full border border-primary-200">
                        QR / Barcode
                      </span>
                    </div>
                    <p className="text-xs text-gray-600 mt-1 leading-relaxed">
                      Camera QR scanner open karein ya USB / Bluetooth barcode gun se carton scan karein.
                    </p>
                    <div className="mt-3 inline-flex items-center space-x-1.5 text-xs font-bold text-primary-700 group-hover:translate-x-1 transition-transform">
                      <span>Open Scan System</span>
                      <span>→</span>
                    </div>
                  </div>
                </button>

                {/* Option 2: Manual Entry */}
                <button
                  type="button"
                  onClick={() => exitScanMode('manual')}
                  className="p-5 rounded-2xl border-2 border-indigo-200 bg-gradient-to-br from-white to-indigo-50/40 hover:border-indigo-500 hover:from-indigo-50/60 hover:to-indigo-100/40 text-left transition-all shadow-xs hover:shadow-md group flex items-start space-x-4 cursor-pointer"
                >
                  <div className="w-12 h-12 rounded-xl bg-indigo-100 text-indigo-700 flex items-center justify-center text-2xl flex-shrink-0 group-hover:scale-110 group-hover:bg-indigo-600 group-hover:text-white transition-all shadow-xs">
                    ✍️
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-1">
                      <h4 className="font-extrabold text-base text-gray-900 group-hover:text-indigo-700">
                        Manual Entry
                      </h4>
                      <span className="text-[10px] font-extrabold text-indigo-700 bg-indigo-100 px-2 py-0.5 rounded-full border border-indigo-200">
                        Without QR
                      </span>
                    </div>
                    <p className="text-xs text-gray-600 mt-1 leading-relaxed">
                      Cooler model dropdown list se select karein aur quantity direct type karke add karein.
                    </p>
                    <div className="mt-3 inline-flex items-center space-x-1.5 text-xs font-bold text-indigo-700 group-hover:translate-x-1 transition-transform">
                      <span>Open Manual Entry</span>
                      <span>→</span>
                    </div>
                  </div>
                </button>
              </div>
            </div>
          )}

          {/* ACTIVE MODE SWITCHER (Shown when a mode is active and not F37) */}
          {entryMode !== null && normalizePlant(fromLocation) !== 'F37' && (
            <div className="flex flex-wrap items-center justify-between gap-2.5 p-2.5 bg-white rounded-xl border border-gray-200 shadow-xs">
              <div className="flex items-center space-x-2">
                <span className="text-xs font-bold text-gray-500 pl-1">Active Mode:</span>
                <div className="inline-flex p-1 bg-gray-100 rounded-lg">
                  <button
                    type="button"
                    onClick={enterScanMode}
                    className={`px-3 py-1.5 rounded-md text-xs font-bold transition-all flex items-center space-x-1.5 ${
                      entryMode === 'scan'
                        ? 'bg-primary-600 text-white shadow-xs'
                        : 'text-gray-600 hover:text-gray-900 hover:bg-gray-200/50'
                    }`}
                  >
                    <span>📷</span>
                    <span>Scan Box</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => exitScanMode('manual')}
                    className={`px-3 py-1.5 rounded-md text-xs font-bold transition-all flex items-center space-x-1.5 ${
                      entryMode === 'manual'
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : 'text-gray-600 hover:text-gray-900 hover:bg-gray-200/50'
                    }`}
                  >
                    <span>✍️</span>
                    <span>Manual Entry</span>
                  </button>
                </div>
              </div>

              <button
                type="button"
                onClick={() => exitScanMode(null)}
                className="text-xs text-gray-500 hover:text-gray-800 px-2.5 py-1 rounded-md hover:bg-gray-100 font-medium transition-colors"
                title="Close active mode and pause background scanning"
              >
                ✕ Change Mode
              </button>
            </div>
          )}

          {/* Background Queued Scans Review Banner (Prevents accidental/stale scans from sneaking in unseen) */}
          {queuedCount > 0 && normalizePlant(fromLocation) !== 'F37' && (
            <div className="bg-indigo-50 border-2 border-indigo-300 rounded-xl p-3.5 shadow-xs space-y-2 animate-fadeIn">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center space-x-2">
                  <span className="text-lg">📡</span>
                  <div>
                    <p className="text-xs font-extrabold text-indigo-950">
                      {queuedCount} Background Scan{queuedCount === 1 ? '' : 's'} Caught While Dispatch Was Inactive
                    </p>
                    <p className="text-[11px] text-indigo-700">
                      Review karke is truck me load karein ya stray/test scans ho to discard karein:
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      enterScanMode();
                      applyQueuedScans?.();
                    }}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs"
                  >
                    ✓ Load {queuedCount} into Truck
                  </button>
                  <button
                    type="button"
                    onClick={() => clearQueuedScans?.()}
                    className="px-3 py-1.5 rounded-lg bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 text-xs font-bold"
                  >
                    ✕ Discard
                  </button>
                </div>
              </div>
              {Array.isArray(queuedScans) && queuedScans.length > 0 && (
                <div className="flex flex-wrap gap-1.5 max-h-20 overflow-y-auto pt-1">
                  {queuedScans.slice(0, 12).map((q) => (
                    <span
                      key={q.id}
                      className="px-2 py-0.5 rounded bg-white border border-indigo-200 font-mono text-[10px] font-semibold text-indigo-900"
                    >
                      {q.code}
                    </span>
                  ))}
                  {queuedScans.length > 12 && (
                    <span className="text-[10px] text-indigo-700 font-semibold self-center">
                      +{queuedScans.length - 12} more
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {/* MODE 1: QR Scanner Component & Hardware Barcode Gun Input (Only when Scan Box is selected and not F37) */}
          {entryMode === 'scan' && normalizePlant(fromLocation) !== 'F37' && (
            <div className="space-y-3 animate-fadeIn">
              {/* Dual-Scanner Gun Mode Selector (Gun 1 Add vs Gun 2 Subtract) */}
              <div className="bg-white border border-gray-200 rounded-xl p-3 shadow-xs space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-bold text-gray-800">🔫 Dual Scanner Mode</span>
                    {!scannerArmed ? (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300">
                        ⏸️ Paused (Stray Scans Ignored)
                      </span>
                    ) : serialConnected ? (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300">
                        🟢 Armed · Background COM Active{serialRxCount > 0 ? ` (${serialRxCount} rx)` : ''}
                      </span>
                    ) : tabHasFocus ? (
                      <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
                        🟢 Armed · Active Tab Listening
                      </span>
                    ) : (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                        ⚠️ Tab inactive
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        if (scannerArmed) {
                          scannerArmedRef.current = false;
                          disarmScanner?.({ clearQueue: false });
                        } else {
                          scannerArmedRef.current = true;
                          armScanner?.();
                        }
                      }}
                      className={`text-xs font-bold px-2.5 py-1 rounded-lg border transition-colors ${
                        scannerArmed
                          ? 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100'
                          : 'bg-emerald-600 border-emerald-700 text-white hover:bg-emerald-700'
                      }`}
                      title={
                        scannerArmed
                          ? 'Pause scanning when idle so accidental/random gun scans on the table are ignored'
                          : 'Resume/Arm scanning for this truck'
                      }
                    >
                      {scannerArmed ? '⏸️ Pause Scanner' : '▶️ Resume Scanning'}
                    </button>
                    {serialSupported && (
                      <button
                        type="button"
                        onClick={() =>
                          serialConnected ? disconnectSerialScanner?.(true) : connectSerialScanner?.()
                        }
                        disabled={serialConnecting}
                        className={`text-xs font-semibold px-2.5 py-1 rounded-lg border transition-colors ${
                          serialConnected
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100'
                            : 'bg-sky-50 border-sky-300 text-sky-800 hover:bg-sky-100'
                        }`}
                        title="Connect USB-COM / Bluetooth SPP barcode gun in Chrome/Edge (works across tabs & desktops while browser stays open)"
                      >
                        {serialConnecting
                          ? 'Connecting...'
                          : serialConnected
                          ? '🔌 Disconnect COM Gun'
                          : '🔌 Background Gun (COM)'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowCameraScanner((prev) => !prev)}
                      className={`text-xs font-semibold px-2.5 py-1 rounded-lg border transition-colors ${
                        showCameraScanner
                          ? 'bg-indigo-50 border-indigo-300 text-indigo-700'
                          : 'bg-gray-50 border-gray-200 text-gray-700 hover:bg-gray-100'
                      }`}
                    >
                      {showCameraScanner ? '📷 Hide Camera' : '📷 Open Phone Camera'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setScanMode('add')}
                    className={`py-2 px-3 rounded-xl border text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 transition-all ${
                      scanOperationMode === 'add'
                        ? 'bg-emerald-600 border-emerald-700 text-white shadow-sm ring-2 ring-emerald-200'
                        : 'bg-emerald-50/50 border-emerald-200 text-emerald-800 hover:bg-emerald-50'
                    }`}
                  >
                    <span>➕</span>
                    <span>Gun 1: Load (+1)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setScanMode('subtract')}
                    className={`py-2 px-3 rounded-xl border text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 transition-all ${
                      scanOperationMode === 'subtract'
                        ? 'bg-rose-600 border-rose-700 text-white shadow-sm ring-2 ring-rose-200'
                        : 'bg-rose-50/50 border-rose-200 text-rose-800 hover:bg-rose-50'
                    }`}
                  >
                    <span>➖</span>
                    <span>Gun 2: Remove (-1)</span>
                  </button>
                </div>

                <p className="text-[11px] text-gray-500 leading-snug">
                  <strong className="text-gray-700">2-Gun Auto Setup:</strong> Gun 1 normal QR scan = <span className="text-emerald-700 font-semibold">Add</span>. Configure Gun 2 prefix as <code className="px-1 py-0.5 bg-gray-100 rounded text-rose-700 font-mono">-</code> or <code className="px-1 py-0.5 bg-gray-100 rounded text-rose-700 font-mono">SUB|</code> for instant hands-free <span className="text-rose-700 font-semibold">Subtract</span>.
                  {!serialConnected && serialSupported && (
                    <span className="block mt-1 text-sky-700">
                      💡 <strong>Tab / Desktop switch ya browser minimize karke scan karne ke liye:</strong> Gun ko <strong>USB-COM / SPP</strong> mode me switch karke Chrome/Edge me <strong>🔌 Background Gun (COM)</strong> connect karein.
                    </span>
                  )}
                </p>
                {(serialConnected || serialLastRaw || serialLastError || serialIgnoredCount > 0 || serialLastStatus) && (
                  <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t border-gray-100 text-[11px]">
                    {serialConnected && (
                      <span className="font-mono bg-emerald-50 text-emerald-800 border border-emerald-200 px-2 py-0.5 rounded">
                        COM RX ({serialRxCount}): {serialLastRaw ? serialLastRaw : 'Waiting for scan...'}
                      </span>
                    )}
                    {serialLastStatus?.message && (
                      <span
                        className={`px-2 py-0.5 rounded font-semibold border ${
                          serialLastStatus.status === 'added'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                            : serialLastStatus.status === 'duplicate' || serialLastStatus.status === 'warning' || serialLastStatus.status === 'paused'
                            ? 'bg-amber-50 text-amber-800 border-amber-300'
                            : serialLastStatus.status === 'error'
                            ? 'bg-rose-50 text-rose-700 border-rose-300'
                            : 'bg-sky-50 text-sky-800 border-sky-200'
                        }`}
                      >
                        {serialLastStatus.message}
                      </span>
                    )}
                    {serialIgnoredCount > 0 && !scannerArmed && (
                      <button
                        type="button"
                        onClick={() => {
                          scannerArmedRef.current = true;
                          armScanner?.();
                        }}
                        className="bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-400 px-2.5 py-0.5 rounded font-bold cursor-pointer"
                      >
                        ⏸️ {serialIgnoredCount} COM scan{serialIgnoredCount === 1 ? '' : 's'} ignored — Click to Resume
                      </button>
                    )}
                    {serialLastError && (
                      <span className="bg-rose-50 text-rose-700 border border-rose-200 px-2 py-0.5 rounded font-semibold">
                        ⚠️ COM Error: {serialLastError}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {showCameraScanner && (
                <QRScanner
                  isActive={currentStep === 2 && entryMode === 'scan' && showCameraScanner && scannerArmed !== false}
                  onScan={(code) =>
                    handleScanRef.current
                      ? handleScanRef.current(code, { source: 'camera' })
                      : handleScan(code, { source: 'camera' })
                  }
                  suppressAudio={true}
                  onError={(err) => console.warn('QR Scanner reported:', err)}
                />
              )}

              {/* Hardware Barcode Gun & Quick Manual Serial Input */}
              <div
                className={`bg-white border rounded-xl p-3 shadow-xs transition-colors ${
                  scanOperationMode === 'subtract'
                    ? 'border-rose-300 bg-rose-50/20'
                    : 'border-gray-200'
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-bold text-gray-800 flex items-center space-x-1.5">
                    <span>🔫</span>
                    <span>
                      Barcode Gun / Quick Serial Scan{' '}
                      <span
                        className={
                          scanOperationMode === 'subtract' ? 'text-rose-600' : 'text-emerald-600'
                        }
                      >
                        ({scanOperationMode === 'subtract' ? 'Subtract Mode' : 'Add Mode'})
                      </span>
                    </span>
                  </span>
                  <span className="text-[11px] text-gray-500 hidden sm:inline">
                    Supports dual USB / Bluetooth wireless scanners
                  </span>
                </div>
                <form onSubmit={handleBarcodeSubmit} className="flex gap-2">
                  <div className="relative flex-1">
                    <span className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-gray-400">
                      🏷️
                    </span>
                    <input
                      ref={barcodeInputRef}
                      type="text"
                      value={barcodeInput}
                      disabled={!scannerArmed}
                      onChange={(e) => setBarcodeInput(e.target.value)}
                      placeholder={
                        !scannerArmed
                          ? '⏸️ Scanner PAUSED — Click "Resume Scanning" to scan boxes...'
                          : scanOperationMode === 'subtract'
                          ? 'Scan box to REMOVE (or prefix - / SUB|)...'
                          : 'Scan box to ADD (or prefix - / SUB| to remove)...'
                      }
                      className={`w-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-gray-50 border rounded-lg focus:ring-2 font-mono shadow-sm disabled:opacity-60 disabled:cursor-not-allowed ${
                        scanOperationMode === 'subtract'
                          ? 'border-rose-300 focus:ring-rose-500 focus:border-rose-500'
                          : 'border-gray-300 focus:ring-primary-500 focus:border-primary-500'
                      }`}
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={!scannerArmed || !barcodeInput.trim()}
                    className={`text-xs font-bold py-2 px-4 rounded-lg shadow-xs whitespace-nowrap text-white transition-colors disabled:opacity-50 ${
                      scanOperationMode === 'subtract'
                        ? 'bg-rose-600 hover:bg-rose-700'
                        : 'btn-primary'
                    }`}
                  >
                    {scanOperationMode === 'subtract' ? '− Subtract Box' : '+ Add Box'}
                  </button>
                </form>
              </div>

              {/* Quick Undo Button (One-tap fix for accidental double scans) */}
              {lastScannedModel && (
                <div className="bg-amber-50 border-2 border-amber-300 rounded-xl p-3 flex items-center justify-between shadow-sm animate-fadeIn">
                  <div className="flex items-center space-x-2.5 min-w-0 pr-2">
                    <span className="text-xl flex-shrink-0">↩️</span>
                    <div className="text-xs text-amber-950 truncate">
                      <span>Scanned </span>
                      <strong className="font-mono bg-amber-200/80 px-1.5 py-0.5 rounded font-bold">
                        {lastScannedModel.model_code}
                      </strong>
                      <span className="text-amber-800 ml-1 hidden sm:inline truncate">
                        ({lastScannedModel.model_name})
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleUndoLastScan}
                    className="btn-danger text-xs py-1.5 px-3.5 flex-shrink-0 font-bold shadow-xs active:scale-95 inline-flex items-center space-x-1"
                    title="Remove 1 unit of the last scanned cooler"
                  >
                    <span>Undo (-1)</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* MODE 2: Manual Model Addition Card (Selected OR always active for F37) */}
          {(entryMode === 'manual' || normalizePlant(fromLocation) === 'F37') && (
            <div className="card p-4 sm:p-5 bg-white border border-indigo-200 shadow-xs space-y-3 animate-fadeIn">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <span className="text-base">✍️</span>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-indigo-900">
                    Manual Item Entry (Select {normalizePlant(fromLocation) === 'F37' ? 'Silli Model' : 'Model'} & Quantity)
                  </h4>
                </div>
                <span className="text-[11px] text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded font-semibold border border-indigo-100">
                  {normalizePlant(fromLocation) === 'F37' ? 'F37 Honeycomb' : 'Camera Off'}
                </span>
              </div>
              <form onSubmit={handleManualAdd} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                <div className="sm:col-span-7">
                  <label className="label text-xs">
                    {normalizePlant(fromLocation) === 'F37' ? 'Silli Model' : 'Cooler Model'} <span className="text-red-500">*</span>
                  </label>
                  <SearchableSelect
                    options={modelsCatalog.map((m) => ({
                      id: m.id,
                      code: m.code,
                      name: `${m.name} (${normalizePlant(fromLocation)} Stock: ${stockMap[m.id] ?? 0})`,
                    }))}
                    value={manualModelId}
                    onChange={(val) => setManualModelId(val)}
                    placeholder={
                      modelsCatalog.length > 0
                        ? `-- Select ${normalizePlant(fromLocation) === 'F37' ? 'Silli Model' : 'Cooler Model'} (${normalizePlant(fromLocation)}) --`
                        : `-- No Models Configured for ${normalizePlant(fromLocation)} Plant --`
                    }
                    disabled={modelsCatalog.length === 0}
                  />
                  {modelsCatalog.length === 0 && (
                    <p className="text-[11px] text-amber-700 mt-1 font-medium">
                      ℹ️ No {normalizePlant(fromLocation) === 'F37' ? 'silli' : 'cooler'} models are currently configured for {normalizePlant(fromLocation)} Plant.
                    </p>
                  )}
                </div>

                <div className="sm:col-span-3">
                  <label htmlFor="manualQty" className="label text-xs">
                    Quantity (Boxes) <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="manualQty"
                    type="number"
                    min="1"
                    value={manualQuantity}
                    onChange={(e) => setManualQuantity(e.target.value)}
                    className="input-field text-xs py-2 text-center font-bold"
                  />
                </div>

                <div className="sm:col-span-2">
                  <button
                    type="submit"
                    disabled={!manualModelId}
                    className="btn-primary text-xs w-full py-2 bg-indigo-600 hover:bg-indigo-700 border-indigo-600 text-white shadow-xs disabled:opacity-50"
                  >
                    + Add Model
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* Scanned Items Table & Running Total */}
          <div className="card p-0 overflow-hidden border border-gray-200">
            <div className="p-4 bg-gray-50 border-b border-gray-200 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-gray-900">Loaded Cooler Boxes</h3>
                <p className="text-xs text-gray-500">
                  {items.length === 0
                    ? 'No boxes added yet — choose an option above'
                    : `${items.length} unique model${items.length === 1 ? '' : 's'} in vehicle`}
                </p>
              </div>
              <div className="flex items-center space-x-2">
                {entryMode === 'scan' && (
                  <button
                    type="button"
                    onClick={() => {
                      disarmScanner?.({ clearQueue: false });
                      setEntryMode('manual');
                    }}
                    className="text-xs text-indigo-700 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 font-bold py-1 px-2.5 rounded-lg transition-colors"
                  >
                    + Add Manually
                  </button>
                )}
                {entryMode === 'manual' && (
                  <button
                    type="button"
                    onClick={() => {
                      armScanner?.();
                      setEntryMode('scan');
                    }}
                    className="text-xs text-primary-700 bg-primary-50 border border-primary-200 hover:bg-primary-100 font-bold py-1 px-2.5 rounded-lg transition-colors"
                  >
                    📷 Open Scanner
                  </button>
                )}
                <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-bold bg-primary-100 text-primary-800">
                  Total: {totalQuantity} units
                </span>
              </div>
            </div>

            {items.length === 0 ? (
              <div className="p-8 text-center text-xs text-gray-500">
                <div className="text-3xl mb-2">📦</div>
                <p className="font-semibold text-gray-700">No coolers loaded in this vehicle yet.</p>
                <p className="mt-1">
                  Choose &quot;Scan Box&quot; to scan QR codes with camera or &quot;Manual Entry&quot; to pick models from list.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-gray-100">
                {items.map((item) => {
                  const hasDeficit = item.quantity > item.available_stock;
                  return (
                    <div
                      key={item.model_id}
                      className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-gray-50/60 transition-colors"
                    >
                      {/* Left info */}
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-base font-bold text-gray-900 tracking-tight">
                            {item.model_name}
                          </span>
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-mono font-medium bg-gray-100 text-gray-700 border border-gray-200">
                            {item.model_code}
                          </span>
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-300">
                            {item.quantity} pcs
                          </span>
                          {item.scanned_serials?.length > 0 && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-primary-50 text-primary-700 border border-primary-200">
                              📦 {item.scanned_serials.length} unique boxes verified
                            </span>
                          )}
                        </div>

                        {/* Removable Box Serials Pill List */}
                        {item.scanned_serials?.length > 0 && (
                          <div className="mt-2 pt-2 border-t border-gray-100">
                            <div className="flex items-center justify-between mb-1.5">
                              <span className="text-[11px] font-semibold text-gray-600">
                                📦 Verified Box Serials ({item.scanned_serials.length}):
                              </span>
                              <span className="text-[10px] text-gray-400">Click ✕ to remove box</span>
                            </div>
                            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto pr-1">
                              {item.scanned_serials.map((sn, snIdx) => {
                                const qrObj =
                                  (item.scanned_qrs || []).find((q) => q.serial_number === sn) ||
                                  (item.scanned_qrs || [])[snIdx];
                                const pillQr = qrObj?.qr_data || item.qr_data || item.model_code;
                                return (
                                  <span
                                    key={`${sn}-${snIdx}`}
                                    title={qrObj?.raw_qr || `${pillQr}::${sn}`}
                                    className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 shadow-sm"
                                  >
                                    <span className="text-emerald-600 font-semibold">{pillQr}</span>
                                    <span className="text-emerald-400">+</span>
                                    <span>#{sn}</span>
                                    <button
                                      type="button"
                                      onClick={() => handleRemoveSerial(item.model_id, sn)}
                                      className="text-emerald-500 hover:text-red-600 font-bold ml-1 transition-colors"
                                      title={`Remove ${pillQr} + #${sn}`}
                                    >
                                      ✕
                                    </button>
                                  </span>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-2 text-xs mt-1.5">
                          <span className="text-gray-500">
                            Available in Stock:{' '}
                            <strong className={hasDeficit ? 'text-red-600' : 'text-gray-800'}>
                              {item.available_stock} pcs
                            </strong>
                          </span>
                          {hasDeficit && (
                            <span className="badge-danger text-[10px]">
                              Insufficient Stock (-{item.quantity - item.available_stock} pcs)
                            </span>
                          )}
                          {item.scanned_serials?.length > 0 && Number(item.quantity) > item.scanned_serials.length && (
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200">
                              ⚠️ {Number(item.quantity) - item.scanned_serials.length} unverified pcs (without QR scan)
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Right controls: +/- buttons and remove */}
                      <div className="flex items-center space-x-2 justify-end">
                        <div className="flex items-center border border-gray-300 rounded-lg bg-white overflow-hidden shadow-sm">
                          <button
                            type="button"
                            onClick={() => handleUpdateQuantity(item.model_id, -1)}
                            className="w-8 h-8 flex items-center justify-center text-gray-600 hover:bg-gray-100 font-bold focus:outline-none"
                            aria-label="Decrease quantity"
                          >
                            −
                          </button>
                          <input
                            type="number"
                            min="1"
                            value={item.quantity}
                            onChange={(e) => handleSetExactQuantity(item.model_id, e.target.value)}
                            onBlur={() => handleBlurQuantity(item.model_id)}
                            className="w-14 text-center font-bold text-sm text-gray-900 focus:outline-none border-x border-gray-200 py-1"
                          />
                          <button
                            type="button"
                            onClick={() => handleUpdateQuantity(item.model_id, 1)}
                            className="w-8 h-8 flex items-center justify-center text-gray-600 hover:bg-gray-100 font-bold focus:outline-none"
                            aria-label="Increase quantity"
                          >
                            +
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleRemoveItem(item.model_id)}
                          className="w-8 h-8 flex items-center justify-center text-gray-400 hover:text-red-600 rounded-lg hover:bg-red-50 transition-colors"
                          title="Remove model"
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Running Total Footer */}
            {items.length > 0 && (
              <div className="p-3 bg-gray-50 border-t border-gray-200 flex items-center justify-between text-xs font-bold text-gray-800">
                <span>Unique Models: {items.length}</span>
                <span className="text-sm text-primary-700">Total Units: {totalQuantity}</span>
              </div>
            )}
          </div>

          {/* Quick toggle banner if in Scan Mode */}
          {entryMode === 'scan' && (
            <div className="text-center py-2.5 px-4 bg-indigo-50/60 rounded-xl border border-indigo-100 flex flex-wrap items-center justify-center gap-2">
              <span className="text-xs text-gray-600">Need to add a model manually without scanning?</span>
              <button
                type="button"
                onClick={() => exitScanMode('manual')}
                className="text-xs text-indigo-700 hover:text-indigo-900 font-bold underline"
              >
                Switch to Manual Entry
              </button>
            </div>
          )}

          {/* Quick toggle banner if no mode selected but items exist */}
          {entryMode === null && items.length > 0 && (
            <div className="flex flex-wrap items-center justify-center gap-3 py-2.5 px-4 bg-gray-50 rounded-xl border border-gray-200 text-xs">
              <span className="text-gray-600 font-medium">Add more coolers to this vehicle:</span>
              <button
                type="button"
                onClick={enterScanMode}
                className="text-primary-700 hover:text-primary-900 font-bold hover:underline inline-flex items-center space-x-1"
              >
                <span>📷 Scan Box (QR)</span>
              </button>
              <span className="text-gray-300">•</span>
              <button
                type="button"
                onClick={() => exitScanMode('manual')}
                className="text-indigo-700 hover:text-indigo-900 font-bold hover:underline inline-flex items-center space-x-1"
              >
                <span>✍️ Manual Entry</span>
              </button>
            </div>
          )}

          {/* Dispatch Routing Options: "Completed" vs "Send to..." */}
          {dispatchType === 'party' && items.length > 0 && (
            <div className="p-4 bg-gray-50/90 rounded-2xl border border-gray-200 shadow-2xs space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-gray-700 flex items-center space-x-1.5">
                  <span>🚚 Vehicle Loading Action</span>
                  <span className="text-gray-400 font-normal">({normalizePlant(fromLocation)})</span>
                </span>
                <span className={`text-[11px] font-extrabold px-2.5 py-0.5 rounded-full ${
                  !isCoLoading
                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                    : 'bg-amber-100 text-amber-900 border border-amber-300'
                }`}>
                  {!isCoLoading ? '✓ Completed (Direct Party Dispatch)' : `⏳ Send to ${nextLoadingPlant} Plant`}
                </span>
              </div>

              {/* 2 Clear Options: "Completed" OR "Send to..." */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {/* Option 1: Completed */}
                <button
                  type="button"
                  onClick={() => setIsCoLoading(false)}
                  className={`p-3.5 rounded-xl border text-left transition-all flex items-start space-x-3 cursor-pointer ${
                    !isCoLoading
                      ? 'bg-emerald-50/90 border-emerald-500 ring-2 ring-emerald-300 shadow-xs'
                      : 'bg-white border-gray-200 hover:bg-gray-100'
                  }`}
                >
                  <div className={`w-8 h-8 rounded-lg flex items-center justify-center text-base font-bold flex-shrink-0 ${
                    !isCoLoading ? 'bg-emerald-600 text-white' : 'bg-gray-100 text-gray-400'
                  }`}>
                    ✓
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-bold text-gray-900">Completed</span>
                      {!isCoLoading && (
                        <span className="text-[10px] bg-emerald-600 text-white font-extrabold px-2 py-0.5 rounded-full uppercase">
                          Selected
                        </span>
                      )}
                    </div>
                    <span className="text-xs text-gray-600 block mt-0.5 leading-snug">
                      Saara maal load ho gaya. Gaadi seedhe party <strong>({destination || 'Destination'})</strong> ko रवाना hogi.
                    </span>
                  </div>
                </button>

                {/* Option 2: Send to... */}
                <button
                  type="button"
                  onClick={() => setIsCoLoading(true)}
                  className={`p-3.5 rounded-xl border text-left transition-all flex items-start space-x-3 cursor-pointer ${
                    isCoLoading
                      ? 'bg-indigo-50/90 border-indigo-500 ring-2 ring-indigo-300 shadow-xs'
                      : 'bg-white border-gray-200 hover:bg-gray-100'
                  }`}
                >
                  <div className={`w-8 h-8 rounded-lg flex items-center justify-center text-base font-bold flex-shrink-0 ${
                    isCoLoading ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-400'
                  }`}>
                    🚚
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-bold text-gray-900">Send to (Other Plant)</span>
                      {isCoLoading && (
                        <span className="text-[10px] bg-indigo-600 text-white font-extrabold px-2 py-0.5 rounded-full uppercase">
                          Selected
                        </span>
                      )}
                    </div>
                    <span className="text-xs text-gray-600 block mt-0.5 leading-snug">
                      Kuch model yahan available nahi hain. Gaadi aage doosre plant par jayegi aur baaki model load karegi.
                    </span>
                  </div>
                </button>
              </div>

              {/* If "Send to..." is selected, pick the target plant */}
              {isCoLoading && (
                <div className="pt-3 border-t border-indigo-200/60 bg-white p-3.5 rounded-xl border border-indigo-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-fadeIn">
                  <div>
                    <span className="text-xs font-bold text-gray-900 block">
                      Send to which plant? <span className="text-red-500">*</span>
                    </span>
                    <span className="text-[11px] text-gray-500">
                      Wahan pahunchte hi dock workers ko <strong>&quot;➕ Load Models&quot;</strong> ka button show hoga.
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {PLANTS.filter((p) => p.id !== 'F37' && p.id !== normalizePlant(fromLocation)).map((otherPlant) => (
                      <button
                        key={otherPlant.id}
                        type="button"
                        onClick={() => setNextLoadingPlant(otherPlant.id)}
                        className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-all flex items-center space-x-1.5 ${
                          nextLoadingPlant === otherPlant.id
                            ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm ring-2 ring-indigo-300'
                            : 'bg-gray-50 text-gray-700 border-gray-300 hover:bg-gray-100'
                        }`}
                      >
                        <span className="text-sm">{otherPlant.icon}</span>
                        <span>Send to {otherPlant.shortName} Plant</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Step 2 Bottom Controls */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-4 border-t border-gray-200">
            <button
              type="button"
              onClick={() => setCurrentStep(1)}
              className="btn-secondary text-xs py-2.5 px-4 w-full sm:w-auto"
            >
              ← Back to Vehicle Info
            </button>

            <div className="flex items-center space-x-3 w-full sm:w-auto justify-end">
              <button
                type="button"
                onClick={handleSaveAsDraft}
                disabled={submitting || items.length === 0}
                className="btn-secondary text-xs py-2.5 px-4 w-full sm:w-auto"
              >
                Save as Draft
              </button>
              <button
                type="button"
                onClick={() => setCurrentStep(3)}
                disabled={!isStep2Valid}
                className="btn-primary text-xs py-2.5 px-6 w-full sm:w-auto"
              >
                Review & Confirm →
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STEP 3: REVIEW & CONFIRM */}
      {currentStep === 3 && (
        <div className="card space-y-6 animate-fadeIn">
          <div className="border-b border-gray-100 pb-3 flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-gray-900">Step 3: Review & Final Confirmation</h2>
              <p className="text-xs text-gray-500">
                Verify vehicle details and stock balance before finalizing
              </p>
            </div>
            <span className="text-2xl">📋</span>
          </div>

          {/* Vehicle summary card */}
          <div className="bg-gray-50 rounded-xl p-4 border border-gray-200 grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            <div>
              <span className="text-gray-500 block">Dispatch Category:</span>
              <span className={`inline-flex items-center mt-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${
                dispatchType === 'local'
                  ? 'bg-amber-100 text-amber-800 border border-amber-300'
                  : 'bg-blue-100 text-blue-800 border border-blue-300'
              }`}>
                {dispatchType === 'local' ? '🏭 Local (Other Plant)' : '🏢 Party Dispatch'}
              </span>
            </div>
            <div>
              <span className="text-gray-500 block">Vehicle Number:</span>
              <span className="font-mono font-bold text-base text-gray-900">{vehicleNumber}</span>
            </div>
            <div>
              <span className="text-gray-500 block">Dispatch Date:</span>
              <span className="font-semibold text-gray-900">{dispatchDate}</span>
            </div>
            <div>
              <span className="text-gray-500 block">Dispatch Officer:</span>
              <span className="font-semibold text-gray-900">{employee?.name || 'Staff'}</span>
            </div>
            <div>
              <span className="text-gray-500 block">Origin:</span>
              <span className="font-medium text-gray-900">{fromLocation}</span>
            </div>
            <div className="sm:col-span-1">
              <span className="text-gray-500 block">
                {dispatchType === 'local' ? 'Destination Plant:' : 'Destination Party / City:'}
              </span>
              <span className="font-semibold text-primary-800">{destination}</span>
            </div>
            {dispatchType === 'party' && (
              <div className="col-span-2 sm:col-span-3 p-3 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-white shadow-2xs">
                <div className="flex items-center space-x-2.5">
                  <span className="text-xl">{isCoLoading ? '🚚' : '✅'}</span>
                  <div>
                    <span className="font-bold text-gray-900 block text-xs">
                      Loading Action: {isCoLoading ? `Send to ${nextLoadingPlant} Plant (Part-Load)` : 'Completed (Direct to Party)'}
                    </span>
                    <span className="text-gray-500 block text-[11px]">
                      {isCoLoading
                        ? `Stop 1: ${fromLocation} ➔ Stop 2: ${nextLoadingPlant} Plant ➔ Final Party: ${destination}`
                        : `Truck loading complete at ${fromLocation} ➔ Dispatches directly to ${destination}`}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 flex-shrink-0">
                  <button
                    type="button"
                    onClick={() => setIsCoLoading(false)}
                    className={`px-3 py-1 rounded-lg text-xs font-bold border transition-all ${
                      !isCoLoading
                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                        : 'bg-gray-100 text-gray-700 border-gray-200 hover:bg-gray-200'
                    }`}
                  >
                    ✓ Completed
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsCoLoading(true)}
                    className={`px-3 py-1 rounded-lg text-xs font-bold border transition-all ${
                      isCoLoading
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                        : 'bg-gray-100 text-gray-700 border-gray-200 hover:bg-gray-200'
                    }`}
                  >
                    🚚 Send to...
                  </button>
                </div>
              </div>
            )}
            {remarks && (
              <div className="col-span-2 sm:col-span-3 pt-2 border-t border-gray-200">
                <span className="text-gray-500 block">Remarks:</span>
                <span className="text-gray-700 italic">{remarks}</span>
              </div>
            )}
          </div>

          {/* Stock Deficit Warning Banner - Advance Dispatch Allowed */}
          {stockDeficits.length > 0 && (
            <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 text-xs text-amber-900 shadow-sm">
              <div className="flex items-center space-x-2 font-bold mb-1 text-sm text-amber-800">
                <span>⚡</span>
                <span>Advance Dispatch: Negative Stock Allowed</span>
              </div>
              <p className="mb-2 leading-relaxed text-amber-800">
                Dispatched quantity exceeds current logged inventory for the following cooler models:
              </p>
              <ul className="list-disc list-inside space-y-1 font-semibold text-amber-900">
                {stockDeficits.map((d) => (
                  <li key={d.model_id}>
                    {d.model_code} ({d.model_name}): Dispatched {d.quantity} units (Current Logged Stock: {d.available_stock} pcs &rarr; Balance: <span className="text-purple-700 font-bold">{d.available_stock - d.quantity} pcs</span>)
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-[11px] text-amber-800 bg-amber-100/70 p-2 rounded-lg border border-amber-200">
                💡 <strong>Factory Overdraft Mode Active:</strong> You can confirm this dispatch immediately. Inventory stock will temporarily show negative until the daily production entry is logged by the supervisor/thekedar in the evening.
              </p>
            </div>
          )}

          {/* Model Breakdown Table */}
          <div className="border border-gray-200 rounded-xl overflow-hidden">
            <table className="min-w-full divide-y divide-gray-200 text-xs">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-3 py-2.5 text-left font-semibold text-gray-600">Model</th>
                  <th className="px-3 py-2.5 text-center font-semibold text-gray-600">Available Stock</th>
                  <th className="px-3 py-2.5 text-right font-semibold text-gray-600">Dispatch Qty</th>
                  <th className="px-3 py-2.5 text-right font-semibold text-gray-600">Remaining Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 bg-white">
                {items.map((item) => {
                  const deficit = item.quantity > item.available_stock;
                  const remaining = item.available_stock - item.quantity;
                  return (
                    <tr key={item.model_id} className={deficit ? 'bg-amber-50/40' : ''}>
                      <td className="px-3 py-3">
                        <span className="font-bold text-gray-900 text-sm block">{item.model_name}</span>
                        <span className="font-mono text-gray-500 text-[11px]">{item.model_code}</span>
                      </td>
                      <td className="px-3 py-3 text-center text-gray-700 font-medium">
                        {item.available_stock} pcs
                      </td>
                      <td className="px-3 py-3 text-right font-bold text-gray-900">
                        {item.quantity} pcs
                      </td>
                      <td className="px-3 py-3 text-right font-bold">
                        <span className={deficit ? 'text-purple-700 font-black' : 'text-emerald-700'}>
                          {remaining} pcs {deficit ? '(Negative)' : ''}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="bg-gray-50 border-t border-gray-200 font-bold text-xs text-gray-900">
                <tr>
                  <td colSpan={2} className="px-3 py-3 text-left uppercase tracking-wider">
                    TOTAL DISPATCH QUANTITY
                  </td>
                  <td colSpan={2} className="px-3 py-3 text-right text-base font-extrabold text-primary-700">
                    {totalQuantity} pcs
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Action Buttons */}
          <div className="pt-4 border-t border-gray-200 flex flex-col sm:flex-row items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setCurrentStep(2)}
              disabled={submitting}
              className="btn-secondary text-xs py-2.5 px-4 w-full sm:w-auto"
            >
              ← Back to QR Scanning
            </button>

            <div className="flex items-center space-x-3 w-full sm:w-auto justify-end">
              {existingDispatchStatus !== 'confirmed' && (
                <button
                  type="button"
                  onClick={handleSaveAsDraft}
                  disabled={submitting}
                  className="btn-secondary text-xs py-2.5 px-5 w-full sm:w-auto"
                >
                  {submitting ? 'Saving...' : 'Save as Draft'}
                </button>
              )}
              <button
                type="button"
                onClick={handleConfirmDispatch}
                disabled={submitting}
                className={`text-xs py-2.5 px-6 shadow-sm w-full sm:w-auto font-bold rounded-lg transition-all ${
                  isCoLoading && dispatchType === 'party'
                    ? 'bg-indigo-600 hover:bg-indigo-700 text-white ring-2 ring-indigo-300'
                    : 'btn-success'
                }`}
              >
                {submitting
                  ? (existingDispatchStatus === 'confirmed' ? 'Updating Stock...' : 'Confirming Dispatch...')
                  : (existingDispatchStatus === 'confirmed'
                      ? '💾 Save Updates & Adjust Stock'
                      : (isCoLoading && dispatchType === 'party'
                          ? `🚚 Send to ${nextLoadingPlant} Plant →`
                          : '✅ Completed: Confirm Dispatch ✓'))}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function NewDispatchPage() {
  return (
    <AppShell allowedRoles={['admin', 'dispatch']}>
      <Suspense
        fallback={
          <div className="py-20 text-center">
            <LoadingSpinner message="Loading dispatch workstation..." size="lg" />
          </div>
        }
      >
        <NewDispatchContent />
      </Suspense>
    </AppShell>
  );
}
