'use client';

import { useState, useEffect, useCallback, useMemo, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import AppShell from '@/components/AppShell';
import StatsCard from '@/components/StatsCard';
import LoadingSpinner from '@/components/LoadingSpinner';
import { useToast } from '@/components/Toast';
import { useAuth } from '@/contexts/AuthContext';
import { usePlant } from '@/contexts/PlantContext';
import { PLANTS, ALL_PLANTS_ID, DEFAULT_PLANT_ID, normalizePlant } from '@/lib/plants';

const QRScanner = dynamic(() => import('@/components/QRScanner'), { ssr: false });

function formatStageBadge(stage = '') {
  switch (stage) {
    case 'printed':
      return 'bg-slate-100 text-slate-800 border-slate-300';
    case 'produced':
      return 'bg-indigo-100 text-indigo-800 border-indigo-200';
    case 'in_stock':
      return 'bg-emerald-100 text-emerald-800 border-emerald-200';
    case 'dispatched':
      return 'bg-blue-100 text-blue-800 border-blue-200';
    case 'returned_resellable':
      return 'bg-teal-100 text-teal-800 border-teal-200';
    case 'returned_repair':
      return 'bg-amber-100 text-amber-800 border-amber-300';
    case 'returned_damaged':
    case 'scrapped':
      return 'bg-rose-100 text-rose-800 border-rose-300';
    default:
      return 'bg-gray-100 text-gray-700 border-gray-200';
  }
}

function WarrantyLifecycleContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { showToast } = useToast();
  const { employee } = useAuth();
  const { activePlant, isOwner } = usePlant();

  useEffect(() => {
    if (normalizePlant(activePlant) === 'F37') {
      router.replace('/');
    }
  }, [activePlant, router]);

  const resolvedPlant = useMemo(() => {
    if (isOwner) return activePlant || ALL_PLANTS_ID;
    return normalizePlant(employee?.plant || activePlant || DEFAULT_PLANT_ID);
  }, [isOwner, employee?.plant, activePlant]);

  const isConsolidated = resolvedPlant === ALL_PLANTS_ID;
  const writableDefaultPlant = isConsolidated || resolvedPlant === 'F37' ? DEFAULT_PLANT_ID : resolvedPlant;

  const [activeTab, setActiveTab] = useState('lookup'); // 'lookup' | 'rma' | 'batches'
  const [loadingDash, setLoadingDash] = useState(true);
  const [claims, setClaims] = useState([]);
  const [batches, setBatches] = useState([]);
  const [bucketsSummary, setBucketsSummary] = useState({
    in_repair_count: 0,
    damaged_count: 0,
    resellable_count: 0,
    scrapped_count: 0,
    printed_batches_count: 0,
    printed_labels_total: 0,
    repair_models: [],
    damaged_models: [],
  });
  const [modelsCatalog, setModelsCatalog] = useState([]);

  // Lookup State
  const [searchQuery, setSearchQuery] = useState(() => searchParams.get('q') || '');
  const [searching, setSearching] = useState(false);
  const [searchedOnce, setSearchedOnce] = useState(false);
  const [searchResults, setSearchResults] = useState([]);
  const [showCamera, setShowCamera] = useState(false);

  // RMA Form State
  const [rmaPlant, setRmaPlant] = useState(writableDefaultPlant);
  const [rmaSerialInput, setRmaSerialInput] = useState('');
  const [rmaModelId, setRmaModelId] = useState('');
  const [rmaBucket, setRmaBucket] = useState('repair'); // 'repair' | 'damaged' | 'resellable'
  const [rmaPartyName, setRmaPartyName] = useState('');
  const [rmaCustomerName, setRmaCustomerName] = useState('');
  const [rmaCustomerPhone, setRmaCustomerPhone] = useState('');
  const [rmaIssue, setRmaIssue] = useState('');
  const [rmaNotes, setRmaNotes] = useState('');
  const [submittingRma, setSubmittingRma] = useState(false);
  const [resolvingClaimId, setResolvingClaimId] = useState(null);

  useEffect(() => {
    setRmaPlant(writableDefaultPlant);
  }, [writableDefaultPlant]);

  const loadDashboard = useCallback(async () => {
    setLoadingDash(true);
    try {
      const [warRes, modRes] = await Promise.all([
        fetch(`/api/warranty?plant=${encodeURIComponent(resolvedPlant || ALL_PLANTS_ID)}`),
        fetch('/api/models?active_only=true&view=catalog&for_plant=ALL'),
      ]);
      const warJson = await warRes.json();
      const modJson = await modRes.json();
      if (warRes.ok && warJson.success) {
        setClaims(warJson.claims || []);
        setBatches(warJson.batches || []);
        if (warJson.buckets_summary) setBucketsSummary(warJson.buckets_summary);
      }
      if (modRes.ok && modJson.success) {
        setModelsCatalog(modJson.models || []);
      }
    } catch (err) {
      showToast(err.message || 'Failed to load warranty dashboard', 'error');
    } finally {
      setLoadingDash(false);
    }
  }, [resolvedPlant, showToast]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const runSerialLookup = useCallback(
    async (queryStr) => {
      const q = String(queryStr || searchQuery || '').trim();
      if (!q) return;
      setSearching(true);
      setSearchedOnce(true);
      try {
        const res = await fetch(`/api/warranty?q=${encodeURIComponent(q)}`);
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'Serial lookup failed');
        }
        setSearchResults(data.results || []);
      } catch (err) {
        showToast(err.message || 'Search failed', 'error');
      } finally {
        setSearching(false);
      }
    },
    [searchQuery, showToast]
  );

  useEffect(() => {
    const initialQ = searchParams.get('q');
    if (initialQ) {
      setSearchQuery(initialQ);
      runSerialLookup(initialQ);
    }
  }, [searchParams, runSerialLookup]);

  const handleCameraScan = (decoded) => {
    setShowCamera(false);
    setSearchQuery(decoded);
    if (activeTab === 'rma') {
      setRmaSerialInput(decoded);
    } else {
      runSerialLookup(decoded);
    }
  };

  const prefillRmaFromResult = (rec) => {
    setRmaSerialInput(rec.raw_qr || rec.serial_number || '');
    if (rec.model_id) setRmaModelId(rec.model_id);
    if (rec.destination) setRmaPartyName(rec.destination);
    if (rec.loaded_plant && rec.loaded_plant !== 'F37') {
      setRmaPlant(normalizePlant(rec.loaded_plant));
    }
    setActiveTab('rma');
  };

  const handleSubmitRma = async (e) => {
    e.preventDefault();
    if (!rmaModelId && !rmaSerialInput.trim()) {
      showToast('Enter/scan a serial or select a cooler model.', 'warning');
      return;
    }
    if (!rmaIssue.trim()) {
      showToast('Please enter fault / return reason.', 'warning');
      return;
    }
    setSubmittingRma(true);
    try {
      const res = await fetch('/api/warranty', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          plant: isConsolidated ? rmaPlant : writableDefaultPlant,
          serial_number: rmaSerialInput.trim(),
          raw_qr: rmaSerialInput.trim(),
          model_id: rmaModelId || null,
          bucket: rmaBucket,
          party_name: rmaPartyName.trim(),
          customer_name: rmaCustomerName.trim(),
          customer_phone: rmaCustomerPhone.trim(),
          issue_description: rmaIssue.trim(),
          notes: rmaNotes.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to log return claim');
      }
      showToast(json.message || 'Return / Warranty claim logged', 'success');
      setRmaSerialInput('');
      setRmaModelId('');
      setRmaPartyName('');
      setRmaCustomerName('');
      setRmaCustomerPhone('');
      setRmaIssue('');
      setRmaNotes('');
      await loadDashboard();
    } catch (err) {
      showToast(err.message || 'Failed to save RMA', 'error');
    } finally {
      setSubmittingRma(false);
    }
  };

  const handleResolveClaim = async (claimId, resolutionAction) => {
    setResolvingClaimId(claimId);
    try {
      const res = await fetch('/api/warranty', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          claim_id: claimId,
          action: resolutionAction,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to update bucket');
      }
      showToast(json.message || 'Stock bucket updated', 'success');
      await loadDashboard();
    } catch (err) {
      showToast(err.message || 'Failed to update claim', 'error');
    } finally {
      setResolvingClaimId(null);
    }
  };

  return (
    <AppShell allowedRoles={['owner', 'admin', 'production', 'dispatch']}>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-gray-200 pb-4">
          <div>
            <div className="flex items-center space-x-2.5 flex-wrap gap-y-1">
              <h1 className="text-2xl font-bold text-gray-900">
                🛡️ Serial Lifecycle, Warranty &amp; Returns (RMA)
              </h1>
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-100 text-indigo-800 border border-indigo-200">
                {isConsolidated ? '🌐 All Cooler Plants' : `🏭 ${resolvedPlant} Plant`}
              </span>
            </div>
            <p className="mt-1 text-sm text-gray-500">
              Track every cooler from QR Print → Thekedar Production → Party Dispatch → Warranty Status &amp; Repair/Damaged Returns.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowCamera((p) => !p)}
              className="btn-secondary text-xs py-2 px-3"
            >
              {showCamera ? '✕ Close Camera' : '📷 Scan QR'}
            </button>
            <button
              type="button"
              onClick={loadDashboard}
              disabled={loadingDash}
              className="btn-secondary text-xs py-2 px-3"
            >
              🔄 Refresh
            </button>
          </div>
        </div>

        {/* Camera Scanner Box */}
        {showCamera && (
          <div className="card border border-indigo-200 bg-indigo-50/40 max-w-md mx-auto">
            <QRScanner onScanSuccess={handleCameraScan} />
          </div>
        )}

        {/* KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatsCard
            title="QR Serial Batches"
            value={bucketsSummary.printed_batches_count}
            icon="🏷️"
            color="indigo"
            subtitle={`${(bucketsSummary.printed_labels_total || 0).toLocaleString()} server-locked serials`}
          />
          <StatsCard
            title="Repair Bucket Hold"
            value={bucketsSummary.in_repair_count}
            icon="🔧"
            color="yellow"
            subtitle="Isolated from sellable stock"
          />
          <StatsCard
            title="Damaged Bucket Hold"
            value={bucketsSummary.damaged_count}
            icon="🚨"
            color="red"
            subtitle="Isolated from sellable stock"
          />
          <StatsCard
            title="Resellable Returns"
            value={bucketsSummary.resellable_count}
            icon="♻️"
            color="green"
            subtitle="Restored cleanly to good stock"
          />
        </div>

        {/* Tabs */}
        <div className="flex flex-wrap gap-2 border-b border-gray-200 pb-3">
          <button
            type="button"
            onClick={() => setActiveTab('lookup')}
            className={`px-4 py-2 rounded-xl text-xs font-bold ${
              activeTab === 'lookup'
                ? 'bg-primary-700 text-white shadow-sm'
                : 'bg-white text-gray-700 border border-gray-200 hover:bg-gray-50'
            }`}
          >
            🔍 Trace Serial / Warranty Status
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('rma')}
            className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 ${
              activeTab === 'rma'
                ? 'bg-amber-600 text-white shadow-sm'
                : 'bg-white text-gray-700 border border-gray-200 hover:bg-gray-50'
            }`}
          >
            <span>🔧 Returns (RMA) &amp; Stock Buckets</span>
            {claims.length > 0 && (
              <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-black/15">{claims.length}</span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('batches')}
            className={`px-4 py-2 rounded-xl text-xs font-bold ${
              activeTab === 'batches'
                ? 'bg-indigo-700 text-white shadow-sm'
                : 'bg-white text-gray-700 border border-gray-200 hover:bg-gray-50'
            }`}
          >
            🏷️ Printed Serial Registry ({batches.length})
          </button>
        </div>

        {/* TAB 1: FULL LIFECYCLE SEARCH */}
        {activeTab === 'lookup' && (
          <div className="space-y-4">
            <div className="card border border-gray-200 shadow-sm">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  runSerialLookup(searchQuery);
                }}
                className="flex flex-col sm:flex-row gap-2.5"
              >
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Scan QR or enter serial number (e.g. 261217-ABCD-001 or 000042)..."
                  className="input-field flex-1 text-sm font-mono"
                />
                <button
                  type="submit"
                  disabled={searching || !searchQuery.trim()}
                  className="btn-primary text-xs px-5 py-2.5 whitespace-nowrap"
                >
                  {searching ? 'Tracing...' : '🔍 Trace Complete Lifecycle'}
                </button>
              </form>
            </div>

            {searching ? (
              <div className="py-10 flex justify-center">
                <LoadingSpinner message="Tracing factory-to-customer records..." size="md" />
              </div>
            ) : searchedOnce && searchResults.length === 0 ? (
              <div className="card border border-dashed border-gray-300 text-center py-10 space-y-2">
                <p className="text-sm font-bold text-gray-700">
                  No records found matching &ldquo;{searchQuery}&rdquo;
                </p>
                <p className="text-xs text-gray-500">
                  Check the serial number or print new server-registered QR stickers from the Models page.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {searchResults.map((rec) => (
                  <div
                    key={rec.id}
                    className="card border border-gray-200 shadow-sm space-y-4 bg-white"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-gray-100 pb-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-extrabold text-sm text-primary-800 bg-primary-50 px-2.5 py-1 rounded-lg border border-primary-200">
                          #{rec.serial_number}
                        </span>
                        <span className="font-bold text-gray-900">{rec.model_name}</span>
                        <span className="font-mono text-xs text-gray-500">({rec.model_code})</span>
                        {rec.is_legacy_static && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                            ⚠️ Unserialized Legacy Sticker
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border uppercase ${formatStageBadge(
                            rec.lifecycle_stage
                          )}`}
                        >
                          {rec.lifecycle_stage?.replace(/_/g, ' ')}
                        </span>
                        {rec.warranty?.status === 'in_warranty' ? (
                          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            🛡️ Active Warranty ({rec.warranty.days_remaining}d left)
                          </span>
                        ) : rec.warranty?.status === 'out_of_warranty' ? (
                          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                            ⏳ Warranty Expired ({rec.warranty.end_date})
                          </span>
                        ) : (
                          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-gray-100 text-gray-700 border border-gray-200">
                            🏭 Not Dispatched Yet
                          </span>
                        )}
                      </div>
                    </div>

                    {/* 5 Lifecycle Stages Strip */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
                      <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                        <div className="text-[10px] font-bold uppercase text-slate-500">1. QR Registered</div>
                        <div className="font-bold text-slate-900 font-mono">
                          {rec.batch_token || 'Dispatch / Legacy'}
                        </div>
                        <div className="text-[11px] text-slate-600">
                          {rec.brand_header || rec.qr_data || '—'}
                        </div>
                        {rec.printed_at && (
                          <div className="text-[10px] text-slate-400">
                            {new Date(rec.printed_at).toLocaleDateString('en-IN')} • {rec.printed_by_name}
                          </div>
                        )}
                      </div>

                      <div className="p-3 rounded-xl bg-indigo-50/70 border border-indigo-200 space-y-1">
                        <div className="text-[10px] font-bold uppercase text-indigo-700">2. Manufacturing</div>
                        <div className="font-bold text-gray-900">🏭 {rec.manufactured_plant}</div>
                        <div className="text-[11px] text-gray-700">
                          Thekedar: <strong>{rec.contractor_name || 'Unassigned'}</strong>
                        </div>
                        <div className="text-[10px] text-indigo-600">
                          {rec.produced_date ? `Date: ${rec.produced_date}` : 'No direct production tag'}
                          {rec.contractor_attribution_type === 'recent_model_production' ? ' (Recent sheet)' : ''}
                        </div>
                      </div>

                      <div className="p-3 rounded-xl bg-blue-50/70 border border-blue-200 space-y-1">
                        <div className="text-[10px] font-bold uppercase text-blue-700">3. Party Dispatch</div>
                        <div className="font-bold text-gray-900 truncate" title={rec.destination}>
                          {rec.destination || 'In Plant Stock'}
                        </div>
                        <div className="text-[11px] text-gray-700 font-mono">
                          {rec.challan_number || '—'} • {rec.vehicle_number || '—'}
                        </div>
                        <div className="text-[10px] text-blue-700">
                          {rec.dispatch_date ? `Sent: ${rec.dispatch_date} (${rec.loaded_plant})` : 'Not dispatched'}
                        </div>
                      </div>

                      <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200 space-y-1">
                        <div className="text-[10px] font-bold uppercase text-emerald-700">4. Warranty Period</div>
                        <div className="font-bold text-gray-900">
                          {rec.warranty?.months || 12} Months Coverage
                        </div>
                        <div className="text-[11px] text-gray-700">
                          Start: {rec.warranty?.start_date || 'On Dispatch'}
                        </div>
                        <div className="text-[10px] text-emerald-800 font-semibold">
                          Valid Till: {rec.warranty?.end_date || '—'}
                        </div>
                      </div>

                      <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200 space-y-1">
                        <div className="text-[10px] font-bold uppercase text-amber-800">5. Return / RMA</div>
                        {rec.latest_rma ? (
                          <>
                            <div className="font-bold text-gray-900 uppercase">
                              {rec.latest_rma.resolution_bucket} Bucket
                            </div>
                            <div className="text-[11px] text-gray-700 truncate">
                              {rec.latest_rma.issue_description}
                            </div>
                            <div className="text-[10px] text-amber-700">
                              Total Claims: {rec.rma_claims?.length || 1}
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="font-bold text-gray-700">Zero Complaints</div>
                            <button
                              type="button"
                              onClick={() => prefillRmaFromResult(rec)}
                              className="mt-1 inline-block px-2.5 py-1 rounded-lg bg-amber-600 text-white text-[11px] font-bold hover:bg-amber-700"
                            >
                              + Log Return / RMA
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {rec.latest_rma && (
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => prefillRmaFromResult(rec)}
                          className="text-xs font-bold text-amber-800 hover:underline"
                        >
                          + Log Another Service / Return Entry →
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB 2: RMA / RETURN CLAIMS + ISOLATED REPAIR & DAMAGED BUCKETS */}
        {activeTab === 'rma' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* LEFT: Log Return / Warranty Claim Form */}
            <div className="lg:col-span-5">
              <div className="card border border-gray-200 shadow-sm space-y-4">
                <div className="border-b border-gray-100 pb-3">
                  <h2 className="text-base font-bold text-gray-900">
                    🔧 Log Customer Return / Warranty Claim
                  </h2>
                  <p className="text-xs text-gray-500 mt-0.5">
                    Routes returned unit strictly into Repair, Damaged, or Resellable stock bucket.
                  </p>
                </div>

                <form onSubmit={handleSubmitRma} className="space-y-3">
                  {isConsolidated && (
                    <div>
                      <label className="label text-xs">Receiving Plant</label>
                      <select
                        value={rmaPlant}
                        onChange={(e) => setRmaPlant(e.target.value)}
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

                  <div>
                    <label className="label text-xs">Scan QR / Serial Number</label>
                    <input
                      type="text"
                      value={rmaSerialInput}
                      onChange={(e) => setRmaSerialInput(e.target.value)}
                      placeholder="Scan cooler QR or enter serial (auto-detects history)"
                      className="input-field text-xs font-mono"
                    />
                  </div>

                  <div>
                    <label className="label text-xs">
                      Cooler Model <span className="text-red-500">*</span>
                    </label>
                    <select
                      value={rmaModelId}
                      onChange={(e) => setRmaModelId(e.target.value)}
                      className="input-field text-xs font-semibold"
                      required={!rmaSerialInput.trim()}
                    >
                      <option value="">-- Select Cooler Model (or scan QR above) --</option>
                      {modelsCatalog
                        .filter((m) => m.manufacturing_plant !== 'F37')
                        .map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name} ({m.code})
                          </option>
                        ))}
                    </select>
                  </div>

                  <div>
                    <label className="label text-xs">
                      Stock Condition Bucket <span className="text-red-500">*</span>
                    </label>
                    <select
                      value={rmaBucket}
                      onChange={(e) => setRmaBucket(e.target.value)}
                      className="input-field text-xs font-bold"
                    >
                      <option value="repair">🟡 Repair Workshop Bucket (Does NOT add to good stock)</option>
                      <option value="damaged">🔴 Damaged / Scrap Hold (Does NOT add to good stock)</option>
                      <option value="resellable">🟢 Resellable Unopened Box (+1 to sellable stock)</option>
                    </select>
                  </div>

                  <div>
                    <label className="label text-xs">
                      Fault / Return Reason <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={rmaIssue}
                      onChange={(e) => setRmaIssue(e.target.value)}
                      placeholder="e.g., Motor jammed, Water pump fault, Transit body crack"
                      className="input-field text-xs"
                      required
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="label text-xs">Dealer / Party Name</label>
                      <input
                        type="text"
                        value={rmaPartyName}
                        onChange={(e) => setRmaPartyName(e.target.value)}
                        placeholder="Auto-fills from serial"
                        className="input-field text-xs"
                      />
                    </div>
                    <div>
                      <label className="label text-xs">Customer Name</label>
                      <input
                        type="text"
                        value={rmaCustomerName}
                        onChange={(e) => setRmaCustomerName(e.target.value)}
                        placeholder="Optional end buyer"
                        className="input-field text-xs"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="label text-xs">Phone</label>
                      <input
                        type="text"
                        value={rmaCustomerPhone}
                        onChange={(e) => setRmaCustomerPhone(e.target.value)}
                        placeholder="Customer/dealer mobile"
                        className="input-field text-xs"
                      />
                    </div>
                    <div>
                      <label className="label text-xs">Technician Notes</label>
                      <input
                        type="text"
                        value={rmaNotes}
                        onChange={(e) => setRmaNotes(e.target.value)}
                        placeholder="Optional action notes"
                        className="input-field text-xs"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={submittingRma}
                    className="btn-primary w-full py-2.5 text-xs font-bold"
                  >
                    {submittingRma ? 'Saving RMA Entry...' : '✅ Save Return & Update Bucket'}
                  </button>
                </form>
              </div>
            </div>

            {/* RIGHT: Bucket Inventory Breakdown + Claims Queue */}
            <div className="lg:col-span-7 space-y-6">
              {/* Holding Bucket Balances */}
              {(bucketsSummary.repair_models?.length > 0 || bucketsSummary.damaged_models?.length > 0) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="card border border-amber-200 bg-amber-50/40 space-y-2">
                    <h3 className="text-xs font-extrabold uppercase text-amber-900">
                      🔧 In Repair Bucket ({bucketsSummary.in_repair_count} pcs)
                    </h3>
                    {bucketsSummary.repair_models.length === 0 ? (
                      <p className="text-xs text-gray-500">Zero units awaiting repair</p>
                    ) : (
                      bucketsSummary.repair_models.map((rm) => (
                        <div key={`${rm.plant}_${rm.model_id}`} className="flex justify-between text-xs bg-white px-2.5 py-1.5 rounded-lg border border-amber-100">
                          <span className="font-semibold text-gray-800 truncate">{rm.model_code} ({rm.plant})</span>
                          <span className="font-mono font-bold text-amber-800">{rm.quantity} pcs</span>
                        </div>
                      ))
                    )}
                  </div>
                  <div className="card border border-rose-200 bg-rose-50/40 space-y-2">
                    <h3 className="text-xs font-extrabold uppercase text-rose-900">
                      🚨 Damaged Bucket ({bucketsSummary.damaged_count} pcs)
                    </h3>
                    {bucketsSummary.damaged_models.length === 0 ? (
                      <p className="text-xs text-gray-500">Zero damaged units</p>
                    ) : (
                      bucketsSummary.damaged_models.map((dm) => (
                        <div key={`${dm.plant}_${dm.model_id}`} className="flex justify-between text-xs bg-white px-2.5 py-1.5 rounded-lg border border-rose-100">
                          <span className="font-semibold text-gray-800 truncate">{dm.model_code} ({dm.plant})</span>
                          <span className="font-mono font-bold text-rose-800">{dm.quantity} pcs</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* Claims List */}
              <div className="card border border-gray-200 shadow-sm space-y-3">
                <div className="flex items-center justify-between border-b border-gray-100 pb-3">
                  <div>
                    <h2 className="text-base font-bold text-gray-900">Return &amp; Warranty Inspection Queue</h2>
                    <p className="text-xs text-gray-500">
                      Move repaired units to sellable stock or write off damaged units cleanly
                    </p>
                  </div>
                  <Link href="/dispatch/inward" className="text-xs font-bold text-primary-700 hover:underline">
                    Bulk Truck Return →
                  </Link>
                </div>

                {claims.length === 0 ? (
                  <div className="py-10 text-center text-xs text-gray-400">
                    No customer returns or warranty claims logged yet.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {claims.map((c) => (
                      <div key={c.id} className="p-3.5 rounded-xl border border-gray-200 bg-gray-50/60 space-y-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono font-bold text-primary-800 bg-white px-2 py-0.5 rounded border border-primary-200">
                              #{c.serial_number}
                            </span>
                            <span className="font-bold text-gray-900">{c.model_name || c.model_code}</span>
                            <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-800 text-[10px] font-bold">
                              {c.plant}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                c.warranty_status === 'in_warranty'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-gray-200 text-gray-700'
                              }`}
                            >
                              {c.warranty_status?.replace(/_/g, ' ')}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                c.resolution_bucket === 'repair'
                                  ? 'bg-amber-100 text-amber-900'
                                  : c.resolution_bucket === 'damaged' || c.resolution_bucket === 'scrapped'
                                  ? 'bg-rose-100 text-rose-800'
                                  : 'bg-emerald-100 text-emerald-800'
                              }`}
                            >
                              {c.resolution_bucket}
                            </span>
                          </div>
                        </div>

                        <div className="text-gray-700">
                          <strong>Issue:</strong> {c.issue_description}
                          {c.party_name ? ` • Party: ${c.party_name}` : ''}
                          {c.contractor_name ? ` • Built by: ${c.contractor_name}` : ''}
                          {c.produced_date ? ` (${c.produced_date})` : ''}
                        </div>

                        {(c.resolution_bucket === 'repair' || c.resolution_bucket === 'damaged') && (
                          <div className="flex flex-wrap gap-2 pt-1">
                            {c.resolution_bucket === 'repair' && (
                              <>
                                <button
                                  type="button"
                                  disabled={resolvingClaimId === c.id}
                                  onClick={() => handleResolveClaim(c.id, 'move_to_resellable')}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold"
                                >
                                  ✅ Repaired → Good Stock
                                </button>
                                <button
                                  type="button"
                                  disabled={resolvingClaimId === c.id}
                                  onClick={() => handleResolveClaim(c.id, 'move_to_damaged')}
                                  className="px-2.5 py-1 rounded-lg bg-rose-100 hover:bg-rose-200 text-rose-900 text-[11px] font-bold"
                                >
                                  🔴 Move to Damaged
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              disabled={resolvingClaimId === c.id}
                              onClick={() => handleResolveClaim(c.id, 'scrap')}
                              className="px-2.5 py-1 rounded-lg bg-gray-200 hover:bg-gray-300 text-gray-800 text-[11px] font-bold"
                            >
                              🗑️ Write Off / Scrap
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: SERVER-REGISTERED QR SERIAL BATCHES */}
        {activeTab === 'batches' && (
          <div className="card border border-gray-200 shadow-sm space-y-3">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div>
                <h2 className="text-base font-bold text-gray-900">🏷️ Server-Registered QR Print Batches</h2>
                <p className="text-xs text-gray-500">
                  Every TSC &amp; single QR batch printed is atomically reserved on the server to guarantee zero duplicates.
                </p>
              </div>
              <Link href="/models" className="btn-primary text-xs py-1.5 px-3">
                + Print New QR Batch →
              </Link>
            </div>

            {batches.length === 0 ? (
              <div className="py-10 text-center text-xs text-gray-400">
                No QR sticker batches registered yet after upgrade — print from Models page to log batches automatically.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full divide-y divide-gray-100 text-xs">
                  <thead>
                    <tr className="bg-gray-50 text-gray-500 uppercase text-[10px] font-bold">
                      <th className="px-3 py-2 text-left">Printed At</th>
                      <th className="px-3 py-2 text-left">Model</th>
                      <th className="px-3 py-2 text-left">Batch Token</th>
                      <th className="px-3 py-2 text-center">Serial Range</th>
                      <th className="px-3 py-2 text-right">Labels</th>
                      <th className="px-3 py-2 text-left">Plant / By</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 bg-white">
                    {batches.map((b) => (
                      <tr key={b.id} className="hover:bg-gray-50">
                        <td className="px-3 py-2 whitespace-nowrap text-gray-600">
                          {new Date(b.printed_at).toLocaleString('en-IN', {
                            timeZone: 'Asia/Kolkata',
                            day: '2-digit',
                            month: 'short',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-bold text-gray-900">{b.model_name}</div>
                          <div className="font-mono text-[10px] text-gray-500">{b.model_code}</div>
                        </td>
                        <td className="px-3 py-2 font-mono font-bold text-indigo-800">{b.batch_token}</td>
                        <td className="px-3 py-2 text-center font-mono">
                          #{String(b.start_seq).padStart(3, '0')} – #{String(b.end_seq).padStart(3, '0')}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-emerald-700">
                          {b.count} pcs
                        </td>
                        <td className="px-3 py-2 text-gray-600">
                          {b.plant} • {b.printed_by_name}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </AppShell>
  );
}

export default function WarrantyPage() {
  return (
    <Suspense fallback={<LoadingSpinner message="Loading Warranty & Serial Lifecycle..." size="lg" />}>
      <WarrantyLifecycleContent />
    </Suspense>
  );
}
