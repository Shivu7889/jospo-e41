import QRCode from 'qrcode';

const PT_PER_MM = 72 / 25.4;

function mm(val) {
  return val * PT_PER_MM;
}

function fmt(val) {
  return Number(val).toFixed(3).replace(/\.?0+$/, '') || '0';
}

function toAscii(str) {
  return String(str || '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapePdfText(str) {
  return toAscii(str)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function estimateCharWidth(ch, bold = true) {
  if (ch === ' ') return 0.28;
  if ('|ilI!.,:;\'"'.includes(ch)) return bold ? 0.30 : 0.26;
  if ('fjrt()-[]/\\'.includes(ch)) return bold ? 0.38 : 0.34;
  if ('MW@#%&'.includes(ch)) return bold ? 0.94 : 0.88;
  if ('ABCDEFGHKNOPQRSUVXYZ'.includes(ch)) return bold ? 0.72 : 0.67;
  if ('0123456789'.includes(ch)) return bold ? 0.56 : 0.55;
  return bold ? 0.62 : 0.56;
}

function measureTextPt(text, fontSize, isCourier = false) {
  if (!text) return 0;
  if (isCourier) return text.length * fontSize * 0.60;
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    units += estimateCharWidth(text[i], true);
  }
  return units * fontSize;
}

function fitTextLines(text, maxWidthPt, fontSize, maxLines = 1, isCourier = false) {
  const clean = toAscii(text);
  if (!clean) return [];

  if (maxLines <= 1) {
    if (measureTextPt(clean, fontSize, isCourier) <= maxWidthPt) return [clean];
    let cut = clean;
    while (cut.length > 1 && measureTextPt(`${cut}...`, fontSize, isCourier) > maxWidthPt) {
      cut = cut.slice(0, -1).trimEnd();
    }
    return [`${cut}...`];
  }

  const words = clean.split(' ');
  const lines = [];
  let current = '';

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = current ? `${current} ${word}` : word;
    if (measureTextPt(candidate, fontSize, isCourier) <= maxWidthPt) {
      current = candidate;
      continue;
    }

    if (current) {
      lines.push(current);
      if (lines.length === maxLines) {
        return lines;
      }
      current = word;
    } else {
      // Single long token exceeds line width
      let head = word;
      let tail = '';
      while (head.length > 1 && measureTextPt(head, fontSize, isCourier) > maxWidthPt) {
        tail = head.slice(-1) + tail;
        head = head.slice(0, -1);
      }
      lines.push(head);
      if (lines.length === maxLines) return lines;
      current = tail;
    }
  }

  if (current) {
    if (lines.length < maxLines) {
      lines.push(current);
    } else {
      const last = `${lines[maxLines - 1]} ${current}`;
      lines[maxLines - 1] = fitTextLines(last, maxWidthPt, fontSize, 1, isCourier)[0];
    }
  }

  if (lines.length === maxLines && measureTextPt(lines[maxLines - 1], fontSize, isCourier) > maxWidthPt) {
    lines[maxLines - 1] = fitTextLines(lines[maxLines - 1], maxWidthPt, fontSize, 1, isCourier)[0];
  }

  return lines.slice(0, maxLines);
}

function buildStickerContentOps({ qrPayload, brand, modelName, modelCode, serial }) {
  const ops = [];
  const cardW = mm(46.4);
  const cardH = mm(21.6);

  // Left QR block (18.2mm square, centered vertically inside 21.6mm height)
  const qrSize = mm(18.2);
  const qrX = mm(1.2);
  const qrY = (cardH - qrSize) / 2;

  const qr = QRCode.create(qrPayload, { errorCorrectionLevel: 'M' });
  const modCount = qr.modules.size;
  const modSize = qrSize / modCount;
  const modDraw = modSize + 0.03; // prevent hairline white seams between adjacent modules

  ops.push('0 g');
  for (let row = 0; row < modCount; row++) {
    for (let col = 0; col < modCount; col++) {
      if (qr.modules.get(row, col)) {
        const x = qrX + col * modSize;
        const y = qrY + (modCount - 1 - row) * modSize;
        ops.push(`${fmt(x)} ${fmt(y)} ${fmt(modDraw)} ${fmt(modDraw)} re f`);
      }
    }
  }

  // Right info column (24.4mm wide)
  const infoX = mm(20.8);
  const infoW = cardW - infoX - mm(1.2);

  // 1. Brand header (top) + crisp hairline rule
  const brandUpper = toAscii(brand).toUpperCase();
  const brandFont = measureTextPt(brandUpper, 5.4, false) > infoW ? 4.7 : 5.4;
  const brandLine = fitTextLines(brandUpper, infoW, brandFont, 1, false)[0] || '';
  if (brandLine) {
    ops.push(`BT /F1 ${fmt(brandFont)} Tf ${fmt(infoX)} ${fmt(mm(18.0))} Td (${escapePdfText(brandLine)}) Tj ET`);
  }
  ops.push('0 G 0.65 w');
  ops.push(`${fmt(infoX)} ${fmt(mm(16.7))} m ${fmt(infoX + infoW)} ${fmt(mm(16.7))} l S`);

  // 2. Model name (max 2 lines) + optional concise model code
  const nameUpper = toAscii(modelName).toUpperCase();
  const codeUpper = toAscii(modelCode).toUpperCase();
  const modelLines = fitTextLines(nameUpper || codeUpper, infoW, 6.8, 2, false);
  const line1Y = modelLines.length >= 2 ? mm(13.6) : mm(12.8);
  if (modelLines[0]) {
    ops.push(`BT /F1 6.8 Tf ${fmt(infoX)} ${fmt(line1Y)} Td (${escapePdfText(modelLines[0])}) Tj ET`);
  }
  if (modelLines[1]) {
    ops.push(`BT /F1 6.8 Tf ${fmt(infoX)} ${fmt(mm(10.8))} Td (${escapePdfText(modelLines[1])}) Tj ET`);
  }

  const showSeparateCode = codeUpper && codeUpper !== nameUpper;
  if (showSeparateCode) {
    const codeText = fitTextLines(codeUpper, infoW, 5.1, 1, true)[0];
    const codeY = modelLines.length >= 2 ? mm(7.8) : mm(9.1);
    ops.push(`BT /F2 5.1 Tf ${fmt(infoX)} ${fmt(codeY)} Td (${escapePdfText(codeText)}) Tj ET`);
  }

  // 3. Unique Serial box at bottom
  const boxX = infoX;
  const boxY = mm(1.3);
  const boxW = infoW;
  const boxH = mm(4.7);
  ops.push('0 G 0.8 w');
  ops.push(`${fmt(boxX)} ${fmt(boxY)} ${fmt(boxW)} ${fmt(boxH)} re S`);

  const serialLabel = `SN: ${toAscii(serial)}`;
  let snFont = 5.8;
  while (snFont > 4.2 && measureTextPt(serialLabel, snFont, true) > boxW - mm(1.6)) {
    snFont -= 0.3;
  }
  const fittedSerial = fitTextLines(serialLabel, boxW - mm(1.2), snFont, 1, true)[0] || serialLabel;
  const snW = measureTextPt(fittedSerial, snFont, true);
  const snX = boxX + Math.max(mm(0.5), (boxW - snW) / 2);
  const snY = boxY + (boxH - snFont * 0.62) / 2;
  ops.push(`BT /F2 ${fmt(snFont)} Tf ${fmt(snX)} ${fmt(snY)} Td (${escapePdfText(fittedSerial)}) Tj ET`);

  return ops.join('\n');
}

