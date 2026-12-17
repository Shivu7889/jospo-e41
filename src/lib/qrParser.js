import { formatQrSerialUniqueKey } from '@/lib/dispatch';

/**
 * Shared active cooler models fallback for offline/zero-latency QR resolution.
 */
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

export const GENERIC_SERIES_WORDS = new Set([
  'icecool', 'neo', 'rolex', 'shine', 'regal', 'glacier', 'cool', 'cooler',
  'air', 'water', 'desert', 'tower', 'mini', 'super', 'deluxe', 'jumbo',
  'smart', 'pro', 'plus', 'heavy', 'metal', 'body', 'ncg', 'cg', 'wg', 'dg',
]);

export function cleanAlphanumeric(str) {
  return (str || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function detectBrand(str) {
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

export function getModelBrand(model) {
  const known = detectBrand(`${model?.code || ''} ${model?.name || ''} ${model?.qr_data || ''}`);
  if (known) return known;
  const nameWords = String(model?.name || '').trim().toLowerCase().split(/[\s\-_]+/).filter(Boolean);
  const firstWord = (nameWords[0] || '').replace(/[^a-z]/g, '');
  if (nameWords.length >= 2 && firstWord.length >= 3 && !GENERIC_SERIES_WORDS.has(firstWord)) {
    return `custom:${firstWord}`;
  }
  const qrHead = String(model?.qr_data || '').split(/[-|]/)[0].trim().toLowerCase().replace(/[^a-z]/g, '');
  if (qrHead.length >= 3 && !GENERIC_SERIES_WORDS.has(qrHead) && !/\d/.test(qrHead)) {
    return `custom:${qrHead}`;
  }
  return 'jospo';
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
  const brand = detectBrand(str);
  if (!brand || brand === 'jospo') {
    const jospoWithPrefix = noBrand ? expandSpecVariations(`jospo${noBrand}`) : [];
    const noBrandVars = noBrand ? expandSpecVariations(noBrand) : [];
    return Array.from(new Set([...full, ...jospoWithPrefix, ...noBrandVars]));
  }
  return full;
}

export function extractScanOperation(rawQr) {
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
}

function extractTrailingSerial(rawClean, alnumCount) {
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
}

export function parseScannedQr(rawQr, catalog = []) {
  let clean = (rawQr || '').trim();
  if (!clean) return null;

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

  const hasAnyBrandModel = (brand) =>
    Boolean(brand) && effectiveCatalog.some((m) => getModelBrand(m) === brand);

  const detectAnyBrand = (val) => {
    const known = detectBrand(val);
    if (known) return known;
    const head = cleanAlphanumeric(String(val || '').split(/[-|]/)[0]);
    if (head.length >= 3 && !GENERIC_SERIES_WORDS.has(head) && !/\d/.test(head)) {
      const customCandidate = `custom:${head}`;
      if (effectiveCatalog.some((m) => getModelBrand(m) === customCandidate)) {
        return customCandidate;
      }
    }
    return null;
  };

  const findMatchingModel = (modelCandidate, fallbackBrand = null) => {
    const candBrand = detectAnyBrand(modelCandidate) || fallbackBrand;
    const enforceBrand = hasAnyBrandModel(candBrand);
    const candStrict = getStrictSignatures(modelCandidate);
    const candAll = getSignatures(modelCandidate);

    let bestModel = null;
    let bestScore = -1;

    for (const m of effectiveCatalog) {
      const mBrand = getModelBrand(m);
      if (enforceBrand && mBrand !== candBrand) continue;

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

  // 1. Pipe delimited format: JSP|Jospo Icecool 55 CG WG|000001
  if (clean.includes('|')) {
    const parts = clean.split('|').map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      for (let modelIdx = parts.length - 2; modelIdx >= 0; modelIdx--) {
        const modelPart = parts[modelIdx];
        const serialPart = parts.slice(modelIdx + 1).join('-');
        if (!serialPart) continue;
        const brandHint = modelIdx > 0 ? detectAnyBrand(parts[0]) : null;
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

  // 2. Hash / Colon / Slash delimited format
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

  const inputBrand = detectAnyBrand(clean);
  const enforceInputBrand = hasAnyBrandModel(inputBrand);

  // 3. Exact match check (base model QR without serial)
  const inputStrictSigs = getStrictSignatures(clean);
  for (const m of effectiveCatalog) {
    const mBrand = getModelBrand(m);
    if (enforceInputBrand && mBrand !== inputBrand) continue;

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

  // 4. Prefix matching for serialized codes
  const normInput = cleanAlphanumeric(clean);
  const normInputNoBrand = stripBrandPrefix(normInput);

  const prefixCandidates = [];
  for (const m of effectiveCatalog) {
    const mBrand = getModelBrand(m);
    if (enforceInputBrand && mBrand !== inputBrand) continue;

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

  return {
    modelCode: clean,
    matchedModel: null,
    uniqueId: null,
    serialNumber: null,
    isUnique: false,
    rawQr: clean,
  };
}

function playBeep(type = 'triangle', freqStart = 1046.5, freqEnd = null, duration = 0.15, gainLevel = 0.2) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, ctx.currentTime);
    if (freqEnd) {
      osc.frequency.setValueAtTime(freqEnd, ctx.currentTime + duration * 0.45);
    }
    gain.gain.setValueAtTime(gainLevel, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + duration);
  } catch (e) {}
}

export function playScanTone() {
  playBeep('triangle', 1046.5, null, 0.15, 0.2);
}

export function playRejectTone() {
  try {
    if (typeof window !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate([180, 80, 180]);
    }
  } catch (e) {}
  playBeep('square', 220, null, 0.22, 0.25);
}

export function playSubtractTone() {
  try {
    if (typeof window !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate(60);
    }
  } catch (e) {}
  playBeep('triangle', 640, 420, 0.19, 0.22);
}
