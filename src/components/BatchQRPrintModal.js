'use client';

import { useState, useMemo, useEffect, useRef } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { renderToStaticMarkup } from 'react-dom/server';
import { resolveModelBrandHeader, resolveModelBrandPrefix, normalizeBrandQrData } from '@/lib/plants';
import { buildBatchStickerPdf } from '@/lib/stickerPdf';

const MAX_BATCH_QTY = 500;
const BRAND_CACHE_PREFIX = 'jospo_qr_brand_';
const ROLL_CONFIG_KEY = 'jospo_tsc_25x50_config_v2';

const DEFAULT_ROLL_CONFIG = {
  rollCols: 1, // 1 = 1-UP (25x50mm), 2 = 2-UP (2 stickers side-by-side)
  centerGapMm: 2,
  offsetXMm: 0,
  offsetYMm: 0,
  scalePct: 100,
  rotationDeg: 90, // Default 90deg rotated wide layout fitted inside fixed 25x50mm paper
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
 * Keeps physical roll paper locked to 25x50mm (or 2-UP width x 50mm) regardless of rotation.
 * When rotated (90/-90), fits a wide 46.8x22.0mm horizontal sticker cleanly inside the 25x50mm sheet.
 */
function computeRollMetrics(rawConfig) {
  const cfg = normalizeRollConfig(rawConfig);
  const isRotated = cfg.rotationDeg === 90 || cfg.rotationDeg === -90;
  const cardW = isRotated ? 46.8 : 22.4;
  const cardH = isRotated ? 22.0 : 46.8;
  const slotW = 25;
  const slotH = 49; // 1mm safety cushion below 50mm stops Chromium blank phantom pages
  const pageW = cfg.rollCols === 2 ? Number((slotW * 2 + cfg.centerGapMm).toFixed(2)) : slotW;
  const pageH = 50;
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

  const buildBatchStickers = () => {
    const list = [];
    const modelName = model?.name || model?.code || '';
    const modelCode = model?.code || '';
    for (let i = 0; i < parsedQty; i++) {
      const serial = buildSerial(i);
      list.push({
        qrPayload: buildPayload(serial),
        brand: effectiveBrandHeader,
        modelName,
        modelCode,
        serial,
      });
    }
    return list;
  };

  const advanceBatchSequence = () => {
    const nextToken = generateBatchToken(batchToken);
    const localNextSeq = parsedStart + parsedQty;
    setBatchToken(nextToken);
    setStartSeq(String(localNextSeq));
    try {
      if (model?.code) localStorage.setItem(`jospo_qr_seq_${model.code}`, String(localNextSeq));
    } catch {}
    setAutoAdvancedNotice(`✓ Ready/Printed ${parsedQty} labels (#${parsedStart}–#${localNextSeq - 1})! Next Batch: ${nextToken} starting at #${localNextSeq}`);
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
  };

  const createStickerPdfUrl = () => {
    const stickers = buildBatchStickers();
    const pdfBytes = buildBatchStickerPdf({ stickers, rollMetrics });
    const blob = new Blob([pdfBytes], { type: 'application/pdf' });
    return URL.createObjectURL(blob);
  };

  const handleOpenPdf = (e) => {
    if (e) e.preventDefault();
    if (!model || parsedQty < 1) return;

    setPrinting(true);
    try {
      const pdfUrl = createStickerPdfUrl();
      const win = window.open(pdfUrl, '_blank');
      if (!win) {
        // Fallback to direct download if browser blocked the PDF tab
        const link = document.createElement('a');
        link.href = pdfUrl;
        link.download = `${(model.code || 'stickers').replace(/[^a-z0-9-_]/gi, '_')}-${parsedQty}pcs.pdf`;
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
      setTimeout(() => URL.revokeObjectURL(pdfUrl), 120000);
      advanceBatchSequence();
    } catch (err) {
      console.error('PDF generation error:', err);
      alert('Failed to generate sticker PDF.');
    } finally {
      setPrinting(false);
    }
  };

  const handleDownloadPdf = () => {
    if (!model || parsedQty < 1) return;
    setPrinting(true);
    try {
      const pdfUrl = createStickerPdfUrl();
      const link = document.createElement('a');
      link.href = pdfUrl;
      link.download = `${(model.code || 'stickers').replace(/[^a-z0-9-_]/gi, '_')}-${parsedQty}pcs.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(pdfUrl), 30000);
      advanceBatchSequence();
    } catch (err) {
      console.error('PDF download error:', err);
      alert('Failed to download sticker PDF.');
    } finally {
      setPrinting(false);
    }
  };

  const handleDirectIframePrint = () => {
    if (!model || parsedQty < 1) return;

    setPrinting(true);
    try {
      const stickers = buildBatchStickers();
      const safeBrand = escapeHtml(effectiveBrandHeader);
      const safeName = escapeHtml(model.name || model.code);
      const safeCode = escapeHtml(model.code || '');
      const showSeparateCode =
        safeCode &&
        String(model.code || '').trim().toUpperCase() !== String(model.name || '').trim().toUpperCase();

      const {
        rollCols,
        centerGapMm,
        isRotated,
        cardW: CARD_W,
        cardH: CARD_H,
        slotW,
        slotH,
        pageW,
        pageH,
        stickerLeftMm,
        stickerTopMm,
        transformCss,
      } = rollMetrics;

      const singleStickerSlots = stickers.map((item) => {
        const qrSvg = renderToStaticMarkup(
          <QRCodeSVG
            value={item.qrPayload}
            size={110}
            level="M"
            includeMargin={false}
            bgColor="#FFFFFF"
            fgColor="#000000"
          />
        );
        const topHtml = `<div class="top-row"><span class="brand-tag">${safeBrand}</span></div>`;
        const modelHtml = `<div class="model-block"><div class="model-name">${safeName}</div>${
          showSeparateCode ? `<div class="model-code">${safeCode}</div>` : ''
        }</div>`;
        const qrHtml = `<div class="qr-col">${qrSvg}</div>`;
        const serialHtml = `<div class="serial-box">SN: ${escapeHtml(item.serial)}</div>`;

        return isRotated
          ? `<div class="label-slot"><div class="sticker">${qrHtml}<div class="info-col">${topHtml}${modelHtml}${serialHtml}</div></div></div>`
          : `<div class="label-slot"><div class="sticker">${topHtml}${modelHtml}${qrHtml}${serialHtml}</div></div>`;
      });

      const rowBlocks = [];
      for (let i = 0; i < singleStickerSlots.length; i += rollCols) {
        rowBlocks.push(`<div class="label-row">${singleStickerSlots.slice(i, i + rollCols).join('')}</div>`);
      }

      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.style.opacity = '0';
      iframe.style.pointerEvents = 'none';
      document.body.appendChild(iframe);

      const doc = iframe.contentWindow?.document;
      if (!doc || !iframe.contentWindow) {
        iframe.remove();
        alert('Unable to initialize direct print frame.');
        setPrinting(false);
        return;
      }

      const stickerCss = isRotated
        ? `padding:0.8mm 1.0mm;display:flex;flex-direction:row;align-items:center;justify-content:flex-start;gap:1.5mm;background:#ffffff;overflow:hidden;.qr-col{width:18.6mm;height:18.6mm;flex-shrink:0;display:flex;align-items:center;justify-content:center;}.qr-col svg{width:18.4mm;height:18.4mm;display:block;}.info-col{flex:1;min-width:0;height:20mm;display:flex;flex-direction:column;justify-content:space-between;overflow:hidden;text-align:left;}.top-row{border-bottom:0.28mm solid #000000;padding-bottom:0.45mm;}.brand-tag{display:block;font-size:5.3pt;font-weight:900;letter-spacing:0.15px;line-height:1.1;text-transform:uppercase;color:#000000;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}.model-block{display:flex;flex-direction:column;gap:0.4mm;}.model-name{font-size:6.6pt;font-weight:900;line-height:1.08;text-transform:uppercase;color:#000000;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word;}.model-code{font-size:5pt;font-weight:700;line-height:1.1;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#000000;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}.serial-box{font-size:5.6pt;font-weight:900;line-height:1.15;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;border:0.32mm solid #000000;padding:0.45mm 0.6mm;border-radius:0.6mm;text-align:center;letter-spacing:0.1px;background:#ffffff;color:#000000;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}`
        : `padding:0.8mm 0.6mm;display:flex;flex-direction:column;align-items:stretch;justify-content:space-between;gap:0.9mm;background:#ffffff;overflow:hidden;text-align:center;.top-row{border-bottom:0.28mm solid #000000;padding-bottom:0.5mm;}.brand-tag{display:block;font-size:4.8pt;font-weight:900;letter-spacing:0.15px;line-height:1.1;text-transform:uppercase;color:#000000;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}.model-block{display:flex;flex-direction:column;align-items:center;gap:0.45mm;}.model-name{font-size:5.8pt;font-weight:900;line-height:1.1;text-transform:uppercase;color:#000000;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word;}.model-code{font-size:4.6pt;font-weight:700;line-height:1.1;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#000000;max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}.qr-col{width:19.6mm;height:19.6mm;margin:0 auto;flex-shrink:0;display:flex;align-items:center;justify-content:center;}.qr-col svg{width:19.4mm;height:19.4mm;display:block;}.serial-box{font-size:4.7pt;font-weight:900;line-height:1.15;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;border:0.32mm solid #000000;padding:0.6mm 0.5mm;border-radius:0.5mm;text-align:center;letter-spacing:0.05px;background:#ffffff;color:#000000;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}`;

      doc.open();
      doc.write(`<!DOCTYPE html><html><head><meta charset="utf-8" /><title></title><style>@page{size:${pageW}mm ${pageH}mm;margin:0 !important;}*{box-sizing:border-box;margin:0;padding:0;}html,body{width:${pageW}mm !important;margin:0 !important;padding:0 !important;font-size:0 !important;line-height:0 !important;background:#ffffff !important;color:#000000;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact;}.label-row{width:${pageW}mm;height:${slotH}mm;display:flex;flex-direction:row;align-items:flex-start;justify-content:flex-start;gap:${
        rollCols === 2 ? centerGapMm : 0
      }mm;overflow:hidden;page-break-inside:avoid;break-inside:avoid;page-break-after:always;break-after:page;}.label-row:last-child{page-break-after:auto;break-after:auto;}.label-slot{position:relative;width:${slotW}mm;height:${slotH}mm;flex-shrink:0;overflow:hidden;}.sticker{position:absolute;left:${stickerLeftMm}mm;top:${stickerTopMm}mm;width:${CARD_W}mm;height:${CARD_H}mm;transform-origin:top left;${
        transformCss ? `transform:${transformCss};` : ''
      }${stickerCss.split('.qr-col')[0]}}.${stickerCss.slice(stickerCss.indexOf('qr-col'))}</style></head><body>${rowBlocks.join(
        ''
      )}</body></html>`);
      doc.close();

      const cleanup = () => {
        setTimeout(() => iframe.remove(), 500);
      };
      iframe.contentWindow.addEventListener('afterprint', cleanup, { once: true });
      setTimeout(() => {
        try {
          iframe.contentWindow.focus();
          iframe.contentWindow.print();
          advanceBatchSequence();
        } finally {
          setTimeout(() => iframe.remove(), 60000);
        }
      }, 150);
    } catch (err) {
      console.error('Direct print error:', err);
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
              TSC Thermal • 25×50 mm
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

        <form onSubmit={handleOpenPdf} className="space-y-4">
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
                    <span className="font-bold text-gray-700 text-[11px]">TSC 25×50mm Roll Format:</span>
                    <div className="inline-flex rounded-lg border border-gray-300 overflow-hidden">
                      <button
                        type="button"
                        onClick={() => updateRollConfig({ rollCols: 1 })}
                        className={`px-2.5 py-1 text-[11px] font-bold ${
                          rollConfig.rollCols === 1 ? 'bg-gray-900 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'
                        }`}
                      >
                        1 Sticker / Row (25×50)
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

          {/* 25x50mm Live Sticker Preview */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-gray-500">
                Roll Preview ({rollMetrics.pageW}×{rollMetrics.pageH} mm{rollMetrics.rollCols === 2 ? ' • 2-UP' : ''})
              </span>
              <div className="inline-flex rounded-lg border border-gray-300 overflow-hidden bg-white">
                {[
                  { deg: 90, label: '↻ 90° Rotated' },
                  { deg: -90, label: '↺ -90° Rotated' },
                  { deg: 0, label: '0° Portrait' },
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

            {(() => {
              const showCode =
                model.code && model.code.trim().toUpperCase() !== (model.name || '').trim().toUpperCase();
              const brandEl = (
                <div className="border-b border-black pb-0.5">
                  <span className="block text-[8.5px] font-black tracking-wide uppercase truncate text-black">
                    {effectiveBrandHeader}
                  </span>
                </div>
              );
              const modelEl = (
                <div className="space-y-0.5">
                  <div
                    className={`font-black uppercase leading-tight text-black ${
                      rollMetrics.isRotated ? 'text-[10.5px] line-clamp-2' : 'text-[10.5px] line-clamp-3'
                    }`}
                  >
                    {model.name}
                  </div>
                  {showCode && (
                    <div className="text-[8px] font-mono font-bold text-black truncate">{model.code}</div>
                  )}
                </div>
              );
              const qrEl = (
                <div className="shrink-0 flex items-center justify-center bg-white">
                  <QRCodeSVG
                    value={previewPayload}
                    size={rollMetrics.isRotated ? 114 : 124}
                    level="M"
                    includeMargin={false}
                    bgColor="#FFFFFF"
                    fgColor="#000000"
                  />
                </div>
              );
              const serialEl = (
                <div className="text-[8.5px] font-mono font-black border border-black rounded px-1 py-0.5 text-center text-black truncate">
                  SN: {firstSerial}
                </div>
              );

              return (
                <div
                  className="mx-auto bg-white border-2 border-black rounded-lg relative shadow-sm overflow-hidden"
                  style={{ width: '160px', height: '320px' }}
                >
                  {rollMetrics.isRotated ? (
                    <div
                      className="p-2 flex flex-row items-center gap-2.5 bg-white"
                      style={{
                        position: 'absolute',
                        width: '300px',
                        height: '142px',
                        left: rollMetrics.rotationDeg === 90 ? '151px' : '9px',
                        top: rollMetrics.rotationDeg === 90 ? '10px' : '310px',
                        transformOrigin: 'top left',
                        transform: `rotate(${rollMetrics.rotationDeg}deg)`,
                      }}
                    >
                      {qrEl}
                      <div className="flex-1 min-w-0 h-full flex flex-col justify-between py-0.5 text-left">
                        {brandEl}
                        {modelEl}
                        {serialEl}
                      </div>
                    </div>
                  ) : (
                    <div className="p-2.5 w-full h-full flex flex-col items-stretch justify-between text-center gap-1.5 bg-white">
                      {brandEl}
                      {modelEl}
                      {qrEl}
                      {serialEl}
                    </div>
                  )}
                </div>
              );
            })()}
            <div className="text-[10px] font-mono text-gray-500 text-center mt-1.5 break-all">
              QR: {previewPayload}
            </div>
            <p className="text-[10px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5 mt-1.5 text-center font-medium">
              Paper size fixed <b>{rollMetrics.pageW}×{rollMetrics.pageH} mm (Portrait)</b> hai • Print Dialog me <b>Portrait</b>, <b>Scale 100%</b>, aur <b>Paper {rollMetrics.pageW}×{rollMetrics.pageH} mm</b> rakhein.
            </p>
          </div>

          {/* Actions */}
          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-gray-100">
            <button type="button" onClick={onClose} className="btn-secondary text-xs py-2.5 px-3.5">
              Cancel
            </button>
            <button
              type="button"
              onClick={handleDirectIframePrint}
              disabled={printing || parsedQty < 1}
              className="btn-secondary text-xs py-2.5 px-3.5 font-bold disabled:opacity-50"
            >
              Direct Print
            </button>
            <button
              type="button"
              onClick={handleDownloadPdf}
              disabled={printing || parsedQty < 1}
              className="btn-secondary text-xs py-2.5 px-3.5 font-bold disabled:opacity-50"
            >
              Save PDF
            </button>
            <button
              type="submit"
              disabled={printing || parsedQty < 1}
              className="btn-primary text-xs py-2.5 px-4 bg-black hover:bg-gray-800 text-white font-bold inline-flex items-center gap-2 disabled:opacity-50"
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
                  : `Open Clean PDF (${parsedQty || 0})`}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