function buildSlotMatrix({ colIdx, rollMetrics }) {
  const { slotW, centerGapMm, pageH, cardW, cardH, offsetXMm, offsetYMm, scalePct, rotationDeg } = rollMetrics;
  const slotX0 = colIdx * (slotW + centerGapMm);
  const cx = mm(slotX0 + slotW / 2 + offsetXMm);
  const cy = mm(pageH / 2 - offsetYMm);
  const s = scalePct / 100;
  const wPt = mm(cardW);
  const hPt = mm(cardH);

  if (rotationDeg === 90) {
    const e = cx - (s * hPt) / 2;
    const f = cy + (s * wPt) / 2;
    return [0, -s, s, 0, e, f].map(fmt).join(' ');
  }
  if (rotationDeg === -90) {
    const e = cx + (s * hPt) / 2;
    const f = cy - (s * wPt) / 2;
    return [0, s, -s, 0, e, f].map(fmt).join(' ');
  }
  const e = cx - (s * wPt) / 2;
  const f = cy - (s * hPt) / 2;
  return [s, 0, 0, s, e, f].map(fmt).join(' ');
}

/**
 * Generates an exact-millimeter multi-page PDF Uint8Array for 50x25mm thermal rolls.
 * Eliminates browser headers (<title>), footers (about:blank), and HTML margin drift.
 */
export function buildBatchStickerPdf({ stickers, rollMetrics }) {
  const pageWpt = mm(rollMetrics.pageW);
  const pageHpt = mm(rollMetrics.pageH);
  const cols = rollMetrics.rollCols === 2 ? 2 : 1;

  // Objects: 1=Catalog, 2=Pages, 3=Font Helvetica-Bold (/F1), 4=Font Courier-Bold (/F2), then per-page [PageObj, ContentObj]
  const objects = [];
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(''); // placeholder for Pages object (index 1 => obj 2)
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>');

  const pageRefs = [];
  const encoder = new TextEncoder();
  const chunks = [];
  let offset = 0;

  const pushBytes = (bytes) => {
    chunks.push(bytes);
    offset += bytes.length;
  };
  const pushStr = (s) => pushBytes(encoder.encode(s));

  for (let i = 0; i < stickers.length; i += cols) {
    const rowItems = stickers.slice(i, i + cols);
    const streamParts = [];
    for (let c = 0; c < rowItems.length; c++) {
      const ctm = buildSlotMatrix({ colIdx: c, rollMetrics });
      streamParts.push(`q\n${ctm} cm\n${buildStickerContentOps(rowItems[c])}\nQ`);
    }
    const streamStr = streamParts.join('\n');
    const streamLen = encoder.encode(streamStr).length;
    const pageObjId = objects.length + 1;
    const contentObjId = pageObjId + 1;
    pageRefs.push(`${pageObjId} 0 R`);

    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(pageWpt)} ${fmt(pageHpt)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjId} 0 R >>`
    );
    objects.push(`<< /Length ${streamLen} >>\nstream\n${streamStr}\nendstream`);
  }

  objects[1] = `<< /Type /Pages /Kids [${pageRefs.join(' ')}] /Count ${pageRefs.length} >>`;

  pushBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(offset);
    pushStr(`${i + 1} 0 obj\n${objects[i]}\nendobj\n`);
  }

  const xrefOffset = offset;
  pushStr(`xref\n0 ${objects.length + 1}\n`);
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i < offsets.length; i++) {
    pushStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }

  pushStr(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const out = new Uint8Array(offset);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}
