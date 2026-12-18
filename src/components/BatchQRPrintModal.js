'use client';

import { useState, useMemo, useEffect, useRef } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { renderToStaticMarkup } from 'react-dom/server';
import { resolveModelBrandHeader, resolveModelBrandPrefix, normalizeBrandQrData } from '@/lib/plants';

const MAX_BATCH_QTY = 500;
const BRAND_CACHE_PREFIX = 'jospo_qr_brand_';
const ROLL_CONFIG_KEY = 'jospo_tsc_50x25_config_v2';

const DEFAULT_ROLL_CONFIG = {
  rollCols: 1, // 1 = 1-UP, 2 = 2-UP (2 stickers side-by-side)
  centerGapMm: 2,
  offsetXMm: 0,
  offsetYMm: 0,
  scalePct: 100,
  rotationDeg: 90, // Default 90deg -> @page 25x50mm portrait prevents Chrome/TSC driver sideways alignment issues
};

function clampNumber(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeRotationDeg(val) {
  const n = Number(val);
  if (n === 0 || n === -90 || n === 90) return n;
  return 90;
}

function normalizeRollConfig(raw) {
  const cfg = raw && typeof raw === 'object' ? raw : {};
  return {
    rollCols: Number(cfg.rollCols) === 2 ? 2 : 1,
    centerGapMm: clampNumber(cfg.centerGapMm, 0, 15, 2),
    offsetXMm: clampNumber(cfg.offsetXMm, -10, 10, 0),
    offsetYMm: clampNumber(cfg.offsetYMm, -8, 8, 0),
    scalePct: clampNumber(cfg.scalePct, 75, 110, 100),
    rotationDeg: normalizeRotationDeg(cfg.rotationDeg),
  };
}

/**
 * Computes physical slot, safe printable card, and @page dimensions for 50x25mm TSC thermal rolls.
 * Uses positive top-left origin for 90deg/-90deg rotations and a 0.8-1.0mm page-height buffer
 * so Chromium never overflows onto blank labels or clips negative coordinates.
 */
function computeRollMetrics(rawConfig) {
  const cfg = normalizeRollConfig(rawConfig);
  const isRotated = cfg.rotationDeg === 90 || cfg.rotationDeg === -90;
  const cardW = 46.4;
  const cardH = 21.6;
  const slotW = isRotated ? 25 : 50;
  const slotH = isRotated ? 49 : 24.2;
  const pageW = cfg.rollCols === 2 ? Number((slotW * 2 + cfg.centerGapMm).toFixed(2)) : slotW;
  const pageH = isRotated ? 50 : 25;
  const scaleFactor = Number((cfg.scalePct / 100).toFixed(3));
  const scaledW = cardW * scaleFactor;
  const scaledH = cardH * scaleFactor;

  let stickerLeftMm;
  let stickerTopMm;
  const transformParts = [];

  if (cfg.rotationDeg === 90) {
    stickerLeftMm = Number(((slotW + scaledH) / 2 + cfg.offsetXMm).toFixed(2));
    stickerTopMm = Number(((slotH - scaledW) / 2 + cfg.offsetYMm).toFixed(2));
    transformParts.push('rotate(90deg)');
  } else if (cfg.rotationDeg === -90) {
    stickerLeftMm = Number(((slotW - scaledH) / 2 + cfg.offsetXMm).toFixed(2));
    stickerTopMm = Number(((slotH + scaledW) / 2 + cfg.offsetYMm).toFixed(2));
    transformParts.push('rotate(-90deg)');
  } else {
    stickerLeftMm = Number(((slotW - scaledW) / 2 + cfg.offsetXMm).toFixed(2));
    stickerTopMm = Number(((slotH - scaledH) / 2 + cfg.offsetYMm).toFixed(2));
  }

  if (scaleFactor !== 1) transformParts.push(`scale(${scaleFactor})`);

  return {
    ...cfg,
    isRotated,
    cardW,
    cardH,
    slotW,
    slotH,
    pageW,
    pageH,
    stickerLeftMm,
    stickerTopMm,
    transformCss: transformParts.join(' '),
    rollSummary: `${cfg.rollCols === 2 ? '2-UP ' : ''}${pageW}x${pageH}mm`,
  };
}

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
  const [showRollAlign, setShowRollAlign] = useState(false);
  const [rollConfig, setRollConfig] = useState(DEFAULT_ROLL_CONFIG);
  const [printing, setPrinting] = useState(false);
  const qtyInputRef = useRef(null);

  useEffect(() => {
    try {
      const savedRoll = localStorage.getItem(ROLL_CONFIG_KEY);
      if (savedRoll) {
        setRollConfig(normalizeRollConfig(JSON.parse(savedRoll)));
      }
    } catch {}
  }, []);

  const updateRollConfig = (patch) => {
    setRollConfig((prev) => {
      const next = normalizeRollConfig({ ...prev, ...patch });
      try {
        localStorage.setItem(ROLL_CONFIG_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  };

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

  const buildSerial = (indexOffset) => {
    const num = String(parsedStart + indexOffset).padStart(3, '0');
    const cleanPrefix = batchToken.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
    return cleanPrefix ? `${cleanPrefix}-${num}` : num;
  };

  const payloadTag = effectiveBrandPrefix === 'JOSPO' ? 'JSP' : effectiveBrandPrefix;
  const buildPayload = (serial) => `${payloadTag}|${modelBaseQr}|${serial}`;

  const firstSerial = buildSerial(0);
  const lastSerial = buildSerial(Math.max(0, parsedQty - 1));
  const previewPayload = buildPayload(firstSerial);
  const rollMetrics = useMemo(() => computeRollMetrics(rollConfig), [rollConfig]);

  const handlePrintBatch = (e) => {
    if (e) e.preventDefault();
    if (!model || parsedQty < 1) return;

    setPrinting(true);
    try {
      const printWindow = window.open('', '_blank', 'width=520,height=680');
      if (!printWindow) {
        alert('Please allow popups in your browser to print TSC stickers.');
        setPrinting(false);
        return;
      }

      const safeBrand = escapeHtml(effectiveBrandHeader);
      const safePlant = escapeHtml(plantLabel);
      const safeName = escapeHtml(model.name || model.code);
      const safeCode = escapeHtml(model.code || '');

      const {
        rollCols,
        centerGapMm,
        cardW: CARD_W,
        cardH: CARD_H,
        slotW,
        slotH,
        pageW,
        pageH,
        stickerLeftMm,
        stickerTopMm,
        transformCss,
        rollSummary,
      } = rollMetrics;

      const singleStickerSlots = [];
      for (let i = 0; i < parsedQty; i++) {
        const sn = buildSerial(i);
        const payload = buildPayload(sn);
        const qrSvg = renderToStaticMarkup(
          <QRCodeSVG
            value={payload}
            size={110}
            level="M"
            includeMargin={false}
            bgColor="#FFFFFF"
            fgColor="#000000"
          />
        );

        singleStickerSlots.push(
          `<div class="label-slot"><div class="sticker"><div class="qr-col">${qrSvg}</div><div class="info-col"><div class="top-row"><span class="brand-tag">${safeBrand}</span><span class="plant-tag">${safePlant}</span></div><div class="model-block"><div class="model-name">${safeName}</div><div class="model-code">CODE: ${safeCode}</div></div><div class="serial-block"><div class="serial-box">SN: ${escapeHtml(sn)}</div><div class="raw-payload">${escapeHtml(payload)}</div></div></div></div></div>`
        );
      }

      const rowBlocks = [];
      for (let i = 0; i < singleStickerSlots.length; i += rollCols) {
        const rowSlots = singleStickerSlots.slice(i, i + rollCols).join('');
        rowBlocks.push(`<div class="label-row">${rowSlots}</div>`);
      }

      printWindow.document.write(`
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="utf-8" />
            <title>TSC ${rollSummary} Labels - ${safeCode} (${parsedQty} pcs)</title>
            <style>
              @page {
                size: ${pageW}mm ${pageH}mm;
                margin: 0 !important;
              }
              * {
                box-sizing: border-box;
                margin: 0;
                padding: 0;
              }
              html, body {
                background: #ffffff;
                color: #000000;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
                -webkit-print-color-adjust: exact;
                print-color-adjust: exact;
              }
              .label-row {
                width: ${pageW}mm;
                height: ${slotH}mm;
                display: flex;
                flex-direction: row;
                align-items: flex-start;
                justify-content: flex-start;
                gap: ${rollCols === 2 ? centerGapMm : 0}mm;
                overflow: hidden;
              }
              .label-slot {
                position: relative;
                width: ${slotW}mm;
                height: ${slotH}mm;
                flex-shrink: 0;
                overflow: hidden;
              }
              .sticker {
                position: absolute;
                left: ${stickerLeftMm}mm;
                top: ${stickerTopMm}mm;
                width: ${CARD_W}mm;
                height: ${CARD_H}mm;
                transform-origin: top left;
                ${transformCss ? `transform: ${transformCss};` : ''}
                padding: 0.9mm 1.1mm;
                display: flex;
                flex-direction: row;
                align-items: center;
                justify-content: flex-start;
                gap: 1.5mm;
                background: #ffffff;
                overflow: hidden;
              }
              .qr-col {
                width: 18mm;
                height: 18mm;
                flex-shrink: 0;
                display: flex;
                align-items: center;
                justify-content: center;
              }
              .qr-col svg {
                width: 17.6mm;
                height: 17.6mm;
                display: block;
              }
              .info-col {
                flex: 1;
                min-width: 0;
                height: 19.6mm;
                display: flex;
                flex-direction: column;
                justify-content: space-between;
                overflow: hidden;
              }
              .top-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 0.8mm;
                border-bottom: 0.28mm solid #000000;
                padding-bottom: 0.45mm;
              }
              .brand-tag {
                font-size: 4.6pt;
                font-weight: 900;
                letter-spacing: 0.15px;
                text-transform: uppercase;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
              }
              .plant-tag {
                font-size: 4.1pt;
                font-weight: 800;
                background: #000000;
                color: #ffffff;
                padding: 0.2mm 0.8mm;
                border-radius: 0.55mm;
                white-space: nowrap;
                flex-shrink: 0;
              }
              .model-block {
                display: flex;
                flex-direction: column;
                gap: 0.4mm;
              }
              .model-name {
                font-size: 6.2pt;
                font-weight: 900;
                line-height: 1.08;
                text-transform: uppercase;
                color: #000000;
                display: -webkit-box;
                -webkit-line-clamp: 2;
                -webkit-box-orient: vertical;
                overflow: hidden;
                word-break: break-word;
              }
              .model-code {
                font-size: 4.6pt;
                font-weight: 700;
                font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
                color: #111111;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
              }
              .serial-block {
                display: flex;
                flex-direction: column;
                gap: 0.35mm;
              }
              .serial-box {
                font-size: 5.3pt;
                font-weight: 900;
                font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
                border: 0.3mm solid #000000;
                padding: 0.35mm 0.6mm;
                border-radius: 0.6mm;
                text-align: center;
                letter-spacing: 0.1px;
                background: #ffffff;
                color: #000000;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
              }
              .raw-payload {
                font-size: 3.8pt;
                font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
                font-weight: 600;
                color: #222222;
                text-align: center;
                word-break: break-all;
                line-height: 1.1;
                display: -webkit-box;
                -webkit-line-clamp: 2;
                -webkit-box-orient: vertical;
                overflow: hidden;
              }
              @media screen {
                body {
                  background: #f3f4f6;
                  padding: 12px;
                  display: flex;
                  flex-direction: column;
                  align-items: center;
                  gap: 10px;
                }
                .no-print {
                  width: 100%;
                  max-width: 480px;
                  background: #ffffff;
                  border: 1px solid #d1d5db;
                  border-radius: 8px;
                  padding: 10px 12px;
                  font-size: 12px;
                  line-height: 1.4;
                  display: flex;
                  align-items: center;
                  justify-content: space-between;
                  gap: 8px;
                  box-shadow: 0 1px 2px rgba(0,0,0,0.05);
                }
                .no-print-title {
                  font-weight: 800;
                  color: #111827;
                }
                .no-print-sub {
                  font-size: 11px;
                  color: #4b5563;
                  margin-top: 2px;
                }
                .no-print-btn {
                  background: #111827;
                  color: #ffffff;
                  border: none;
                  border-radius: 6px;
                  padding: 7px 12px;
                  font-size: 12px;
                  font-weight: 700;
                  cursor: pointer;
                  white-space: nowrap;
                }
                .print-sheet {
                  display: flex;
                  flex-direction: column;
                  align-items: center;
                  gap: 8px;
                }
                .label-slot {
                  background: #ffffff;
                  border: 0.3mm dashed #9ca3af;
                  border-radius: 1.2mm;
                  box-shadow: 0 1px 3px rgba(0,0,0,0.08);
                }
              }
              @media print {
                .no-print {
                  display: none !important;
                }
                html, body {
                  width: ${pageW}mm !important;
                  margin: 0 !important;
                  padding: 0 !important;
                  font-size: 0 !important;
                  line-height: 0 !important;
                  background: #ffffff !important;
                  display: block !important;
                }
                .print-sheet {
                  display: block !important;
                  width: ${pageW}mm !important;
                  margin: 0 !important;
                  padding: 0 !important;
                }
                .label-row {
                  width: ${pageW}mm !important;
                  height: ${slotH}mm !important;
                  margin: 0 !important;
                  padding: 0 !important;
                  display: flex !important;
                  flex-direction: row !important;
                  overflow: hidden !important;
                  page-break-inside: avoid !important;
                  break-inside: avoid !important;
                  page-break-after: always !important;
                  break-after: page !important;
                }
                .label-row:last-child {
                  page-break-after: auto !important;
                  break-after: auto !important;
                }
                .label-slot {
                  border: none !important;
                  box-shadow: none !important;
                  border-radius: 0 !important;
                }
              }
            </style>
          </head>
          <body>
            <div class="no-print">
              <div>
                <div class="no-print-title">TSC Roll Ready • ${parsedQty} stickers (${rollSummary})</div>
                <div class="no-print-sub">Dialog: Paper <b>${pageW}×${pageH}mm</b> • Margins <b>None</b> • Scale <b>100%</b> • Headers <b>Off</b></div>
              </div>
              <button type="button" class="no-print-btn" onclick="window.print()">Print Now</button>
            </div>
            <div class="print-sheet">${rowBlocks.join('')}</div>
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

      // Automatically advance sequence across all devices + rotate batch token immediately after printing
      const nextToken = generateBatchToken(batchToken);
      const localNextSeq = parsedStart + parsedQty;
      setBatchToken(nextToken);
      setStartSeq(String(localNextSeq));
      try {
        if (model?.code) localStorage.setItem(`jospo_qr_seq_${model.code}`, String(localNextSeq));
      } catch {}
      setAutoAdvancedNotice(`✓ Printed ${parsedQty} labels (#${parsedStart}–#${localNextSeq - 1})! Next Batch: ${nextToken} starting at #${localNextSeq}`);
      if (model?.id || model?.code) {
        fetch('/api/models/qr-sequence', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model_id: model?.id || null,
            model_code: model?.code || '',
            start_seq: parsedStart,
            count: parsedQty,
          }),
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            if (data?.success && data.next_seq > localNextSeq) {
              setStartSeq(String(data.next_seq));
              try {
                if (model?.code) localStorage.setItem(`jospo_qr_seq_${model.code}`, String(data.next_seq));
              } catch {}
            }
          })
          .catch(() => {});
      }
    } catch (err) {
      console.error('Batch print error:', err);
      alert('Failed to prepare TSC print labels.');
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
        className="bg-white rounded-2xl shadow-2xl border border-gray-200 max-w-lg w-full max-h-[92vh] overflow-y-auto p-6 relative animate-in fade-in zoom-in-95 duration-200 space-y-5"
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
              TSC Thermal • 50×25 mm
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

            {/* Optional Advanced Batch Prefix / Start + Sticker Roll Alignment */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="text-[11px] font-semibold text-gray-500 hover:text-gray-800"
                >
                  {showAdvanced ? '▾ Hide Batch Options' : '▸ Customize Batch Prefix / Start Number'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowRollAlign((v) => !v)}
                  className="text-[11px] font-bold text-emerald-700 hover:text-emerald-900"
                >
                  {showRollAlign
                    ? '▾ Hide Roll Alignment'
                    : `▸ Roll Alignment (${rollMetrics.rollCols === 2 ? '2-UP' : '1-UP'} • ${rollMetrics.rotationDeg}°${
                        rollMetrics.offsetXMm || rollMetrics.offsetYMm || rollMetrics.scalePct !== 100 ? ' • Offset' : ''
                      })`}
                </button>
              </div>

              {showAdvanced && (
                <div className="grid grid-cols-2 gap-2 pt-1">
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

              {showRollAlign && (
                <div className="bg-white border border-gray-200 rounded-lg p-3 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-gray-700 text-[11px]">TSC 50×25mm Roll Format:</span>
                    <div className="inline-flex rounded-lg border border-gray-300 overflow-hidden">
                      <button
                        type="button"
                        onClick={() => updateRollConfig({ rollCols: 1 })}
                        className={`px-2.5 py-1 text-[11px] font-bold ${
                          rollConfig.rollCols === 1 ? 'bg-gray-900 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'
                        }`}
                      >
                        1 Sticker / Row (50×25)
                      </button>
                      <button
                        type="button"
                        onClick={() => updateRollConfig({ rollCols: 2 })}
                        className={`px-2.5 py-1 text-[11px] font-bold border-l border-gray-300 ${
                          rollConfig.rollCols === 2 ? 'bg-gray-900 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'
                        }`}
                      >
                        2 Stickers / Row (2-UP)
                      </button>
                    </div>
                  </div>

                  <div className={`grid gap-2 ${rollConfig.rollCols === 2 ? 'grid-cols-4' : 'grid-cols-3'}`}>
                    <div>
                      <label className="block text-[10px] font-bold text-gray-600 mb-0.5">Left/Right (mm)</label>
                      <input
                        type="number"
                        step="0.5"
                        min={-10}
                        max={10}
                        value={rollConfig.offsetXMm}
                        onChange={(e) => updateRollConfig({ offsetXMm: e.target.value === '' ? 0 : e.target.value })}
                        className="input-field text-xs font-mono py-1 px-2"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-gray-600 mb-0.5">Up/Down (mm)</label>
                      <input
                        type="number"
                        step="0.5"
                        min={-8}
                        max={8}
                        value={rollConfig.offsetYMm}
                        onChange={(e) => updateRollConfig({ offsetYMm: e.target.value === '' ? 0 : e.target.value })}
                        className="input-field text-xs font-mono py-1 px-2"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-gray-600 mb-0.5">Scale (%)</label>
                      <input
                        type="number"
                        step="2"
                        min={75}
                        max={110}
                        value={rollConfig.scalePct}
                        onChange={(e) => updateRollConfig({ scalePct: e.target.value === '' ? 100 : e.target.value })}
                        className="input-field text-xs font-mono py-1 px-2"
                      />
                    </div>
                    {rollConfig.rollCols === 2 && (
                      <div>
                        <label className="block text-[10px] font-bold text-gray-600 mb-0.5">Center Gap (mm)</label>
                        <input
                          type="number"
                          step="0.5"
                          min={0}
                          max={15}
                          value={rollConfig.centerGapMm}
                          onChange={(e) => updateRollConfig({ centerGapMm: e.target.value === '' ? 2 : e.target.value })}
                          className="input-field text-xs font-mono py-1 px-2"
                        />
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="text-[11px] font-semibold text-gray-700">
                      Orientation: <b className="text-gray-900">{rollMetrics.rotationDeg}°</b> ({rollMetrics.pageW}×{rollMetrics.pageH}mm)
                    </span>
                    <button
                      type="button"
                      onClick={() => updateRollConfig(DEFAULT_ROLL_CONFIG)}
                      className="text-[11px] font-bold text-gray-500 hover:text-gray-900 underline"
                    >
                      Reset
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 50x25mm Live Sticker Preview */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-gray-500">
                Preview ({rollMetrics.pageW}×{rollMetrics.pageH} mm{rollMetrics.rollCols === 2 ? ' • 2-UP' : ''})
              </span>
              <div className="inline-flex rounded-lg border border-gray-300 overflow-hidden bg-white">
                {[
                  { deg: 90, label: '↻ 90°' },
                  { deg: -90, label: '↺ -90°' },
                  { deg: 0, label: '0° Flat' },
                ].map((opt, idx) => (
                  <button
                    key={opt.deg}
                    type="button"
                    onClick={() => updateRollConfig({ rotationDeg: opt.deg })}
                    className={`px-2 py-0.5 text-[10px] font-bold transition-colors ${idx > 0 ? 'border-l border-gray-300' : ''} ${
                      rollMetrics.rotationDeg === opt.deg
                        ? 'bg-gray-900 text-white'
                        : 'bg-white text-gray-700 hover:bg-gray-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div
              className="mx-auto bg-white border-2 border-black rounded-lg relative shadow-sm overflow-hidden"
              style={
                rollMetrics.isRotated
                  ? { width: '160px', height: '320px' }
                  : { width: '320px', maxWidth: '100%', height: '160px' }
              }
            >
              <div
                className="p-2.5 flex flex-row items-center gap-2.5 bg-white"
                style={
                  rollMetrics.isRotated
                    ? {
                        position: 'absolute',
                        width: '312px',
                        height: '148px',
                        left: rollMetrics.rotationDeg === 90 ? '154px' : '6px',
                        top: rollMetrics.rotationDeg === 90 ? '4px' : '316px',
                        transformOrigin: 'top left',
                        transform: `rotate(${rollMetrics.rotationDeg}deg)`,
                      }
                    : { width: '100%', height: '100%' }
                }
              >
                <div className="shrink-0 flex items-center justify-center bg-white">
                  <QRCodeSVG
                    value={previewPayload}
                    size={114}
                    level="M"
                    includeMargin={false}
                    bgColor="#FFFFFF"
                    fgColor="#000000"
                  />
                </div>

                <div className="flex-1 min-w-0 h-full flex flex-col justify-between py-0.5">
                  <div className="flex items-center justify-between gap-1 border-b border-black pb-0.5">
                    <span className="text-[8px] font-black tracking-wide uppercase truncate text-black">
                      {effectiveBrandHeader}
                    </span>
                    <span className="text-[7px] font-bold bg-black text-white px-1 py-0.5 rounded shrink-0">
                      {plantLabel}
                    </span>
                  </div>

                  <div className="space-y-0.5">
                    <div className="text-[10.5px] font-black uppercase leading-tight text-black line-clamp-2">
                      {model.name}
                    </div>
                    <div className="text-[8px] font-mono font-bold text-gray-800 truncate">
                      CODE: {model.code}
                    </div>
                  </div>

                  <div className="space-y-0.5">
                    <div className="text-[9px] font-mono font-black border border-black rounded px-1 py-0.5 text-center text-black truncate">
                      SN: {firstSerial}
                    </div>
                    <div className="text-[6.5px] font-mono text-gray-600 text-center break-all leading-tight line-clamp-2" title={previewPayload}>
                      {previewPayload}
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <p className="text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 mt-2 text-center font-medium">
              Print Dialog me: <b>Paper Size = {rollMetrics.pageW}×{rollMetrics.pageH} mm</b>, <b>Margins = None</b>, <b>Scale = 100%</b>, aur <b>Headers/Footers = Off</b> rakhein.
            </p>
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
                  : `Print ${parsedQty || 0} Unique QR${parsedQty === 1 ? '' : 's'} (50×25mm)`}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
