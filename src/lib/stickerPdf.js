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

function appendQrOps(ops, qrPayload, qrX, qrY, qrSize) {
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
}

function appendSerialBoxOps(ops, serial, boxX, boxY, boxW, boxH, startFont) {
  ops.push('0 G 0.85 w');
  ops.push(`${fmt(boxX)} ${fmt(boxY)} ${fmt(boxW)} ${fmt(boxH)} re S`);

  const serialLabel = `SN: ${toAscii(serial)}`;
  let snFont = startFont;
  while (snFont > 3.8 && measureTextPt(serialLabel, snFont, true) > boxW - mm(1.2)) {
    snFont -= 0.25;
  }
  const fittedSerial = fitTextLines(serialLabel, boxW - mm(1.0), snFont, 1, true)[0] || serialLabel;
  const snW = measureTextPt(fittedSerial, snFont, true);
  const snX = boxX + Math.max(mm(0.4), (boxW - snW) / 2);
  const snY = boxY + (boxH - snFont * 0.62) / 2;
  ops.push(`BT /F2 ${fmt(snFont)} Tf ${fmt(snX)} ${fmt(snY)} Td (${escapePdfText(fittedSerial)}) Tj ET`);
}

function buildPortraitCardOps({ qrPayload, brand, modelName, modelCode, serial }) {
  const ops = [];
  const cardW = mm(22.4);
  const innerX = mm(0.6);
  const innerW = cardW - mm(1.2);

  const drawCenteredText = (text, fontRef, fontSize, yPt, isCourier = false) => {
    const w = measureTextPt(text, fontSize, isCourier);
    const x = Math.max(innerX, (cardW - w) / 2);
    ops.push(`BT ${fontRef} ${fmt(fontSize)} Tf ${fmt(x)} ${fmt(yPt)} Td (${escapePdfText(text)}) Tj ET`);
  };

  // 1. Brand header (top) + crisp hairline rule
  const brandUpper = toAscii(brand).toUpperCase();
  let brandFont = 5.4;
  while (brandFont > 4.0 && measureTextPt(brandUpper, brandFont, false) > innerW) {
    brandFont -= 0.3;
  }
  const brandLine = fitTextLines(brandUpper, innerW, brandFont, 1, false)[0] || '';
  if (brandLine) {
    drawCenteredText(brandLine, '/F1', brandFont, mm(43.2), false);
  }
  ops.push('0 G 0.7 w');
  ops.push(`${fmt(innerX)} ${fmt(mm(41.8))} m ${fmt(innerX + innerW)} ${fmt(mm(41.8))} l S`);

  // 2. Model name (up to 3 centered lines) + optional concise model code
  const nameUpper = toAscii(modelName).toUpperCase();
  const codeUpper = toAscii(modelCode).toUpperCase();
  const modelFont = 5.8;
  const modelLines = fitTextLines(nameUpper || codeUpper, innerW, modelFont, 3, false);
  const lineStartY = modelLines.length >= 3 ? mm(38.6) : modelLines.length === 2 ? mm(37.8) : mm(36.4);
  const lineStep = mm(2.55);
  for (let i = 0; i < modelLines.length; i++) {
    drawCenteredText(modelLines[i], '/F1', modelFont, lineStartY - i * lineStep, false);
  }

  const showSeparateCode = codeUpper && codeUpper !== nameUpper;
  if (showSeparateCode) {
    const codeText = fitTextLines(codeUpper, innerW, 4.7, 1, true)[0];
    const codeY = lineStartY - Math.max(0, modelLines.length - 1) * lineStep - mm(2.6);
    drawCenteredText(codeText, '/F2', 4.7, codeY, true);
  }

  // 3. Center QR block (19.6mm square with clean L/R quiet zone)
  const qrSize = mm(19.6);
  appendQrOps(ops, qrPayload, (cardW - qrSize) / 2, mm(9.2), qrSize);

  // 4. Unique Serial box at bottom
  appendSerialBoxOps(ops, serial, innerX, mm(1.2), innerW, mm(5.4), 5.2);

  return ops.join('\n');
}

function buildRotatedWideCardOps({ qrPayload, brand, modelName, modelCode, serial }) {
  const ops = [];
  const cardW = mm(46.8);
  const cardH = mm(22.0);

  // Left crisp QR block (18.6mm square centered vertically)
  const qrSize = mm(18.6);
  appendQrOps(ops, qrPayload, mm(1.1), (cardH - qrSize) / 2, qrSize);

  // Right info column (24.6mm wide)
  const infoX = mm(21.2);
  const infoW = cardW - infoX - mm(1.0);

  // 1. Brand header (top) + divider line
  const brandUpper = toAscii(brand).toUpperCase();
  let brandFont = 5.6;
  while (brandFont > 4.2 && measureTextPt(brandUpper, brandFont, false) > infoW) {
    brandFont -= 0.3;
  }
  const brandLine = fitTextLines(brandUpper, infoW, brandFont, 1, false)[0] || '';
  if (brandLine) {
    ops.push(`BT /F1 ${fmt(brandFont)} Tf ${fmt(infoX)} ${fmt(mm(18.3))} Td (${escapePdfText(brandLine)}) Tj ET`);
  }
  ops.push('0 G 0.7 w');
  ops.push(`${fmt(infoX)} ${fmt(mm(17.0))} m ${fmt(infoX + infoW)} ${fmt(mm(17.0))} l S`);

  // 2. Model name (max 2 lines) + optional concise model code
  const nameUpper = toAscii(modelName).toUpperCase();
  const codeUpper = toAscii(modelCode).toUpperCase();
  const modelLines = fitTextLines(nameUpper || codeUpper, infoW, 6.8, 2, false);
  const line1Y = modelLines.length >= 2 ? mm(13.9) : mm(13.0);
  if (modelLines[0]) {
    ops.push(`BT /F1 6.8 Tf ${fmt(infoX)} ${fmt(line1Y)} Td (${escapePdfText(modelLines[0])}) Tj ET`);
  }
  if (modelLines[1]) {
    ops.push(`BT /F1 6.8 Tf ${fmt(infoX)} ${fmt(mm(11.1))} Td (${escapePdfText(modelLines[1])}) Tj ET`);
  }

  const showSeparateCode = codeUpper && codeUpper !== nameUpper;
  if (showSeparateCode) {
    const codeText = fitTextLines(codeUpper, infoW, 5.2, 1, true)[0];
    const codeY = modelLines.length >= 2 ? mm(8.1) : mm(9.4);
    ops.push(`BT /F2 5.2 Tf ${fmt(infoX)} ${fmt(codeY)} Td (${escapePdfText(codeText)}) Tj ET`);
  }

  // 3. Unique Serial box at bottom
  appendSerialBoxOps(ops, serial, infoX, mm(1.2), infoW, mm(4.9), 5.8);

  return ops.join('\n');
}

function buildStickerContentOps(item, isRotated) {
  return isRotated ? buildRotatedWideCardOps(item) : buildPortraitCardOps(item);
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
 * Generates an exact-millimeter multi-page PDF Uint8Array for 25x50mm portrait thermal rolls.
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
      streamParts.push(`q\n${ctm} cm\n${buildStickerContentOps(rowItems[c], rollMetrics.isRotated)}\nQ`);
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
