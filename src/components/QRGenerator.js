'use client';

import { useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { resolveModelBrandHeader, resolveModelBrandPrefix, normalizeBrandQrData } from '@/lib/plants';

export default function QRGenerator({
  value,
  modelId = null,
  modelName = '',
  modelCode = '',
  manufacturingPlant = 'E41 G2',
  serialNumber: initialSerial = '000001',
  size = 190,
  className = '',
}) {
  const labelRef = useRef(null);
  const [serial, setSerial] = useState(initialSerial);
  const [downloading, setDownloading] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [autoAdvancedNotice, setAutoAdvancedNotice] = useState('');

  const defaultBrandHeader = resolveModelBrandHeader({
    name: modelName,
    code: modelCode,
    qr_data: value,
  });
  const [brandHeader, setBrandHeader] = useState(defaultBrandHeader);

  useEffect(() => {
    let active = true;
    try {
      const savedBrand = modelCode ? localStorage.getItem(`jospo_qr_brand_${modelCode}`) : null;
      setBrandHeader(savedBrand !== null ? savedBrand : defaultBrandHeader);
      const localSeq = modelCode ? parseInt(localStorage.getItem(`jospo_qr_seq_${modelCode}`) || '0', 10) : 0;
      if (localSeq >= 1) {
        setSerial(String(localSeq).padStart(6, '0'));
      }
    } catch {
      setBrandHeader(defaultBrandHeader);
    }

    if (modelId || modelCode) {
      const q = modelId
        ? `model_id=${encodeURIComponent(modelId)}`
        : `model_code=${encodeURIComponent(modelCode)}`;
      fetch(`/api/models/qr-sequence?${q}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!active || !data?.success || !data.next_seq) return;
          const localSeq = modelCode ? parseInt(localStorage.getItem(`jospo_qr_seq_${modelCode}`) || '0', 10) : 0;
          const chosen = Math.max(Number(data.next_seq) || 1, Number.isNaN(localSeq) ? 1 : localSeq);
          setSerial(String(chosen).padStart(6, '0'));
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [modelId, modelCode, defaultBrandHeader]);

  // If a custom value was explicitly passed without serial, normalize brand prefix and serialize cleanly
  const effectiveSerial = (serial || '000001').padStart(6, '0');
  const effectiveBrandHeader = (brandHeader || defaultBrandHeader || 'JOSPO AIR COOLERS').trim().toUpperCase();
  const payloadBrandPrefix = resolveModelBrandPrefix({
    name: effectiveBrandHeader,
    code: '',
    qr_data: effectiveBrandHeader,
  });
  const payloadPipeTag = payloadBrandPrefix === 'JOSPO' ? 'JSP' : payloadBrandPrefix;
  const unitLabel = String(manufacturingPlant || 'E41 G2').trim().toUpperCase();
  const nameToDisplay = modelName || modelCode || 'Cooler Model';

  const normalizedValue = value
    ? normalizeBrandQrData({ name: modelName, code: modelCode, qr_data: value }, effectiveBrandHeader)
    : '';

  // Format serialized payload: {BRAND}-{CODE}-{SERIAL} or {BRAND}|{Model}|{Serial}
  const uniquePayload = normalizedValue
    ? (normalizedValue.includes(effectiveSerial) ? normalizedValue : `${normalizedValue}-${effectiveSerial}`)
    : `${payloadPipeTag}|${nameToDisplay}|${effectiveSerial}`;

  const advanceSerial = () => {
    const currentNum = parseInt(effectiveSerial, 10) || 1;
    const nextNum = currentNum + 1;
    const nextSerial = String(nextNum).padStart(6, '0');
    setSerial(nextSerial);
    try {
      if (modelCode) localStorage.setItem(`jospo_qr_seq_${modelCode}`, String(nextNum));
    } catch {}
    if (modelId || modelCode) {
      fetch('/api/models/qr-sequence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model_id: modelId, model_code: modelCode, start_seq: currentNum, count: 1 }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data?.success && data.next_seq > nextNum) {
            setSerial(String(data.next_seq).padStart(6, '0'));
            try {
              if (modelCode) localStorage.setItem(`jospo_qr_seq_${modelCode}`, String(data.next_seq));
            } catch {}
          }
        })
        .catch(() => {});
    }
    return nextSerial;
  };

  const escapeHtml = (str) =>
    String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const handlePrint = async () => {
    if (printing) return;
    setPrinting(true);
    const printWindow = window.open('', '_blank', 'width=480,height=600');
    if (!printWindow) {
      alert('Please allow popups to print the QR label.');
      setPrinting(false);
      return;
    }
    printWindow.document.write(
      '<html><body style="font-family:sans-serif;padding:24px;text-align:center;"><p>Allocating unique serial number...</p></body></html>'
    );

    try {
      let printedSerialNum = parseInt(effectiveSerial, 10) || 1;
      let nextSeqAfterPrint = printedSerialNum + 1;

      if (modelId || modelCode) {
        const res = await fetch('/api/models/qr-sequence', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model_id: modelId,
            model_code: modelCode,
            start_seq: printedSerialNum,
            count: 1,
            brand_header: effectiveBrandHeader,
            mode: 'single',
            plant: manufacturingPlant,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data?.success) {
          throw new Error(data?.error || 'Could not allocate unique serial on server.');
        }
        printedSerialNum = Number(data.start_seq) || printedSerialNum;
        nextSeqAfterPrint = Number(data.next_seq) || (printedSerialNum + 1);
      }

      const allocSerialStr = String(printedSerialNum).padStart(6, '0');
      const allocPayload = normalizedValue
        ? (normalizedValue.includes(allocSerialStr) ? normalizedValue : `${normalizedValue}-${allocSerialStr}`)
        : `${payloadPipeTag}|${nameToDisplay}|${allocSerialStr}`;

      const svgElement = labelRef.current?.querySelector('svg');
      const svgHtml = svgElement ? svgElement.outerHTML : '';
      const safeBrand = escapeHtml(effectiveBrandHeader);
      const safeUnit = escapeHtml(unitLabel);
      const safeName = escapeHtml(nameToDisplay);
      const safeSerial = escapeHtml(allocSerialStr);
      const safePayload = escapeHtml(allocPayload);

      printWindow.document.open();
      printWindow.document.write(`
        <!DOCTYPE html>
        <html>
          <head>
            <title>QR Label - ${safeName} (#${safeSerial})</title>
            <meta charset="utf-8" />
            <style>
              @page {
                size: auto;
                margin: 5mm;
              }
              * {
                box-sizing: border-box;
                margin: 0;
                padding: 0;
              }
              body {
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                min-height: 100vh;
                background-color: #ffffff;
                color: #000000;
                padding: 12px;
              }
              .label-card {
                border: 3px solid #000000;
                border-radius: 8px;
                padding: 20px 24px;
                text-align: center;
                width: 320px;
                background: #ffffff;
                display: flex;
                flex-direction: column;
                align-items: center;
              }
              .brand-header {
                font-size: 14px;
                font-weight: 800;
                letter-spacing: 1.5px;
                color: #000000;
                text-transform: uppercase;
                border-bottom: 2px solid #000000;
                width: 100%;
                padding-bottom: 6px;
                margin-bottom: 12px;
              }
              /* BIG AND DARK FONT FOR MODEL NAME */
              .model-name {
                font-size: 28px;
                font-weight: 900;
                color: #000000;
                line-height: 1.1;
                margin-bottom: 14px;
                text-transform: uppercase;
                word-break: break-word;
                letter-spacing: -0.5px;
              }
              .qr-wrapper {
                margin: 0 auto 12px auto;
                display: flex;
                align-items: center;
                justify-content: center;
              }
              .qr-wrapper svg {
                width: 190px;
                height: 190px;
              }
              /* PROMINENT SERIAL NUMBER */
              .serial-number {
                font-size: 22px;
                font-weight: 900;
                color: #000000;
                font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
                letter-spacing: 0.5px;
                margin-bottom: 6px;
                padding: 4px 12px;
                border: 2px solid #000000;
                border-radius: 6px;
                display: inline-block;
              }
              .qr-raw {
                font-size: 11px;
                font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
                font-weight: 600;
                color: #333333;
                margin-top: 6px;
                word-break: break-all;
              }
              .factory-footer {
                width: 100%;
                border-top: 1.5px solid #000000;
                margin-top: 12px;
                padding-top: 8px;
                font-size: 11px;
                font-weight: 800;
                letter-spacing: 1px;
                color: #000000;
                text-transform: uppercase;
              }
            </style>
          </head>
          <body>
            <div class="label-card">
              <div class="brand-header">${safeBrand}</div>
              <div class="model-name">${safeName}</div>
              <div class="qr-wrapper">
                ${svgHtml}
              </div>
              <div class="serial-number">SN: ${safeSerial}</div>
              <div class="qr-raw">${safePayload}</div>
              <div class="factory-footer">GENUINE FACTORY PACKED • ${safeUnit}</div>
            </div>
            <script>
              window.onload = function() {
                window.focus();
                setTimeout(function() {
                  window.print();
                  window.close();
                }, 250);
              };
            </script>
          </body>
        </html>
      `);
      printWindow.document.close();

      // Sync local state to server-allocated next sequence
      const nextSerial = String(nextSeqAfterPrint).padStart(6, '0');
      setSerial(nextSerial);
      try {
        if (modelCode) localStorage.setItem(`jospo_qr_seq_${modelCode}`, String(nextSeqAfterPrint));
      } catch {}
      setAutoAdvancedNotice(`✓ Registered & Printed SN ${safeSerial} • Auto-updated to SN ${nextSerial}`);
    } catch (err) {
      console.error('Print error:', err);
      printWindow.close();
      alert(err?.message || 'Failed to allocate serial for QR printing.');
    } finally {
      setPrinting(false);
    }
  };

  const handleDownload = () => {
    setDownloading(true);
    try {
      const svgElement = labelRef.current?.querySelector('svg');
      if (!svgElement) {
        throw new Error('QR SVG not found');
      }

      const svgString = new XMLSerializer().serializeToString(svgElement);
      const svgBlob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
      const URL = window.URL || window.webkitURL || window;
      const blobURL = URL.createObjectURL(svgBlob);

      const image = new Image();
      image.onload = () => {
        const canvas = document.createElement('canvas');
        const scale = 3; // 300 DPI ultra-crisp export
        const cardWidth = 340 * scale;
        const cardHeight = 490 * scale;

        canvas.width = cardWidth;
        canvas.height = cardHeight;
        const ctx = canvas.getContext('2d');

        ctx.scale(scale, scale);
        const w = 340;
        const h = 490;

        // Background
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, w, h);

        // Solid Black Outer Border
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 3;
        ctx.strokeRect(8, 8, w - 16, h - 16);

        // Brand Header Box
        ctx.fillStyle = '#000000';
        ctx.fillRect(8, 8, w - 16, 36);
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.font = 'bold 13px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.fillText(`${effectiveBrandHeader} • ${unitLabel}`, w / 2, 31);

        // BIG AND DARK MODEL NAME
        ctx.fillStyle = '#000000';
        ctx.font = '900 26px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.fillText(nameToDisplay.toUpperCase(), w / 2, 75);

        // Divider
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(24, 88);
        ctx.lineTo(w - 24, 88);
        ctx.stroke();

        // Draw QR code
        const qrSize = 190;
        const qrX = (w - qrSize) / 2;
        const qrY = 100;
        ctx.drawImage(image, qrX, qrY, qrSize, qrSize);

        // SERIAL NUMBER (BIG AND DARK)
        ctx.fillStyle = '#000000';
        ctx.font = 'bold 22px monospace';
        ctx.fillText(`SN: ${effectiveSerial}`, w / 2, qrY + qrSize + 32);

        // Raw payload
        ctx.fillStyle = '#4B5563';
        ctx.font = 'bold 11px monospace';
        ctx.fillText(uniquePayload, w / 2, qrY + qrSize + 52);

        // Footer banner
        ctx.fillStyle = '#000000';
        ctx.fillRect(8, h - 42, w - 16, 34);
        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 11px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.fillText('★ 100% GENUINE FACTORY PACKED ★', w / 2, h - 21);

        const pngUrl = canvas.toDataURL('image/png');
        const downloadLink = document.createElement('a');
        const safeModel = nameToDisplay.replace(/[^a-zA-Z0-9-_]/g, '_');
        const filename = `LABEL_${safeModel}_SN${effectiveSerial}.png`;
        downloadLink.download = filename;
        downloadLink.href = pngUrl;
        document.body.appendChild(downloadLink);
        downloadLink.click();
        document.body.removeChild(downloadLink);
        URL.revokeObjectURL(blobURL);
        setDownloading(false);
        const nextSerial = advanceSerial();
        setAutoAdvancedNotice(`✓ Saved SN ${effectiveSerial} • Auto-updated to SN ${nextSerial}`);
      };

      image.onerror = () => {
        setDownloading(false);
        alert('Could not generate PNG image.');
      };

      image.src = blobURL;
    } catch (err) {
      console.error('Download error:', err);
      setDownloading(false);
    }
  };

  return (
    <div className={`flex flex-col items-center ${className}`}>
      {/* Printable Label Container */}
      <div
        ref={labelRef}
        className="w-full max-w-[320px] bg-white rounded-xl border-2 border-black p-5 flex flex-col items-center text-center shadow-lg"
        style={{ borderWidth: '3px', borderColor: '#000000' }}
      >
        {/* Brand Header */}
        <div className="w-full bg-black text-white text-[11px] font-black tracking-widest py-1 px-2 rounded-t-sm uppercase mb-3">
          {effectiveBrandHeader}
        </div>

        {/* 1. MODEL NAME IN BIG AND DARK FONT */}
        <div className="w-full mb-3">
          <h2 className="text-2xl sm:text-3xl font-black text-black tracking-tight uppercase leading-tight line-clamp-2">
            {nameToDisplay}
          </h2>
          <div className="w-full h-0.5 bg-black mt-2" />
        </div>

        {/* 2. QR CODE */}
        <div className="bg-white p-2 rounded-lg flex items-center justify-center border-2 border-gray-200 shadow-sm mb-3">
          <QRCodeSVG
            value={uniquePayload}
            size={size}
            level="H"
            includeMargin={true}
            bgColor="#FFFFFF"
            fgColor="#000000"
          />
        </div>

        {/* 3. SERIAL NUMBER IN DARK BOLD FONT */}
        <div className="w-full">
          <div className="inline-block bg-black text-white px-3 py-1 rounded font-mono font-black text-lg tracking-wider">
            SN: {effectiveSerial}
          </div>
          <p className="text-[11px] font-mono font-bold text-gray-700 mt-1.5 break-all px-1" title={uniquePayload}>
            {uniquePayload}
          </p>

          <div className="w-full border-t border-black my-2.5" />

          <p className="text-[10px] font-extrabold tracking-widest text-black uppercase">
            GENUINE FACTORY PACKED • {unitLabel}
          </p>
        </div>
      </div>

      {/* Brand & Serial Controls */}
      <div className="mt-4 w-full max-w-[320px] bg-gray-50 border border-gray-200 rounded-xl p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-bold text-gray-700 whitespace-nowrap w-14">
            Brand:
          </label>
          <input
            type="text"
            value={brandHeader}
            onChange={(e) => {
              const val = e.target.value;
              setBrandHeader(val);
              try {
                if (modelCode) {
                  localStorage.setItem(`jospo_qr_brand_${modelCode}`, val);
                }
              } catch {}
            }}
            placeholder={defaultBrandHeader}
            className="w-full font-bold text-xs uppercase bg-white border border-gray-300 rounded-md py-1 px-2 text-black focus:outline-none focus:ring-2 focus:ring-black"
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-bold text-gray-700 whitespace-nowrap w-14">
            Serial #:
          </label>
          <div className="flex items-center space-x-1 flex-1">
            <input
              type="text"
              value={serial}
              onChange={(e) => {
                setSerial(e.target.value.replace(/[^0-9]/g, '').slice(0, 6));
                setAutoAdvancedNotice('');
              }}
              placeholder="000001"
              className="w-full text-center font-mono font-bold text-sm bg-white border border-gray-300 rounded-md py-1 px-2 text-black focus:outline-none focus:ring-2 focus:ring-black"
            />
            <button
              type="button"
              onClick={() => {
                advanceSerial();
                setAutoAdvancedNotice('');
              }}
              className="bg-gray-200 hover:bg-gray-300 text-gray-800 text-xs font-bold px-2 py-1 rounded transition-colors"
              title="Next serial number (+1)"
            >
              +1
            </button>
          </div>
        </div>
        {autoAdvancedNotice && (
          <p className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md px-2 py-1 text-center">
            {autoAdvancedNotice}
          </p>
        )}
      </div>

      {/* Action Buttons */}
      <div className="mt-3 flex flex-wrap items-center justify-center gap-2.5 w-full max-w-[320px]">
        <button
          type="button"
          onClick={handlePrint}
          disabled={printing}
          className="btn-primary flex-1 text-xs py-2.5 inline-flex items-center justify-center space-x-1.5 shadow-sm bg-black hover:bg-gray-800 text-white font-bold"
          title="Print label"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2"
              d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4H7v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z"
            />
          </svg>
          <span>{printing ? 'Preparing...' : 'Print Label'}</span>
        </button>

        <button
          type="button"
          onClick={handleDownload}
          disabled={downloading}
          className="btn-secondary flex-1 text-xs py-2.5 inline-flex items-center justify-center space-x-1.5 shadow-sm border-2 border-black text-black font-bold hover:bg-gray-100"
          title="Download PNG"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2"
              d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
            />
          </svg>
          <span>{downloading ? 'Exporting...' : 'Save PNG'}</span>
        </button>
      </div>
    </div>
  );
}

