'use client';

import { useState, useMemo, useEffect, useRef } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { renderToStaticMarkup } from 'react-dom/server';
import { resolveModelBrandHeader, resolveModelBrandPrefix, normalizeBrandQrData } from '@/lib/plants';

const MAX_BATCH_QTY = 500;
const BRAND_CACHE_PREFIX = 'jospo_qr_brand_';

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function generateBatchToken(prevToken = '') {
  const now = new Date();
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

  let token = '';
  for (let attempt = 0; attempt < 6; attempt++) {
    let rand = '';
    for (let i = 0; i < 4; i++) {
      rand += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    token = `${yy}${mm}${dd}-${rand}`;
    if (token !== prevToken) break;
  }
  return token;
}

export default function BatchQRPrintModal({ model, onClose }) {
  const [quantity, setQuantity] = useState('20');
  const [batchToken, setBatchToken] = useState(() => generateBatchToken());
  const [startSeq, setStartSeq] = useState('1');
  const [brandHeader, setBrandHeader] = useState(() => resolveModelBrandHeader(model));
  const [autoAdvancedNotice, setAutoAdvancedNotice] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [printing, setPrinting] = useState(false);
  const qtyInputRef = useRef(null);

  useEffect(() => {
    let active = true;
    setBatchToken((prev) => generateBatchToken(prev));
    setStartSeq('1');
    setAutoAdvancedNotice('');
    let nextBrand = resolveModelBrandHeader(model);
    if (typeof window !== 'undefined' && model?.code) {
      try {
        const savedBrand = localStorage.getItem(`${BRAND_CACHE_PREFIX}${model.code}`);
        if (savedBrand && savedBrand.trim()) nextBrand = savedBrand.trim().toUpperCase();
        const savedSeq = parseInt(localStorage.getItem(`jospo_qr_seq_${model.code}`) || '0', 10);
        if (savedSeq >= 1) setStartSeq(String(savedSeq));
      } catch (e) {}
    }
    setBrandHeader(nextBrand);

    if (model?.id || model?.code) {
      const q = model?.id
        ? `model_id=${encodeURIComponent(model.id)}`
        : `model_code=${encodeURIComponent(model.code)}`;
      fetch(`/api/models/qr-sequence?${q}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!active || !data?.success || !data.next_seq) return;
          let localSeq = 1;
          try {
            if (model?.code) {
              localSeq = parseInt(localStorage.getItem(`jospo_qr_seq_${model.code}`) || '1', 10) || 1;
            }
          } catch {}
          setStartSeq(String(Math.max(Number(data.next_seq) || 1, localSeq)));
        })
        .catch(() => {});
    }

    const timer = setTimeout(() => {
      qtyInputRef.current?.focus();
      qtyInputRef.current?.select();
    }, 60);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [model?.id, model?.code, model?.name, model?.qr_data]);

  const parsedQty = useMemo(() => {
    const n = parseInt(quantity, 10);
    if (Number.isNaN(n) || n < 1) return 0;
    return Math.min(n, MAX_BATCH_QTY);
  }, [quantity]);

  const parsedStart = useMemo(() => {
    const n = parseInt(startSeq, 10);
    return Number.isNaN(n) || n < 1 ? 1 : n;
  }, [startSeq]);

  const effectiveBrandHeader = (brandHeader || '').trim().toUpperCase() || resolveModelBrandHeader(model);
  const effectiveBrandPrefix = resolveModelBrandPrefix({
    name: effectiveBrandHeader,
    code: '',
    qr_data: effectiveBrandHeader,
  });
  const modelBaseQr = (normalizeBrandQrData(model, effectiveBrandHeader) || model?.code || model?.name || 'MODEL')
    .trim()
    .replace(/\|/g, '-');
  const plantLabel = model?.manufacturing_plant || 'E41 G2';

  const buildSerial = (indexOffset, baseStart = parsedStart, tokenOverride = batchToken) => {
    const num = String(baseStart + indexOffset).padStart(3, '0');
    const cleanPrefix = String(tokenOverride || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
    return cleanPrefix ? `${cleanPrefix}-${num}` : num;
  };

  const payloadTag = effectiveBrandPrefix === 'JOSPO' ? 'JSP' : effectiveBrandPrefix;
  const buildPayload = (serial) => `${payloadTag}|${modelBaseQr}|${serial}`;

  const firstSerial = buildSerial(0);
  const lastSerial = buildSerial(Math.max(0, parsedQty - 1));
  const previewPayload = buildPayload(firstSerial);

  const handlePrintBatch = async (e) => {
    if (e) e.preventDefault();
    if (!model || parsedQty < 1 || printing) return;

    setPrinting(true);
    // Open popup synchronously on click to preserve browser user-gesture whitelist
    const printWindow = window.open('', '_blank', 'width=520,height=680');
    if (!printWindow) {
      alert('Please allow popups in your browser to print TSC stickers.');
      setPrinting(false);
      return;
    }

    printWindow.document.write(
      '<html><body style="font-family:sans-serif;padding:24px;text-align:center;"><h3>Allocating &amp; registering unique serial range...</h3></body></html>'
    );

    try {
      let allocStart = parsedStart;
      let allocEnd = parsedStart + parsedQty - 1;
      let allocNext = parsedStart + parsedQty;
      let allocToken = batchToken;
      let allocatedSerials = null;

      if (model?.id || model?.code) {
        const res = await fetch('/api/models/qr-sequence', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model_id: model?.id || null,
            model_code: model?.code || '',
            start_seq: parsedStart,
            count: parsedQty,
            batch_token: batchToken,
            brand_header: effectiveBrandHeader,
            mode: 'batch',
            plant: plantLabel,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data?.success) {
          throw new Error(data?.error || 'Could not reserve unique serial numbers on server.');
        }
        allocStart = Number(data.start_seq) || allocStart;
        allocEnd = Number(data.end_seq) || allocEnd;
        allocNext = Number(data.next_seq) || (allocEnd + 1);
        allocToken = data.batch_token || allocToken;
        if (Array.isArray(data.serials) && data.serials.length === parsedQty) {
          allocatedSerials = data.serials;
        }
      }

      const safeBrand = escapeHtml(effectiveBrandHeader);
      const safePlant = escapeHtml(plantLabel);
      const safeName = escapeHtml(model.name || model.code);
      const safeCode = escapeHtml(model.code || '');

      const stickerHtmlBlocks = [];
      for (let i = 0; i < parsedQty; i++) {
        const allocItem = allocatedSerials?.[i];
        const sn = allocItem?.serial_number || buildSerial(i, allocStart, allocToken);
        const payload = allocItem?.raw_qr || buildPayload(sn);
        const qrSvg = renderToStaticMarkup(
          <QRCodeSVG
            value={payload}
            size={150}
            level="M"
            includeMargin={false}
            bgColor="#FFFFFF"
            fgColor="#000000"
          />
        );

        stickerHtmlBlocks.push(`
          <div class="sticker">
            <div class="qr-col">
              ${qrSvg}
            </div>
            <div class="info-col">
              <div class="top-row">
                <span class="brand-tag">${safeBrand}</span>
                <span class="plant-tag">${safePlant}</span>
              </div>
              <div class="model-name">${safeName}</div>
              <div class="model-code">CODE: ${safeCode}</div>
              <div class="serial-box">SN: ${escapeHtml(sn)}</div>
              <div class="raw-payload">${escapeHtml(payload)}</div>
            </div>
          </div>
        `);
      }

      printWindow.document.open();
      printWindow.document.write(`
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="utf-8" />
            <title>TSC 100x50mm Labels - ${safeCode} (${parsedQty} pcs)</title>
            <style>
              @page {
                size: 100mm 50mm;
                margin: 0;
              }
              * {
                box-sizing: border-box;
                margin: 0;
                padding: 0;
              }
              html, body {
                width: 100mm;
                background: #ffffff;
                color: #000000;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
                -webkit-print-color-adjust: exact;
                print-color-adjust: exact;
              }
              .sticker {
                width: 100mm;
                height: 50mm;
                padding: 3mm 3.5mm;
                display: flex;
                flex-direction: row;
                align-items: center;
                gap: 3mm;
                background: #ffffff;
                overflow: hidden;
                page-break-after: always;
                break-after: page;
              }
              .sticker:last-child {
                page-break-after: auto;
                break-after: auto;
              }
              .qr-col {
                width: 40mm;
                height: 40mm;
                flex-shrink: 0;
                display: flex;
                align-items: center;
                justify-content: center;
              }
              .qr-col svg {
                width: 39mm;
                height: 39mm;
                display: block;
              }
              .info-col {
                flex: 1;
                min-width: 0;
                height: 43mm;
                border-left: 0.45mm solid #000000;
                padding-left: 3mm;
                display: flex;
                flex-direction: column;
                justify-content: space-between;
              }
              .top-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 1.5mm;
                border-bottom: 0.35mm solid #000000;
                padding-bottom: 1mm;
              }
              .brand-tag {
                font-size: 7.5pt;
                font-weight: 900;
                letter-spacing: 0.4px;
                text-transform: uppercase;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
              }
              .plant-tag {
                font-size: 6.5pt;
                font-weight: 800;
                background: #000000;
                color: #ffffff;
                padding: 0.4mm 1.5mm;
                border-radius: 0.8mm;
                white-space: nowrap;
              }
              .model-name {
                font-size: 11.5pt;
                font-weight: 900;
                line-height: 1.15;
                text-transform: uppercase;
                color: #000000;
                display: -webkit-box;
                -webkit-line-clamp: 2;
                -webkit-box-orient: vertical;
                overflow: hidden;
                word-break: break-word;
              }
              .model-code {
                font-size: 7.5pt;
                font-weight: 700;
                font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
                color: #111111;
              }
              .serial-box {
                font-size: 9.5pt;
                font-weight: 900;
                font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
                border: 0.45mm solid #000000;
                padding: 0.9mm 1.8mm;
                border-radius: 1mm;
                text-align: center;
                letter-spacing: 0.3px;
                background: #ffffff;
                color: #000000;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
              }
              .raw-payload {
                font-size: 6pt;
                font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
                font-weight: 600;
                color: #222222;
                word-break: break-all;
                line-height: 1.15;
              }
            </style>
          </head>
          <body>
            ${stickerHtmlBlocks.join('')}
            <script>
              window.onload = function() {
                window.focus();
                setTimeout(function() {
                  window.print();
                }, 250);
              };
            </script>
          </body>
        </html>
      `);
      printWindow.document.close();

      // Automatically rotate batch token & sync server-allocated next sequence
      const nextToken = generateBatchToken(allocToken);
      setBatchToken(nextToken);
      setStartSeq(String(allocNext));
      try {
        if (model?.code) localStorage.setItem(`jospo_qr_seq_${model.code}`, String(allocNext));
      } catch {}
      setAutoAdvancedNotice(
        `✓ Registered & Printed ${parsedQty} labels (#${allocStart}–#${allocEnd}) in Serial Registry! Next Batch: ${nextToken} starting at #${allocNext}`
      );
    } catch (err) {
      console.error('Batch print error:', err);
      printWindow.close();
      alert(err?.message || 'Failed to allocate unique serials for TSC print labels.');
    } finally {
      setPrinting(false);
    }
  };

  if (!model) return null;

  return (
    <div
      className="fixed inset-0 z-50 overflow-y-auto bg-gray-900/60 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="batch-qr-print-title"
    >
      <div
        className="bg-white rounded-2xl shadow-2xl border border-gray-200 max-w-lg w-full p-6 relative animate-in fade-in zoom-in-95 duration-200 space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 text-gray-400 hover:text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-full p-1.5 transition-colors"
          aria-label="Close modal"
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>

        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="inline-flex items-center px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-full">
              TSC Thermal • 100×50 mm
            </span>
            <span className="inline-flex items-center px-2 py-0.5 text-[11px] font-bold text-gray-700 bg-gray-100 rounded-full">
              {plantLabel}
            </span>
          </div>
          <h3 id="batch-qr-print-title" className="text-xl font-extrabold text-gray-900">
            Print Unique QR Stickers
          </h3>
          <p className="text-xs text-gray-500 mt-0.5">
            Model: <span className="font-bold text-gray-800">{model.name}</span> ({model.code})
          </p>
        </div>

        <form onSubmit={handlePrintBatch} className="space-y-4">
          {/* Quantity Input */}
          <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <label htmlFor="tsc-qty-input" className="text-sm font-bold text-gray-800">
                Kitne QR Stickers print karne hain?
              </label>
              <span className="text-[11px] font-semibold text-gray-500">Max {MAX_BATCH_QTY} per batch</span>
            </div>

            <div className="flex items-center gap-2">
              <input
                ref={qtyInputRef}
                id="tsc-qty-input"
                type="number"
                min={1}
                max={MAX_BATCH_QTY}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                placeholder="20"
                className="input-field text-lg font-extrabold font-mono text-center w-32"
                required
              />
              <div className="flex flex-wrap gap-1.5 flex-1">
                {[10, 20, 50, 100].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setQuantity(String(preset))}
                    className={`px-3 py-2 rounded-lg text-xs font-bold border transition-colors ${
                      parsedQty === preset
                        ? 'bg-gray-900 text-white border-gray-900'
                        : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-100'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            {/* Unique Serial Range Info */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-gray-200 text-xs">
              <div>
                <span className="text-gray-500 font-medium">Unique Codes: </span>
                <span className="font-mono font-bold text-gray-900">
                  {parsedQty > 0 ? `${firstSerial} → ${lastSerial}` : '—'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  const next = generateBatchToken(batchToken);
                  setBatchToken(next);
                  setAutoAdvancedNotice('');
                }}
                className="text-primary-700 hover:text-primary-900 font-bold underline"
              >
                New Unique Batch ID
              </button>
            </div>

            {autoAdvancedNotice && (
              <div className="px-3 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-bold">
                {autoAdvancedNotice}
              </div>
            )}

            {/* Brand Name on Sticker (Auto-detected, editable) */}
            <div className="flex items-center gap-2 pt-1">
              <label className="text-[11px] font-bold text-gray-600 whitespace-nowrap">
                Brand Name:
              </label>
              <input
                type="text"
                value={brandHeader}
                onChange={(e) => {
                  const val = e.target.value.toUpperCase();
                  setBrandHeader(val);
                  if (typeof window !== 'undefined' && model?.code) {
                    try {
                      if (val.trim()) {
                        localStorage.setItem(`${BRAND_CACHE_PREFIX}${model.code}`, val.trim());
                      } else {
                        localStorage.removeItem(`${BRAND_CACHE_PREFIX}${model.code}`);
                      }
                    } catch (err) {}
                  }
                }}
                className="input-field text-xs font-bold py-1 flex-1 uppercase"
                placeholder={resolveModelBrandHeader(model)}
              />
            </div>

            {/* Optional Advanced Batch Prefix / Start */}
            <div>
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="text-[11px] font-semibold text-gray-500 hover:text-gray-800"
              >
                {showAdvanced ? '▾ Hide Batch Options' : '▸ Customize Batch Prefix / Start Number'}
              </button>
              {showAdvanced && (
                <div className="grid grid-cols-2 gap-2 mt-2">
                  <div>
                    <label className="block text-[11px] font-bold text-gray-600 mb-1">Batch Prefix</label>
                    <input
                      type="text"
                      value={batchToken}
                      onChange={(e) => setBatchToken(e.target.value.toUpperCase())}
                      className="input-field text-xs font-mono py-1.5"
                      placeholder="261206-ABCD"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-gray-600 mb-1">Start Sequence #</label>
                    <input
                      type="number"
                      min={1}
                      value={startSeq}
                      onChange={(e) => setStartSeq(e.target.value)}
                      className="input-field text-xs font-mono py-1.5"
                      placeholder="1"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 100x50mm Live Sticker Preview */}
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-gray-500 mb-1.5">
              Sticker #1 Preview (100×50 mm ratio)
            </div>
            <div
              className="mx-auto bg-white border-2 border-black rounded-lg p-3 flex items-center gap-3 shadow-sm"
              style={{ maxWidth: '380px', aspectRatio: '2 / 1' }}
            >
              <div className="flex-shrink-0 flex items-center justify-center bg-white">
                <QRCodeSVG
                  value={previewPayload}
                  size={112}
                  level="M"
                  includeMargin={false}
                  bgColor="#FFFFFF"
                  fgColor="#000000"
                />
              </div>
              <div className="flex-1 min-w-0 h-full border-l-2 border-black pl-3 flex flex-col justify-between py-0.5">
                <div className="flex items-center justify-between gap-1 border-b border-black pb-1">
                  <span className="text-[10px] font-black tracking-wide uppercase truncate text-black">
                    {effectiveBrandHeader}
                  </span>
                  <span className="text-[9px] font-bold bg-black text-white px-1.5 py-0.5 rounded shrink-0">
                    {plantLabel}
                  </span>
                </div>
                <div className="text-sm font-black uppercase leading-tight text-black line-clamp-2">
                  {model.name}
                </div>
                <div className="text-[10px] font-mono font-bold text-gray-800">
                  CODE: {model.code}
                </div>
                <div className="text-xs font-mono font-black border-2 border-black rounded px-1.5 py-0.5 text-center text-black truncate">
                  SN: {firstSerial}
                </div>
                <div className="text-[9px] font-mono text-gray-600 truncate" title={previewPayload}>
                  {previewPayload}
                </div>
              </div>
            </div>
          </div>

          {/* Actions */}
          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-gray-100">
            <button type="button" onClick={onClose} className="btn-secondary text-xs py-2.5 px-4">
              Cancel
            </button>
            <button
              type="submit"
              disabled={printing || parsedQty < 1}
              className="btn-primary text-xs py-2.5 px-5 bg-black hover:bg-gray-800 text-white font-bold inline-flex items-center gap-2 disabled:opacity-50"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4H7v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z"
                />
              </svg>
              <span>
                {printing
                  ? 'Preparing...'
                  : `Print ${parsedQty || 0} Unique QR${parsedQty === 1 ? '' : 's'} (100×50mm)`}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
