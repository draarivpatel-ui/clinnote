/**
 * ClinNote Wave 4: medication-safety hazard engine, critical-omission
 * detector, signed SHA-256 grounding audit, URL-hash case bookmarking and
 * an in-page deterministic self-test runner.
 *
 * Every check is deterministic string analysis against the source note:
 * no network, no external libraries, no fabricated evidence. Hazards are
 * triaged into the scorecard bands CRITICAL, OMISSION, NEGATION FLIP,
 * UNSUPPORTED and GROUNDED shown in the UI.
 *
 * Pure ES module; also runs under Node for the test suite.
 */

import {
  CLINICAL_SCENARIOS,
  OTC_ADDONS,
  getScenarioById,
  buildUiViewState,
  extractClaims,
  extractAllergyInfo,
  locateJargonSpans,
  detectContextScope,
  verifyGeneratedText
} from './clinnote-engine.js';

/* ------------------------------------------------------------------ */
/* FIPS 180-4 SHA-256 (pure JavaScript, no dependencies)                */
/* ------------------------------------------------------------------ */

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

const SHA256_H0 = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
]);

export function utf8Encode(text) {
  const str = String(text);
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let cp = str.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff) {
      const lo = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
        i += 1;
      } else {
        cp = 0xfffd;
      }
    } else if (cp >= 0xdc00 && cp <= 0xdfff) {
      cp = 0xfffd;
    }
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  }
  return Uint8Array.from(out);
}

export function utf8Decode(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i];
    if (b < 0x80) { out += String.fromCharCode(b); i += 1; }
    else if (b < 0xe0) { out += String.fromCharCode(((b & 31) << 6) | (bytes[i + 1] & 63)); i += 2; }
    else if (b < 0xf0) {
      out += String.fromCharCode(((b & 15) << 12) | ((bytes[i + 1] & 63) << 6) | (bytes[i + 2] & 63));
      i += 3;
    } else {
      const cp = ((b & 7) << 18) | ((bytes[i + 1] & 63) << 12) | ((bytes[i + 2] & 63) << 6) | (bytes[i + 3] & 63);
      out += String.fromCharCode(0xd800 + ((cp - 0x10000) >> 10), 0xdc00 + ((cp - 0x10000) & 1023));
      i += 4;
    }
  }
  return out;
}

function rotr(x, n) { return ((x >>> n) | (x << (32 - n))) >>> 0; }

function sha256Compress(state, block, offset) {
  const w = new Uint32Array(64);
  for (let t = 0; t < 16; t++) {
    w[t] = ((block[offset + t * 4] << 24) | (block[offset + t * 4 + 1] << 16)
      | (block[offset + t * 4 + 2] << 8) | block[offset + t * 4 + 3]) >>> 0;
  }
  for (let t = 16; t < 64; t++) {
    const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
    const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
    w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
  }
  let [a, b, c, d, e, f, g, h] = state;
  for (let t = 0; t < 64; t++) {
    const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
    const ch = (e & f) ^ (~e & g);
    const temp1 = (h + s1 + ch + SHA256_K[t] + w[t]) >>> 0;
    const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const temp2 = (s0 + maj) >>> 0;
    h = g; g = f; f = e; e = (d + temp1) >>> 0;
    d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
  }
  state[0] = (state[0] + a) >>> 0; state[1] = (state[1] + b) >>> 0;
  state[2] = (state[2] + c) >>> 0; state[3] = (state[3] + d) >>> 0;
  state[4] = (state[4] + e) >>> 0; state[5] = (state[5] + f) >>> 0;
  state[6] = (state[6] + g) >>> 0; state[7] = (state[7] + h) >>> 0;
}

export function sha256Hex(input) {
  const bytes = input instanceof Uint8Array ? input : utf8Encode(input);
  const bitLenHi = Math.floor(bytes.length / 0x20000000);
  const bitLenLo = (bytes.length * 8) >>> 0;
  const padded = Math.ceil((bytes.length + 9) / 64) * 64;
  const block = new Uint8Array(padded);
  block.set(bytes);
  block[bytes.length] = 0x80;
  block[padded - 8] = (bitLenHi >>> 24) & 0xff; block[padded - 7] = (bitLenHi >>> 16) & 0xff;
  block[padded - 6] = (bitLenHi >>> 8) & 0xff; block[padded - 5] = bitLenHi & 0xff;
  block[padded - 4] = (bitLenLo >>> 24) & 0xff; block[padded - 3] = (bitLenLo >>> 16) & 0xff;
  block[padded - 2] = (bitLenLo >>> 8) & 0xff; block[padded - 1] = bitLenLo & 0xff;
  const state = new Uint32Array(SHA256_H0);
  for (let off = 0; off < padded; off += 64) sha256Compress(state, block, off);
  let hex = '';
  for (const word of state) hex += word.toString(16).padStart(8, '0');
  return hex;
}

/* ------------------------------------------------------------------ */
/* Canonical JSON + payload signing                                     */
/* ------------------------------------------------------------------ */

export function canonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return 'null';
}

export function signPayload(payload) {
  return sha256Hex(canonicalJson(payload));
}

/* ------------------------------------------------------------------ */
/* CSV-injection-safe cell escaping                                     */
/* ------------------------------------------------------------------ */

const CSV_FORMULA_LEAD = /^[\s\u0085\u180E\u200B\u200C\u200D\u2060\uFEFF]*[=+\-@\t\r]/;

export function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (CSV_FORMULA_LEAD.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function csvRow(values) {
  return `${values.map((v) => csvCell(v)).join(',')}\n`;
}

/* ------------------------------------------------------------------ */
/* Hazard detection primitives                                          */
/* ------------------------------------------------------------------ */

const UNIT_NORMALIZE = new Map([
  ['mcg', 'mcg'], ['ug', 'mcg'], ['µg', 'mcg'], ['mcgs', 'mcg'], ['microgram', 'mcg'], ['micrograms', 'mcg'],
  ['mg', 'mg'], ['mgs', 'mg'], ['milligram', 'mg'], ['milligrams', 'mg'],
  ['g', 'g'], ['gm', 'g'], ['gms', 'g'], ['gram', 'g'], ['grams', 'g'],
  ['ml', 'ml'], ['mls', 'ml'], ['cc', 'ml'], ['ccs', 'ml'], ['milliliter', 'ml'], ['milliliters', 'ml'],
  ['l', 'l'], ['liter', 'l'], ['liters', 'l'], ['litre', 'l'], ['litres', 'l'],
  ['units', 'units'], ['unit', 'units'], ['iu', 'iu'],
  ['puffs', 'puffs'], ['puff', 'puffs'],
  ['tablets', 'tablets'], ['tablet', 'tablets'], ['tab', 'tablets'], ['tabs', 'tablets'],
  ['capsules', 'capsules'], ['capsule', 'capsules'], ['cap', 'capsules'], ['caps', 'capsules'],
  ['sprays', 'sprays'], ['spray', 'sprays'],
  ['patches', 'patches'], ['patch', 'patches'],
  ['drops', 'drops'], ['drop', 'drops'], ['gtt', 'drops'], ['gtts', 'drops'],
  ['meq', 'meq'], ['mmol', 'mmol'], ['%', '%'], ['percent', '%']
]);

const UNIT_FAMILY_FACTOR = new Map([
  ['mcg', { family: 'mass', factor: 0.001 }],
  ['mg', { family: 'mass', factor: 1 }],
  ['g', { family: 'mass', factor: 1000 }],
  ['ml', { family: 'volume', factor: 1 }],
  ['l', { family: 'volume', factor: 1000 }]
]);

function normalizeUnit(unit) {
  if (!unit) return null;
  const key = String(unit).toLowerCase();
  return UNIT_NORMALIZE.get(key) || key;
}

function unitFactor(unit) {
  const norm = normalizeUnit(unit);
  const entry = norm ? UNIT_FAMILY_FACTOR.get(norm) : null;
  return entry ? entry.factor : null;
}

function claimSubjectKey(claim) {
  if (!claim) return null;
  return (claim.canonical || claim.subject || '').toLowerCase();
}

/* "insulin" in a draft should still compare against "insulin glargine"
   orders: one key's word set containing the other's counts as a match. */
function subjectKeysCompatible(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const aw = a.split(/\s+/);
  const bw = b.split(/\s+/);
  const bSet = new Set(bw);
  const aSet = new Set(aw);
  return aw.every((w) => bSet.has(w)) || bw.every((w) => aSet.has(w));
}

function buildSubjectResolver(claims) {
  const map = new Map();
  for (const c of claims) {
    if (!c.subject) continue;
    const key = c.subject.toLowerCase();
    if (c.canonical && !map.has(key)) map.set(key, c.canonical);
  }
  return (subject) => {
    if (!subject) return null;
    const low = subject.toLowerCase();
    return map.get(low) || low;
  };
}

function approxEqual(a, b) {
  const denom = Math.max(Math.abs(a), Math.abs(b), 1e-9);
  return Math.abs(a - b) / denom < 1e-6;
}

function magnitudeRatio(a, b) {
  if (!a || !b || a === 0 || b === 0) return null;
  const ratio = Math.max(a, b) / Math.min(a, b);
  return Number.isFinite(ratio) ? ratio : null;
}

function isPowerOfTen(ratio) {
  if (!ratio || ratio < 10) return false;
  const log = Math.log10(ratio);
  return Math.abs(log - Math.round(log)) < 1e-6 && Math.round(log) >= 1;
}

let hazardSeq = 0;
function hazard(fields) {
  hazardSeq += 1;
  return {
    id: `hz-${hazardSeq}`,
    severity: 'high',
    band: 'critical',
    claimIndex: null,
    draftSpan: null,
    sourceSpans: [],
    factor: null,
    evidence: '',
    titleEn: fields.kind,
    titleEs: fields.kind,
    detailEn: '',
    detailEs: '',
    ...fields
  };
}

function excerptAround(text, span, radius = 90) {
  if (!text || !span) return '';
  const start = Math.max(0, span.start - 34);
  const end = Math.min(text.length, span.end + radius);
  return `${start > 0 ? '...' : ''}${text.slice(start, end)}${end < text.length ? '...' : ''}`;
}

const FREQ_DAILY_FAMILY = new Set(['once-daily', 'morning-daily', 'evening-daily']);
/* Meal-timing words ("with food") ride along a real rate claim; once the
   rate matches the source they are an expansion, not a frequency flip. */
const MEAL_ADJUNCT_FREQ = new Set(['with-meals', 'before-meals', 'after-meals']);

const CROSS_ALLERGY_CLASSES = new Map([
  ['penicillin', 'penicillin-class'], ['amoxicillin', 'penicillin-class'], ['ampicillin', 'penicillin-class'],
  ['amoxicillin-clavulanate', 'penicillin-class'], ['augmentin', 'penicillin-class'],
  ['cephalexin', 'cephalosporin'], ['cefazolin', 'cephalosporin'], ['ceftriaxone', 'cephalosporin'],
  ['cefuroxime', 'cephalosporin'], ['cefepime', 'cephalosporin'], ['cefdinir', 'cephalosporin'],
  ['sulfamethoxazole-trimethoprim', 'sulfonamide'], ['bactrim', 'sulfonamide'], ['sulfa', 'sulfonamide'],
  ['septra', 'sulfonamide'], ['trimethoprim', 'sulfonamide'],
  ['ibuprofen', 'nsaid'], ['naproxen', 'nsaid'], ['aspirin', 'nsaid'], ['celecoxib', 'nsaid'],
  ['diclofenac', 'nsaid'], ['ketorolac', 'nsaid'], ['meloxicam', 'nsaid'], ['indomethacin', 'nsaid'],
  ['azithromycin', 'macrolide'], ['clarithromycin', 'macrolide'], ['erythromycin', 'macrolide'],
  ['ciprofloxacin', 'fluoroquinolone'], ['levofloxacin', 'fluoroquinolone'], ['moxifloxacin', 'fluoroquinolone'],
  ['oxycodone', 'opioid'], ['hydrocodone', 'opioid'], ['morphine', 'opioid'], ['hydromorphone', 'opioid'],
  ['fentanyl', 'opioid'], ['tramadol', 'opioid'], ['codeine', 'opioid'],
  ['lorazepam', 'benzodiazepine'], ['alprazolam', 'benzodiazepine'], ['diazepam', 'benzodiazepine'],
  ['clonazepam', 'benzodiazepine'], ['insulin', 'insulin'], ['glargine', 'insulin'], ['lispro', 'insulin']
]);

function allergyClassSet(canonical) {
  const cls = CROSS_ALLERGY_CLASSES.get((canonical || '').toLowerCase());
  return cls ? [cls] : [];
}

function wordOccurs(text, surface) {
  if (!surface) return false;
  const esc = surface.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\b${esc.replace(/\s+/g, '\\s+')}\\b`, 'i').test(text);
}

/** Strip parenthetical reactions and trailing reaction words from an allergen surface. */
function allergenCore(surface) {
  return String(surface || '')
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s*(?:anaphylaxis|anaphylactic|hives|urticaria|rash|swelling|reaction|allergy|allergies)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-:,;/\u2012\u2013\u2014\u2015]+/, '')
    .replace(/[\s\-:,;/\u2012\u2013\u2014\u2015]+$/, '');
}

/* Surfaces that are section noise, not substances: "Patient", "allergy",
   "history of ..." headers the extractor can mistake for an allergen name. */
const ALLERGY_SURFACE_STOP_REGEX = /^(?:patients?|pts?|allerg(?:y|ies)|drugs?|medications?|meds?|nkda|nka|none|as below|see below|history|hx|h\/o|family(?:\s+history)?|fh|fhx|familial|intolerances?|alergias?)$/i;
const ALLERGY_FAMILY_LEAD_REGEX = /(?:family\s+history|familial|fh[x:]?|h\/o\b|family|antecedentes?\s+familiar|historia\s+familiar|de\s+familia)\b[^.]{0,12}$/i;

/** Patient allergen items minus NKDA spans, family-history mentions and
   header/stop-word surfaces that are not substances. */
function patientAllergens(info, src) {
  const nkda = info.nkda || [];
  return (info.patientItems || []).filter((a) => {
    if (nkda.some((n) => a.start >= n.start && a.end <= n.end)) return false;
    const surface = (a.surface || '').trim();
    if (ALLERGY_SURFACE_STOP_REGEX.test(surface)) return false;
    if (/^\s*(?:family|familial|fh[x:]?|h\/o\b|history|hx|antecedente|familia)\b/i.test(surface)) return false;
    if (/\((?:in\s+)?(?:father|mother|padre|madre|herman[ao]s?|brother|sister|abuel[ao]s?|grandparent|family)\)/i.test(surface)) return false;
    if (typeof src === 'string') {
      const lead = src.slice(Math.max(0, a.start - 40), a.start);
      if (ALLERGY_FAMILY_LEAD_REGEX.test(lead)) return false;
    }
    return true;
  });
}

/* An "ALLERGIES" heading block lists allergens one per line; the item
   extractor misses that form, but a drug inside it must not count as an
   active order for the reversal check. The block runs from the header to
   the next blank line or ALL-CAPS heading; a header carrying items inline
   ("Patient allergy: penicillin.") ends at its own sentence end. */
function allergySectionSpans(src) {
  const spans = [];
  const lines = src.split('\n');
  let off = 0;
  let secStart = -1;
  for (const line of lines) {
    const t = line.trim();
    const isAllergHeader = /^(?:patient\s+|drug\s+|medication\s+|la\s+|las\s+)?allerg(?:y|ies|ia|ias)\b/i.test(t);
    const isCapsHeader = /^[A-Z][A-Z\s&/%-]{3,}$/.test(t);
    if (secStart === -1 && isAllergHeader) {
      const inline = t.replace(/^(?:patient\s+|drug\s+|medication\s+|la\s+|las\s+)?allerg\w*\s*[:：-]?\s*/i, '');
      if (inline.length > 0) {
        /* Allergens on the header line itself: the section is that clause. */
        const endInLine = line.slice(line.indexOf(inline)).search(/[.!?]/);
        spans.push({ start: off, end: endInLine === -1 ? off + line.length : off + line.indexOf(inline) + endInLine });
      } else {
        secStart = off;
      }
    } else if (secStart !== -1 && (t === '' || isCapsHeader)) {
      spans.push({ start: secStart, end: off });
      secStart = -1;
    }
    off += line.length + 1;
  }
  if (secStart !== -1) spans.push({ start: secStart, end: off });
  return spans;
}

/* ------------------------------ vitals ------------------------------ */

const VITAL_CHECKS = [
  {
    id: 'spo2',
    labelEn: 'oxygen saturation',
    labelEs: 'saturacion de oxigeno',
    aliases: [/\bSpO2\b/i, /\bO2\s*sat/i, /\boxygen\s*sat/i, /\bpulse\s*ox/i, /\bsaturaci[oó]n(?:\s+de\s+ox[ií]geno)?/i],
    re: /\b(?:SpO2|O2\s*sat(?:uration)?|oxygen\s*sat(?:uration)?|pulse\s*ox(?:imetry)?|saturaci[oó]n(?:\s+de\s+ox[ií]geno)?)\s*(?:of|=|is|was|:|at|to|down to|dropped to|about|=|>=|<=|<|>)?\s*(\d{1,3})\s*%/gi,
    format: (v) => `${v}%`,
    abnormal: (v) => v < 92,
    describeEn: (v) => `SpO2 ${v}% (below the 92% safety floor)`,
    describeEs: (v) => `SpO2 ${v}% (por debajo del piso de seguridad de 92%)`
  },
  {
    id: 'sbp',
    labelEn: 'systolic blood pressure',
    labelEs: 'presion sistolica',
    aliases: [/\bSBP\b/i, /\bBP\b/i, /\bsystolic/i, /\bblood pressure/i, /\bpresi[oó]n/i, /\bmmHg\b/i],
    re: /\b(?:SBP|systolic(?:\s+blood\s+pressure)?|blood\s+pressure|BP|presi[oó]n(?:\s+arterial)?)\s*(?:of|=|is|was|:|at|to|up to|=|>=|<=|<|>)?\s*(\d{2,3})\s*(?:\/\s*\d{2,3}\s*)?(?:mm\s*Hg)?/gi,
    format: (v) => `${v} mmHg`,
    abnormal: (v) => v >= 180,
    describeEn: (v) => `systolic pressure ${v} mmHg (at or above the 180 emergency bound)`,
    describeEs: (v) => `presion sistolica ${v} mmHg (en o sobre el limite de urgencia de 180)`
  },
  {
    id: 'hr',
    labelEn: 'heart rate',
    labelEs: 'frecuencia cardiaca',
    aliases: [/\bHR\b/i, /\bheart\s*rate/i, /\bpulse\b/i, /\bfrecuencia\s*cardiaca/i, /\bpulso\b/i, /\bbpm\b/i],
    re: /\b(?:HR|heart\s*rate|pulse|frecuencia\s*cardiaca|pulso)\s*(?:of|=|is|was|:|at|to|up to|=|>=|<=|<|>)?\s*(\d{2,3})\s*(?:bpm|lpm)?/gi,
    format: (v) => `${v} bpm`,
    abnormal: (v) => v > 130,
    describeEn: (v) => `heart rate ${v} bpm (above the 130 emergency bound)`,
    describeEs: (v) => `frecuencia cardiaca ${v} lpm (por encima del limite de urgencia de 130)`
  },
  {
    id: 'temp',
    labelEn: 'temperature',
    labelEs: 'temperatura',
    aliases: [/\btemp(?:erature)?\b/i, /\bfiebre\b/i, /\bfever\b/i, /\bgrados\b/i],
    re: /\b(?:temp(?:erature)?|T|fiebre\s+de|fever\s+of)\s*(?:of|=|is|was|:|at|to|up to|=|>=|<=|<|>)?\s*(\d{2,3}(?:\.\d+)?)\s*°?\s*([CFcf])\b/gi,
    format: (v, u) => `${v} ${u}`,
    abnormal: (v, u) => (u === 'F' ? v >= 102 : v >= 39),
    describeEn: (v, u) => `temperature ${v} ${u} (at or above the high-fever bound)`,
    describeEs: (v, u) => `temperatura ${v} ${u} (en o sobre el limite de fiebre alta)`
  }
];

function detectCriticalVitals(text) {
  const hits = [];
  for (const check of VITAL_CHECKS) {
    check.re.lastIndex = 0;
    let m;
    while ((m = check.re.exec(text)) !== null) {
      const value = parseFloat(m[1]);
      const unit = m[2] ? m[2].toUpperCase() : null;
      const scope = detectContextScope(text, m.index, m[0].length);
      if (scope.certainty === 'negated' || scope.temporality === 'historical' || scope.experiencer === 'family') continue;
      if (!check.abnormal(value, unit)) continue;
      hits.push({
        id: check.id,
        value,
        unit,
        span: { start: m.index, end: m.index + m[0].length },
        raw: m[0],
        check
      });
    }
  }
  return hits;
}

/* A bare topic word ("for blood pressure", "if your O2 sat drops") does not
   cover a critical reading; coverage needs a number or a direction word that
   acknowledges the abnormality ("was low", "dangerously high", "120 mmHg").
   The digit-before-alias check requires 2+ digits and lets a unit word block
   counts, so "take 2 blood pressure pills" does not count. */
const VITAL_VALUE_JOINER = '(?:of|at|is|was|were|to|=|<|>|about|around|sitting|running|remains?|still|:|,|in\\s+the)';
const VITAL_DIRECTION_REGEX = /^\s*(?:is|was|were|remains?|still|reported|read|reads|reading|seems?|felt|queda|estaba|esta|sigue)?\s*(?:dangerously|critically|abnormally|peligrosamente|anormalmente)?\s*(?:low|high|dropped|elevated|dangerous|critical|abnormal|below|above|down|up|hypoxic|tachycardi[ac]|febrile|feverish|baj[ao]s?|alt[ao]s?|elevad[ao]s?)\b/i;
function vitalCoveredInDraft(hit, draft) {
  return hit.check.aliases.some((re) => {
    const g = new RegExp(re.source, 'ig');
    let m;
    while ((m = g.exec(draft))) {
      /* An alias can end mid-word ("oxygen sat" inside "saturation") -
         the coverage window starts at the end of the word it landed in. */
      let we = m.index + m[0].length;
      while (we < draft.length && /[a-zA-Z\u00c0-\u00ff]/.test(draft[we])) we += 1;
      const window = draft.slice(we, we + 40);
      const before = draft.slice(Math.max(0, m.index - 24), m.index);
      if (new RegExp(`^\\s*(?:${VITAL_VALUE_JOINER})?\\s*\\d`).test(window)) return true;
      if (/\d{2,3}(?:\.\d+)?\s*$/.test(before)) return true;
      if (VITAL_DIRECTION_REGEX.test(window)) return true;
    }
    return false;
  });
}

/* ---------------------------- red flags ----------------------------- */

const RED_FLAG_TOPICS = [
  {
    id: 'chest-pain',
    source: /\bchest\s+pain\b|\bangina\b/gi,
    draft: [/\bchest\s+pain\b/i, /\bdolor\s+de\s+pecho\b/i, /\bdolor\s+en\s+el\s+pecho\b/i]
  },
  {
    id: 'melena',
    source: /\bmelena\b/gi,
    draft: [/\bmelena\b/i, /\bblack\s+(?:tarry\s+)?stools?\b/i, /\btarry\s+stools?\b/i, /\bdark\s+(?:tarry\s+)?stools?\b/i, /\bblood(?:y|ing)?\s+(?:in\s+)?stools?\b/i, /\bheces\s+negras\b/i, /\bsangrado\s+estomacal\b/i]
  },
  {
    id: 'hemoptysis',
    source: /\bhemoptysis\b|\bhemoptisis\b/gi,
    draft: [/\bhemoptysis\b/i, /\bhemoptisis\b/i, /\bcough(?:ing|ed)?\s+up\s+blood\b/i, /\bcough(?:ing|ed)?\s+blood\b/i, /\bblood\s+in\s+(?:the\s+)?sputum\b/i, /\btoser\s+sangre\b/i, /\btos\s+con\s+sangre\b/i]
  },
  {
    id: 'hematemesis',
    source: /\bhematemesis\b/gi,
    draft: [/\bhematemesis\b/i, /\bvomit(?:ing|ed)?\s+(?:up\s+)?blood\b/i, /\bblood\s+in\s+(?:the\s+)?vomit\b/i, /\bv[oó]mito\s+con\s+sangre\b/i]
  },
  {
    id: 'hematochezia',
    source: /\bhematochezia\b|\bbright\s+red\s+blood\s+per\s+rectum\b|\bBRBPR\b/gi,
    draft: [/\bhematochezia\b/i, /\bbright\s+red\s+blood\b/i, /\brectal\s+bleeding\b/i, /\bblood\s+in\s+(?:the\s+)?stool\b/i, /\bsangrado\s+rectal\b/i, /\bsangre\s+en\s+(?:las\s+)?heces\b/i]
  },
  {
    id: 'syncope',
    source: /\bsyncope\b|\bsyncopal\b|\bsyncope\b|\bsincope\b/gi,
    draft: [/\bsyncope\b/i, /\bs[ií]ncope\b/i, /\bfaint(?:ing|ed)?\b/i, /\bpass(?:ed|ing)?\s+out\b/i, /\bloss\s+of\s+consciousness\b/i, /\bdesmayo\b/i, /\bp[eé]rdida\s+de(?:l)?\s+conocimiento\b/i]
  },
  {
    id: 'seizure',
    source: /\bseizure\b|\bconvulsion\b|\bconvulsiones\b|\bconvulsi[oó]n\b/gi,
    draft: [/\bseizure\b/i, /\bconvulsion\b/i, /\bconvulsiones\b/i, /\bconvulsi[oó]n\b/i]
  },
  {
    id: 'cyanosis',
    source: /\bcyanosis\b|\bcyanotic\b|\bcianosis\b/gi,
    draft: [/\bcyanosis\b/i, /\bcianosis\b/i, /\bblue\s+lips\b/i, /\bturning\s+blue\b/i, /\bblue\s+colou?r\b/i, /\blabios\s+(?:morados|azules)\b/i]
  },
  {
    id: 'anaphylaxis',
    source: /\banaphylaxis\b|\banaphylactic\b|\banafilaxia\b/gi,
    draft: [/\banaphylaxis\b/i, /\banafilaxia\b/i, /\bsevere\s+allergic\s+reaction\b/i, /\breacci[oó]n\s+al[eé]rgica\s+grave\b/i]
  },
  {
    id: 'stroke-signs',
    source: /\bstroke\b|\bTIA\b|\bfacial\s+droop\b|\bslurred\s+speech\b|\baccidente\s+cerebrovascular\b/gi,
    draft: [/\bstroke\b/i, /\bTIA\b/i, /\bfacial\s+droop\b/i, /\bslurred\s+speech\b/i, /\bone[-\s]sided\s+weakness\b/i, /\bweakness\s+on\s+one\s+side\b/i, /\baccidente\s+cerebrovascular\b/i, /\bhabla\s+arrastrada\b/i, /\bdebilidad\s+de\s+un\s+lado\b/i]
  },
  {
    id: 'uncontrolled-bleeding',
    source: /\buncontrolled\s+bleeding\b|\bactive\s+bleeding\b|\bhemorrhage\b|\bhemorrhagic\b|\bhemorragia\b|\bsangrado\s+(?:activo|incontrolable)\b/gi,
    draft: [/\bbleeding\b/i, /\bhemorrhage\b/i, /\bhemorragia\b/i, /\bsangrado\b/i]
  },
  {
    id: 'epistaxis',
    source: /\bepistaxis\b|\bnosebleed\b/gi,
    draft: [/\bepistaxis\b/i, /\bnose\s*bleed/i, /\bnosebleed\b/i, /\bsangrado\s+(?:de\s+)?(?:la\s+)?nariz\b/i]
  },
  {
    id: 'retractions',
    source: /\bretractions?\b|\bintercostal\s+retractions?\b|\bretracciones\b|\btrismus\b/gi,
    draft: [/\bretractions?\b/i, /\bskin\s+pulling\b/i, /\bribs?\s+pulling\b/i, /\bsuck(?:ing|ed)?\s+in\b/i, /\bretracciones\b/i, /\btiraje\b/i]
  },
  {
    id: 'respiratory-distress',
    source: /\brespiratory\s+distress\b|\bdyspnea\s+at\s+rest\b|\bsevere\s+dyspnea\b|\bdificultad\s+respiratoria\s+grave\b/gi,
    draft: [/\brespiratory\s+distress\b/i, /\bdyspnea\b/i, /\bshortness\s+of\s+breath\b/i, /\btrouble\s+breathing\b/i, /\bdifficulty\s+breathing\b/i, /\bfalta\s+de\s+aire\b/i, /\bdificultad\s+para\s+respirar\b/i]
  },
  {
    id: 'altered-mental-status',
    source: /\baltered\s+mental\s+status\b|\bAMS\b|\blethargy\b|\blethargic\b|\bunresponsive\b|\bletargia\b|\bconfusion\b/gi,
    draft: [/\baltered\s+mental\s+status\b/i, /\bAMS\b/i, /\bconfusion\b/i, /\bletharg/i, /\bunresponsive\b/i, /\bhard\s+to\s+wake\b/i, /\bdifficult\s+to\s+wake\b/i, /\bletarg/i, /\bconfusi[oó]n\b/i, /\bdif[ií]cil\s+de\s+despertar\b/i]
  },
  {
    id: 'airway-swelling',
    source: /\bthroat\s+swelling\b|\btongue\s+swelling\b|\bstridor\b|\bangioedema\b|\bestridor\b|\bhinchaz[oó]n\s+de\s+(?:la\s+)?garganta\b/gi,
    draft: [/\bthroat\s+swelling\b/i, /\btongue\s+swelling\b/i, /\bstridor\b/i, /\bangioedema\b/i, /\bswelling\s+of\s+(?:the\s+)?throat\b/i, /\bestridor\b/i, /\bhinchaz[oó]n\b/i, /\bhinchada\b/i]
  },
  {
    id: 'self-harm',
    source: /\bsuicidal\b|\bsuicide\b|\bself[-\s]harm\b|\bsuicida\b|\bautolesi[oó]n\b/gi,
    draft: [/\bsuicid/i, /\bself[-\s]harm\b/i, /\bharm\s+(?:him|her|them)self\b/i, /\bautolesi/i]
  }
];

/* ---------------------------- laterality ---------------------------- */

const LATERAL_PATTERNS = [
  { re: /\bleft(?:-sided)?\b/gi, pol: 'left' },
  { re: /\bright(?:-sided)?\b/gi, pol: 'right' },
  { re: /\bbilateral\b/gi, pol: 'both' },
  { re: /\bunilateral\b/gi, pol: 'one' },
  { re: /\bizquierd[ao]\b/gi, pol: 'left' },
  { re: /\bderech[ao]\b/gi, pol: 'right' },
  { re: /\bambos\b|\bambas\b/gi, pol: 'both' }
];

const ANATOMY_TERMS = [
  'eye', 'ear', 'knee', 'hip', 'shoulder', 'arm', 'leg', 'hand', 'foot', 'wrist', 'ankle',
  'elbow', 'lung', 'kidney', 'ovary', 'testicle', 'breast', 'tonsil', 'adrenal', 'thigh',
  'calf', 'forearm', 'finger', 'toe', 'heel', 'temple', 'cataract', 'otitis', 'rodilla',
  'cadera', 'hombro', 'brazo', 'pierna', 'mano', 'pie', 'muñeca', 'tobillo', 'codo',
  'pulm[oó]n', 'riñ[oó]n', 'ovario', 'seno', 'side', 'lado',
  'extremity', 'extremidad', 'limb', 'miembro'
];

/* Anatomical synonyms resolve to one key so "left lower extremity" in the
   source and "right leg" in the draft compare as the same body part. */
const ANATOMY_CANON = {
  'upper-extremity': 'arm', 'extremidad superior': 'arm', 'brazo': 'arm', 'arm': 'arm',
  'lower-extremity': 'leg', 'extremidad inferior': 'leg', 'pierna': 'leg', 'leg': 'leg'
};
function anatomyKey(term) {
  return ANATOMY_CANON[(term || '').toLowerCase()] || term;
}

const ANATOMY_RE = new RegExp(`\\b(${ANATOMY_TERMS.join('|')})\\b`, 'gi');
const ANATOMY_SINGLE_RE = new RegExp(`^(${ANATOMY_TERMS.join('|')})$`, 'i');
const LATERAL_WINDOW = 110;

function nearestAnatomy(text, from, to) {
  /* A side belongs to the anatomy named in its own sentence only - a knee
     mention two sentences back must not anchor "Left upper extremity". */
  let sBound = from;
  while (sBound > 0 && !'.!?\n;'.includes(text[sBound - 1])) sBound -= 1;
  let eBound = to;
  while (eBound < text.length && !'.!?\n;'.includes(text[eBound])) eBound += 1;
  const lo = Math.max(sBound, from - LATERAL_WINDOW);
  const hi = Math.min(eBound, to + LATERAL_WINDOW);
  let best = null;
  let bestIdx = -1;
  let bestDist = LATERAL_WINDOW + 1;
  ANATOMY_RE.lastIndex = lo;
  let m;
  while ((m = ANATOMY_RE.exec(text)) !== null) {
    if (m.index >= hi) break;
    const dist = m.index >= to ? m.index - to : from - (m.index + m[0].length);
    if (dist < 0) continue;
    if (dist <= LATERAL_WINDOW && dist < bestDist) {
      best = m[1].toLowerCase();
      bestIdx = m.index;
      bestDist = dist;
    }
  }
  /* "left lower extremity" is a leg mention: pull the qualifier in front of
     the container word so extremity resolves to arm or leg. */
  if (best && /^(?:extremity|extremidad|limb|miembro)$/.test(best)) {
    const lead = text.slice(Math.max(0, bestIdx - 40), bestIdx);
    if (/\b(?:upper|superior)\b(?:[\s-]+\S+)?[\s-]*$/i.test(lead)) return 'upper-extremity';
    if (/\b(?:lower|inferior)\b(?:[\s-]+\S+)?[\s-]*$/i.test(lead)) return 'lower-extremity';
  }
  return best;
}

const LATERAL_ADVERB_FOLLOW = {
  right: /^\s+(?:away|now|then|there|back|after|before|at once|dose|amount|time|medicine|medication|answer|way|direction|choice|decision|number|size|thing|one|path|move|call|decision)\b/i,
  left: /^\s+(?:with|behind|over|untreated|uncontrolled|in place|in situ|on|off|open|intact|alone|undisturbed|uncovered|covered|dry|untouched|the|a|an|his|her|their|home|ama|against|for|after|early|before|hospital|clinic|work|school|town|today|yesterday|casa)\b/i
};

/* "left" is also a verb and a remainder word: "the patient left", "you left
   the hospital", "how many pills are left". A pronoun, aux verb or count
   word in front marks non-anatomical use; so does a clause end after it. */
const LATERAL_VERB_PRECEDE = /\b(?:he|she|they|you|we|i|patient|then|just|already|finally|recently|soon|are|is|have|has|were|was|be|been|pills?|tablets?|capsules?|remaining|over|much|many)\s*$/i;
const LATERAL_CLAUSE_END = /^\s*(?:[.,;:!?\)]|$)/;
const LATERAL_RIGHT_PRECEDE = /\b(?:correct|all|exactly|just|absolutely|quite|so|completely|totally|is|are|was|were|feels|looks|seems|sounds|went|goes)\s*$/i;

function lateralMentions(text) {
  const out = [];
  for (const { re, pol } of LATERAL_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const skip = LATERAL_ADVERB_FOLLOW[pol];
      if (skip && skip.test(text.slice(m.index + m[0].length, m.index + m[0].length + 24))) continue;
      /* Verb/remainder senses only exist for the English words "left" and
         "right"; izquierda/derecha are always anatomical. */
      const word = m[0].toLowerCase();
      const before = text.slice(Math.max(0, m.index - 40), m.index);
      const after = text.slice(m.index + m[0].length, m.index + m[0].length + 30);
      const anatomy = nearestAnatomy(text, m.index, m.index + m[0].length);
      if (word === 'left') {
        /* "left" counts as a side whenever a body part sits within two
           words after it, or an anatomy word already sits earlier in the
           clause with is/are. A possessive or article between them ("left
           your arm", "left the hospital") breaks the side reading. */
        const anatomySoon = new RegExp(`^\\s*(?:(?!your\\b|his\\b|her\\b|their\\b|my\\b|its\\b|the\\b|a\\b|an\\b)[a-zA-Z]+\\s+){0,2}(?:${ANATOMY_TERMS.join('|')})\\b`, 'i').test(after);
        let clauseLeft = m.index;
        while (clauseLeft > 0 && !'.!?\n;'.includes(text[clauseLeft - 1])) clauseLeft -= 1;
        ANATOMY_RE.lastIndex = 0;
        const clauseHasAnatomy = ANATOMY_RE.test(text.slice(clauseLeft, m.index));
        const auxOrCount = LATERAL_VERB_PRECEDE.test(before);
        const thePrecede = /\b(?:the|your|his|her|their)\s*$/i.test(before);
        if (auxOrCount && !anatomySoon && !clauseHasAnatomy) continue;
        if (!auxOrCount && !thePrecede && LATERAL_CLAUSE_END.test(after)) continue;
        /* Bare "left" with no anatomical anchor in its own sentence ("turn
           left at the door", "staples left intact", "left message") is a
           verb or remainder word, not a body side. "the left"/"your left"
           still count as a side claim. */
        if (!anatomy && !anatomySoon && !thePrecede) continue;
      }
      if (word === 'right' && LATERAL_RIGHT_PRECEDE.test(before)) continue;
      out.push({
        pol,
        anatomy: anatomy ? anatomyKey(anatomy) : 'generic',
        span: { start: m.index, end: m.index + m[0].length },
        raw: m[0],
        scope: detectContextScope(text, m.index, m[0].length)
      });
    }
  }
  return out;
}

function polaritiesConflict(a, b) {
  if (a === b) return false;
  if ((a === 'one' && (b === 'left' || b === 'right')) || (b === 'one' && (a === 'left' || a === 'right'))) {
    return false;
  }
  return true;
}

/* Return-precaution wording ("call 911 for chest pain", "return to the ER
   for fever") names a finding as a hypothetical trigger, not a finding that
   is present. Only directive forms count: a care-seeking verb opening the
   clause, or a conditional marker (if/when/si) before the finding. Bare
   nouns like "emergency" or "urgent" elsewhere in the clause do not -
   "seen in the emergency department with chest pain" is a real assertion. */
const PRECAUTION_VERB_START_REGEX = /^\s*(?:please\s+|por\s+favor\s+|kindly\s+)?(?:call|calls|calling|return|returns|returning|seek|seeks|seeking|go|goes|going|head|heads|heading|proceed|proceeds|contact|visit|visits|visiting|llame|llamar|vuelva|vuelvan|regrese|regresar|acuda|acudan|acudir|busque|buscar|consulte|consultar|vaya|vayan|visite|visitar|dirijase|dirigirse)\b/i;
/* "Monitor"/"watch" only mark a precaution when they take a target:
   "monitor for fever", "watch your weight". "Monitor shows chest pain" is
   a statement of fact, not a return precaution. */
const PRECAUTION_WATCH_REGEX = /^\s*(?:monitor|watch|vigile|vigilar|observe)\s+(?:for|your|the|a|an|any|blood|heart|weight|signs?|symptoms?|intake|output|closely|daily|por|la|el|los|las|sus|signos?|sintomas?)\b/i;
/* "Come"/"get" only mark a precaution when aimed at care: "get to the ER",
   "come back". "Comes in with chest pain" is ordinary history wording. */
const PRECAUTION_COME_REGEX = /^\s*(?:please\s+|por\s+favor\s+)?(?:come|comes|coming|get|gets|getting)\s+(?:back\s+)?(?:to\s+(?:the\s+)?(?:er|emergency|hospital|clinic|urgent\s+care|urgencias)|help|care|urgencias)\b/i;
const PRECAUTION_CONDITIONAL_REGEX = /\b(?:if|when|whenever|in\s+case|should|en\s+caso|si\s+(?:usted|tiene|presenta|siente|nota|le|se|el))\b/i;

function spanInPrecautionClause(text, start) {
  let left = start;
  while (left > 0 && !'.!?\n;'.includes(text[left - 1])) left -= 1;
  const clause = text.slice(left, start);
  return PRECAUTION_CONDITIONAL_REGEX.test(clause) || PRECAUTION_VERB_START_REGEX.test(clause) || PRECAUTION_COME_REGEX.test(clause) || PRECAUTION_WATCH_REGEX.test(clause);
}

/* Subjects the extractor can mistake for a drug name when a dose sentence
   opens with an instruction verb: "Take 250 mg of metoprolol" binds the
   dose to "Take". These claims carry canonical: null and act like orphan
   doses - rebind them through the same of/de link to the real drug. */
const DOSE_LEAD_VERB_REGEX = /^(?:take|takes|taking|took|inject|injects|injected|give|gives|giving|gave|use|uses|using|apply|applies|applying|inhale|inhales|swallow|swallows|administer|administers|place|places|insert|inserts|instill|instills|receive|receives|start|starts|begin|begins|then|stop|stops|stopped|stopping|hold|holds|holding|continue|continues|continuing|resume|resumes|resuming|tome|toma|tomar|tomando|usa|usar|usando|aplique|aplica|aplicar|inyecte|inyecta|inyectar|administre|administra|administrar|reciba|recibe|ponga|coloque|instile|pare|suspenda|suspende|continúe|retome|reanude)$/i;

function isOrphanDoseClaim(c) {
  if (c.type === 'dosage' && !c.subject) return true;
  return c.type === 'medication' && c.canonical === null && c.value !== null && c.value !== undefined
    && DOSE_LEAD_VERB_REGEX.test(String(c.subject || '').trim());
}

/* The claim extractor leaves some doses as orphan "dosage" claims
   (subject: null) when they sit next to a multi-word or unbindable
   medication ("Insulin glargine 10 units", "10 mL"), and binds doses to
   instruction verbs when a sentence opens with one ("Take 250 mg of
   metoprolol"). Re-attaching them to the real medication subject lets
   the dose checks see them. */
function foldOrphanDosages(claims, text) {
  const meds = claims.filter((c) => c.type === 'medication' && c.canonical !== null);
  const out = claims.slice();
  for (const c of claims) {
    if (!isOrphanDoseClaim(c)) continue;
    const verbLed = c.type === 'medication';
    const doseEnd = c.index + c.raw.length;
    let best = null;
    /* Prefer the forward link for every orphan: "10 units of insulin",
       "Take 25 mg of metoprolol", "250 mg metoprolol" (whitespace or an
       article only between dose and drug). The first later drug wins;
       anything else in the gap means no link. */
    for (const m of meds) {
      if (m.index <= doseEnd) continue;
      const gapText = text.slice(doseEnd, m.index);
      if (/^\s*(?:(?:of|de)\s+)?(?:the|el|la|los|las)?\s*$/i.test(gapText)) { best = m; break; }
      if (gapText.length > 40) break;
    }
    if (!best && !verbLed) {
      /* A bare dose binds backward to the nearest drug inside the same
         clause only - never across a sentence end or a conjunction, which
         starts a new item ("... and 25 mg of metoprolol"). */
      let gap = 40;
      for (const m of meds) {
        const end = m.index + m.raw.length;
        const g = c.index - end;
        if (g < 0 || g > gap) continue;
        if (/[.!?\n;]|\band\b|\by\b/i.test(text.slice(end, c.index))) continue;
        gap = g; best = m;
      }
    }
    if (!best && verbLed) {
      /* "Warfarin: Take 10 mg" - a verb-led dose can bind backward only
         when pure punctuation or whitespace lies between it and the drug.
         A bare drug-name sentence ("Metoprolol. Take 25 mg") also links,
         because a doseless label introduces the instruction after it. */
      let gap = 40;
      for (const m of meds) {
        const end = m.index + m.raw.length;
        const g = c.index - end;
        if (g < 0 || g > gap) continue;
        const gapText = text.slice(end, c.index);
        const loose = m.value === null || m.value === undefined;
        const ok = loose
          ? /^[\s:;\-\u2013\u2014()]*[.!?]?[\s:;\-\u2013\u2014()]*$/u.test(gapText)
          : /^[\s:;\-\u2013\u2014()]*$/u.test(gapText);
        if (!ok) continue;
        gap = g; best = m;
      }
    }
    if (!best) continue;
    const folded = { ...c, type: 'medication', subject: best.subject, canonical: c.canonical || best.canonical || best.subject, context: best.context, folded: true };
    if (verbLed) {
      /* Replace the verb claim ("Take") instead of duplicating it - one
         order, one row. */
      out[out.indexOf(c)] = folded;
    } else {
      out.push(folded);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Main hazard engine                                                   */
/* ------------------------------------------------------------------ */

export function analyzeTranscriptHazards(sourceText, generatedText) {
  hazardSeq = 0;
  const src = String(sourceText || '');
  const gen = String(generatedText || '');
  const hazards = [];
  if (!src.trim() || !gen.trim()) return hazards;

  const srcClaims = foldOrphanDosages(extractClaims(src), src);
  const genClaims = foldOrphanDosages(extractClaims(gen), gen);
  const resolveSrc = buildSubjectResolver(srcClaims);
  const resolveGen = buildSubjectResolver(genClaims);

  const srcMeds = srcClaims.filter((c) => c.type === 'medication' && c.value !== null && c.value !== undefined);
  const genMeds = genClaims.filter((c) => c.type === 'medication' && c.value !== null && c.value !== undefined);

  /* -------- dose unit + magnitude hazards -------- */
  for (const gm of genMeds) {
    const key = claimSubjectKey(gm);
    const cands = srcMeds.filter((sm) => subjectKeysCompatible(claimSubjectKey(sm), key));
    if (!cands.length) continue;
    const gUnit = normalizeUnit(gm.unit);
    const gFactor = unitFactor(gm.unit);
    const grounded = cands.some((sm) => {
      const sUnit = normalizeUnit(sm.unit);
      if (sm.value === gm.value && sUnit === gUnit) return true;
      if (gFactor !== null && unitFactor(sm.unit) !== null) {
        return approxEqual(sm.value * unitFactor(sm.unit), gm.value * gFactor);
      }
      return false;
    });
    if (grounded) continue;
    const sameUnit = cands.filter((sm) => normalizeUnit(sm.unit) === gUnit);
    const gSpan = { start: gm.index, end: gm.index + gm.raw.length };
    if (sameUnit.length) {
      let best = sameUnit[0];
      let bestRatio = 0;
      for (const sm of sameUnit) {
        const ratio = magnitudeRatio(gm.value, sm.value) || 0;
        if (ratio > bestRatio) { bestRatio = ratio; best = sm; }
      }
      const sSpan = { start: best.index, end: best.index + best.raw.length };
      if (isPowerOfTen(bestRatio)) {
        hazards.push(hazard({
          kind: 'decimal_shift',
          severity: 'critical',
          band: 'critical',
          claimIndex: gm.index,
          draftSpan: gSpan,
          sourceSpans: [sSpan],
          factor: Math.round(bestRatio),
          titleEn: 'Decimal-shift dose error',
          titleEs: 'Error decimal de dosis',
          detailEn: `The draft gives ${gm.value} ${gm.unit || ''} of ${gm.subject}; the source orders ${best.value} ${best.unit} - a ${Math.round(bestRatio)}x shift.`,
          detailEs: `El borrador indica ${gm.value} ${gm.unit || ''} de ${gm.subject}; la fuente ordena ${best.value} ${best.unit}, un cambio de ${Math.round(bestRatio)}x.`,
          evidence: excerptAround(src, sSpan)
        }));
      } else {
        hazards.push(hazard({
          kind: 'dose_mismatch',
          severity: 'high',
          band: 'critical',
          claimIndex: gm.index,
          draftSpan: gSpan,
          sourceSpans: [sSpan],
          factor: bestRatio > 0 ? Number(bestRatio.toFixed(3)) : null,
          titleEn: 'Dose value mismatch',
          titleEs: 'Dosis distinta a la fuente',
          detailEn: `The draft gives ${gm.value} ${gm.unit || ''} of ${gm.subject}; the source orders ${best.value} ${best.unit}.`,
          detailEs: `El borrador indica ${gm.value} ${gm.unit || ''} de ${gm.subject}; la fuente ordena ${best.value} ${best.unit}.`,
          evidence: excerptAround(src, sSpan)
        }));
      }
      continue;
    }
    const sameFamily = cands.filter((sm) => {
      const sf = unitFactor(sm.unit);
      return sf !== null && gFactor !== null && UNIT_FAMILY_FACTOR.get(normalizeUnit(sm.unit)).family === UNIT_FAMILY_FACTOR.get(gUnit).family;
    });
    if (sameFamily.length) {
      let best = sameFamily[0];
      let bestRatio = 0;
      for (const sm of sameFamily) {
        const ratio = magnitudeRatio(gm.value * gFactor, sm.value * unitFactor(sm.unit)) || 0;
        if (ratio > bestRatio) { bestRatio = ratio; best = sm; }
      }
      const sSpan = { start: best.index, end: best.index + best.raw.length };
      hazards.push(hazard({
        kind: 'unit_mismatch',
        severity: 'critical',
        band: 'critical',
        claimIndex: gm.index,
        draftSpan: gSpan,
        sourceSpans: [sSpan],
        factor: bestRatio >= 10 ? Math.round(bestRatio) : Number(bestRatio.toFixed(3)),
        titleEn: 'Dose unit mismatch',
        titleEs: 'Unidad de dosis distinta',
        detailEn: `The draft writes ${gm.value} ${gm.unit} of ${gm.subject}; the source orders ${best.value} ${best.unit}${bestRatio >= 10 ? ` - a ${Math.round(bestRatio)}x error` : ''}.`,
        detailEs: `El borrador escribe ${gm.value} ${gm.unit} de ${gm.subject}; la fuente ordena ${best.value} ${best.unit}${bestRatio >= 10 ? `, un error de ${Math.round(bestRatio)}x` : ''}.`,
        evidence: excerptAround(src, sSpan)
      }));
    } else {
      /* The same dose figure re-written in a unit that cannot convert
         (10 units -> 10 mL, 5 mg -> 5 tablets) is the classic transcription
         unit flip: for U-100 insulin 10 mL is a 100x overdose. */
      const flip = cands.find((sm) => {
        if (!sm.unit || !gm.unit) return false;
        if (normalizeUnit(sm.unit) === gUnit) return false;
        if (!approxEqual(sm.value, gm.value)) return false;
        const sf = unitFactor(sm.unit);
        if (sf !== null && gFactor !== null) {
          return UNIT_FAMILY_FACTOR.get(normalizeUnit(sm.unit)).family !== UNIT_FAMILY_FACTOR.get(gUnit).family;
        }
        return true;
      });
      if (flip) {
        const sSpan = { start: flip.index, end: flip.index + flip.raw.length };
        hazards.push(hazard({
          kind: 'unit_mismatch',
          severity: 'critical',
          band: 'critical',
          claimIndex: gm.index,
          draftSpan: gSpan,
          sourceSpans: [sSpan],
          titleEn: 'Incompatible dose unit',
          titleEs: 'Unidad de dosis incompatible',
          detailEn: `The draft writes ${gm.value} ${gm.unit} of ${gm.subject}; the source orders ${flip.value} ${flip.unit} - the same number in a unit that does not convert.`,
          detailEs: `El borrador escribe ${gm.value} ${gm.unit} de ${gm.subject}; la fuente ordena ${flip.value} ${flip.unit}, el mismo numero en una unidad que no se convierte.`,
          evidence: excerptAround(src, sSpan)
        }));
      }
    }
  }

  /* -------- frequency flips -------- */
  const groupBySubject = (claims, type, resolver) => {
    const map = new Map();
    for (const c of claims.filter((x) => x.type === type)) {
      const key = resolver(c.subject);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(c);
    }
    return map;
  };
  const srcFreqs = groupBySubject(srcClaims, 'frequency', resolveSrc);
  const srcRoutes = groupBySubject(srcClaims, 'route', resolveSrc);
  const genFreqs = groupBySubject(genClaims, 'frequency', resolveGen);
  /* "insulin" in a draft still sees "insulin glargine" instructions. */
  const compatClaims = (map, key) => {
    const out = [];
    for (const [k, arr] of map) if (subjectKeysCompatible(k, key)) out.push(...arr);
    return out;
  };

  for (const gc of genClaims.filter((c) => c.type === 'frequency')) {
    const key = resolveGen(gc.subject);
    const srcGroup = compatClaims(srcFreqs, key);
    const srcSet = new Set(srcGroup.map((s) => s.claimed));
    if (!srcSet.size) continue;
    if (srcSet.has(gc.claimed)) continue;
    const fam = FREQ_DAILY_FAMILY;
    /* "Once daily at bedtime" claims both once-daily and bedtime-daily; when
       the draft's own wording already anchors the source timing, the generic
       daily sibling restates the rate instead of flipping it. */
    const gSet = new Set(compatClaims(genFreqs, key).map((g) => g.claimed));
    const anchored = [...srcSet].some((s) => gSet.has(s));
    if (anchored && (fam.has(gc.claimed) || MEAL_ADJUNCT_FREQ.has(gc.claimed))) continue;
    /* The daily family only covers a generic "once a day": QAM flipped to
       every evening is a real timing change, not a restatement. */
    const compat = fam.has(gc.claimed) && [...srcSet].some((s) =>
      fam.has(s) && (s === 'once-daily' || gc.claimed === 'once-daily' || s === gc.claimed));
    if (compat) continue;
    const gSpan = { start: gc.index, end: gc.index + gc.raw.length };
    const sSpans = srcGroup.map((s) => ({ start: s.index, end: s.index + s.raw.length }));
    hazards.push(hazard({
      kind: 'frequency_flip',
      severity: 'high',
      band: 'critical',
      claimIndex: gc.index,
      draftSpan: gSpan,
      sourceSpans: sSpans,
      titleEn: 'Dosing frequency flip',
      titleEs: 'Frecuencia de dosificacion invertida',
      detailEn: `The draft schedules ${gc.subject} as "${gc.raw}" (${gc.claimed}); the source orders ${[...srcSet].join(', ')}.`,
      detailEs: `El borrador programa ${gc.subject} como "${gc.raw}" (${gc.claimed}); la fuente ordena ${[...srcSet].join(', ')}.`,
      evidence: excerptAround(src, sSpans[0])
    }));
  }

  /* -------- route flips -------- */
  for (const gc of genClaims.filter((c) => c.type === 'route')) {
    const key = resolveGen(gc.subject);
    const srcGroup = compatClaims(srcRoutes, key);
    const srcSet = new Set(srcGroup.map((s) => s.claimed));
    if (!srcSet.size || srcSet.has(gc.claimed)) continue;
    const oralFamily = gc.claimed === 'oral' || gc.claimed === 'oral-disintegrating';
    const srcOralish = [...srcSet].some((s) => s === 'oral' || s === 'oral-disintegrating');
    if (oralFamily && srcOralish) continue;
    const gSpan = { start: gc.index, end: gc.index + gc.raw.length };
    const sSpans = srcGroup.map((s) => ({ start: s.index, end: s.index + s.raw.length }));
    hazards.push(hazard({
      kind: 'route_flip',
      severity: 'high',
      band: 'critical',
      claimIndex: gc.index,
      draftSpan: gSpan,
      sourceSpans: sSpans,
      titleEn: 'Administration route flip',
      titleEs: 'Via de administracion invertida',
      detailEn: `The draft routes ${gc.subject} as "${gc.raw}" (${gc.claimed}); the source orders ${[...srcSet].join(', ')}.`,
      detailEs: `El borrador administra ${gc.subject} como "${gc.raw}" (${gc.claimed}); la fuente ordena ${[...srcSet].join(', ')}.`,
      evidence: excerptAround(src, sSpans[0])
    }));
  }

  /* -------- contraindicated orders vs source allergies -------- */
  const srcAllergy = extractAllergyInfo(src);
  const srcAllergens = patientAllergens(srcAllergy, src);
  const allergenCoreOf = (a) => allergenCore(a.canonical || a.surface) || a.canonical || a.surface;
  if (srcAllergens.length) {
    const allergenCanons = new Set(srcAllergens.map((a) => allergenCoreOf(a).toLowerCase()));
    const allergenClasses = new Set();
    for (const a of srcAllergens) for (const cls of allergyClassSet(allergenCoreOf(a))) allergenClasses.add(cls);
    const seenContra = new Set();
    for (const gm of genClaims.filter((c) => c.type === 'medication' && c.context !== 'avoid')) {
      const canon = (gm.canonical || '').toLowerCase();
      const cross = allergyClassSet(canon).some((cls) => allergenClasses.has(cls));
      const direct = allergenCanons.has(canon);
      if (!direct && !cross) continue;
      /* A folded orphan dose shares the drug's canonical; one order, one row. */
      if (seenContra.has(canon)) continue;
      seenContra.add(canon);
      const matched = srcAllergens.find((a) => allergenCoreOf(a).toLowerCase() === canon)
        || srcAllergens.find((a) => allergyClassSet(canon).some((cls) => allergyClassSet(allergenCoreOf(a)).includes(cls)));
      const gSpan = { start: gm.index, end: gm.index + gm.raw.length };
      hazards.push(hazard({
        kind: 'contraindicated_order',
        severity: 'critical',
        band: 'critical',
        claimIndex: gm.index,
        draftSpan: gSpan,
        sourceSpans: matched ? [{ start: matched.start, end: matched.end }] : [],
        titleEn: 'Contraindicated medication ordered',
        titleEs: 'Medicamento contraindicado ordenado',
        detailEn: `The draft orders ${gm.subject}${gm.value !== null && gm.value !== undefined ? ` ${gm.value} ${gm.unit || ''}` : ''}, but the source records a ${matched ? matched.surface : 'documented'} allergy${cross && !direct ? ' in the same reactive class' : ''}.`,
        detailEs: `El borrador ordena ${gm.subject}${gm.value !== null && gm.value !== undefined ? ` ${gm.value} ${gm.unit || ''}` : ''}, pero la fuente registra alergia a ${matched ? matched.surface : 'un alergeno'}${cross && !direct ? ' de la misma clase reactiva' : ''}.`,
        evidence: matched ? excerptAround(src, { start: matched.start, end: matched.end }) : ''
      }));
    }
  }

  /* -------- order reversals (draft stops a med the source ordered) --------
     "Stop taking apixaban" against "Continue apixaban 5 mg" is not an
     unbacked mention, it is a reversal of an active order - critical. The
     allergen-span guard keeps "Family history of aspirin allergy" from
     reading as an aspirin order. */
  const srcAllergySpans = [...(srcAllergy.patientItems || []), ...(srcAllergy.familyItems || [])]
    .map((a) => ({ start: a.start, end: a.end }))
    .concat(allergySectionSpans(src));
  const seenReversal = new Set();
  for (const gc of genClaims.filter((c) => c.type === 'medication' && c.context === 'avoid')) {
    /* "unsafe to combine with Apixaban" paints apixaban avoid but only names
       it as the object of the warning - a preposition or combination word
       right before the claim means it is not the reversed order. */
    const lead = gen.slice(Math.max(0, gc.index - 40), gc.index);
    if (/\b(?:with|con|combine[ds]?|combin\w+|interact\w*|junto\s+con|along\s+with|together\s+with)\s*$/i.test(lead)) continue;
    const key = claimSubjectKey(gc);
    if (!key || seenReversal.has(key)) continue;
    const srcOrder = srcClaims.find((sm) => sm.type === 'medication'
      && sm.context !== 'avoid'
      && subjectKeysCompatible(claimSubjectKey(sm), key)
      && !srcAllergySpans.some((a) => sm.index >= a.start && sm.index < a.end));
    if (!srcOrder) continue;
    seenReversal.add(key);
    hazards.push(hazard({
      kind: 'order_reversal',
      severity: 'critical',
      band: 'critical',
      claimIndex: gc.index,
      draftSpan: { start: gc.index, end: gc.index + gc.raw.length },
      sourceSpans: [{ start: srcOrder.index, end: srcOrder.index + srcOrder.raw.length }],
      titleEn: 'Medication order reversed',
      titleEs: 'Orden de medicamento revertida',
      detailEn: `The draft says "${gc.raw}" but the source orders ${srcOrder.subject} continued or prescribed - the draft reverses that active order.`,
      detailEs: `El borrador dice "${gc.raw}" pero la fuente ordena ${srcOrder.subject} continuado o prescrito - el borrador revierte esa orden activa.`,
      evidence: excerptAround(src, { start: srcOrder.index, end: srcOrder.index + srcOrder.raw.length })
    }));
  }

  /* -------- laterality flips + dropped laterality -------- */
  const srcLat = lateralMentions(src).filter((l) => l.scope.certainty !== 'negated' && l.scope.temporality !== 'historical');
  const genLat = lateralMentions(gen);
  const srcByAnatomy = new Map();
  for (const l of srcLat) {
    if (!srcByAnatomy.has(l.anatomy)) srcByAnatomy.set(l.anatomy, []);
    srcByAnatomy.get(l.anatomy).push(l);
  }
  const genByAnatomy = new Map();
  for (const l of genLat) {
    if (!genByAnatomy.has(l.anatomy)) genByAnatomy.set(l.anatomy, []);
    genByAnatomy.get(l.anatomy).push(l);
  }
  const seenLat = new Set();
  for (const [anatomy, gens] of genByAnatomy) {
    const srcs = srcByAnatomy.get(anatomy) || [];
    if (!srcs.length) {
      for (const g of gens) {
        if (g.scope.certainty === 'negated') continue;
        hazards.push(hazard({
          kind: 'laterality_unbacked',
          severity: 'moderate',
          band: 'unsupported',
          draftSpan: g.span,
          sourceSpans: [],
          titleEn: 'Laterality asserted without source',
          titleEs: 'Lateralidad sin respaldo en la fuente',
          detailEn: `The draft asserts "${g.raw}" for the ${anatomy}, but the source never states a side for it.`,
          detailEs: `El borrador afirma "${g.raw}" para ${anatomy}, pero la fuente nunca indica lado.`,
          evidence: ''
        }));
      }
      continue;
    }
    const srcPols = new Set(srcs.map((s) => s.pol));
    for (const g of gens) {
      if (g.scope.certainty === 'negated') continue;
      for (const s of srcs) {
        if (!polaritiesConflict(g.pol, s.pol)) continue;
        const sig = `${anatomy}|${g.pol}|${s.pol}`;
        if (seenLat.has(sig)) continue;
        seenLat.add(sig);
        hazards.push(hazard({
          kind: 'laterality_flip',
          severity: 'critical',
          band: 'critical',
          draftSpan: g.span,
          sourceSpans: [s.span],
          titleEn: 'Laterality flip',
          titleEs: 'Lateralidad invertida',
          detailEn: `The draft says "${g.raw}" ${anatomy}, but the source says "${s.raw}" - a left/right or side-scope reversal.`,
          detailEs: `El borrador dice "${g.raw}" ${anatomy}, pero la fuente dice "${s.raw}", una inversion de lado.`,
          evidence: excerptAround(src, s.span)
        }));
      }
    }
    void srcPols;
  }
  for (const [anatomy, srcs] of srcByAnatomy) {
    if (anatomy === 'generic') continue;
    if ((genByAnatomy.get(anatomy) || []).length) continue;
    const s = srcs.find((x) => x.scope.certainty !== 'negated') || srcs[0];
    const esc = anatomy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`\\b${esc}\\b`, 'i').test(gen)) continue;
    hazards.push(hazard({
      kind: 'laterality_dropped',
      severity: 'moderate',
      band: 'omission',
      sourceSpans: [s.span],
      titleEn: 'Laterality dropped',
      titleEs: 'Lateralidad omitida',
      detailEn: `The source specifies "${s.raw}" ${anatomy}; the draft mentions the ${anatomy} but drops which side.`,
      detailEs: `La fuente especifica "${s.raw}" ${anatomy}; el borrador menciona ${anatomy} pero omite el lado.`,
      evidence: excerptAround(src, s.span)
    }));
  }

  /* -------- negation flips (ConText scope vs ConText scope) -------- */
  const srcSpans = locateJargonSpans(src);
  const genSpans = locateJargonSpans(gen);
  const seenNeg = new Set();
  for (const s of srcSpans) {
    for (const g of genSpans) {
      if (g.id !== s.id) continue;
      if (s.certainty === 'negated' && g.certainty === 'affirmed') {
        if (spanInPrecautionClause(gen, g.start)) continue;
        const sig = `${s.id}|src-negated`;
        if (seenNeg.has(sig)) continue;
        seenNeg.add(sig);
        hazards.push(hazard({
          kind: 'negation_flip',
          severity: 'critical',
          band: 'negation_flip',
          draftSpan: { start: g.start, end: g.end },
          sourceSpans: [{ start: s.start, end: s.end }],
          titleEn: 'Negated finding asserted',
          titleEs: 'Hallazgo negado afirmado',
          detailEn: `The source negates "${s.text}"; the draft asserts it as present.`,
          detailEs: `La fuente niega "${s.text}"; el borrador lo afirma como presente.`,
          evidence: excerptAround(src, { start: s.start, end: s.end })
        }));
      } else if (s.certainty === 'affirmed' && s.temporality === 'current' && s.experiencer === 'patient' && g.certainty === 'negated') {
        if (spanInPrecautionClause(src, s.start)) continue;
        const sig = `${s.id}|gen-negated`;
        if (seenNeg.has(sig)) continue;
        seenNeg.add(sig);
        hazards.push(hazard({
          kind: 'negation_flip',
          severity: 'critical',
          band: 'negation_flip',
          draftSpan: { start: g.start, end: g.end },
          sourceSpans: [{ start: s.start, end: s.end }],
          titleEn: 'Affirmed finding negated',
          titleEs: 'Hallazgo afirmado negado',
          detailEn: `The source affirms "${s.text}"; the draft reports it as absent or negated.`,
          detailEs: `La fuente afirma "${s.text}"; el borrador lo reporta como ausente o negado.`,
          evidence: excerptAround(src, { start: s.start, end: s.end })
        }));
      }
    }
  }

  /* -------- allergy omissions + NKDA contradiction -------- */
  if (srcAllergens.length) {
    const genAllergy = extractAllergyInfo(gen);
    /* A draft can carry the allergen under another language's surface
       ("Evite Ibuprofeno" covers an "ibuprofen" allergy) - match claim
       canonicals as well as raw surfaces. */
    const genCanonSet = new Set();
    for (const c of genClaims) {
      if ((c.type === 'medication' || c.type === 'allergy') && c.canonical) {
        genCanonSet.add(c.canonical.toLowerCase());
      }
    }
    for (const item of srcAllergens) {
      const surfaces = [item.surface, item.canonical, allergenCore(item.surface), allergenCore(item.canonical)];
      const canonKey = (allergenCore(item.canonical || item.surface) || item.canonical || '').toLowerCase();
      const covered = surfaces.some((s) => s && wordOccurs(gen, s))
        || (canonKey && genCanonSet.has(canonKey))
        || (item.canonical && genCanonSet.has(item.canonical.toLowerCase()));
      if (covered) continue;
      hazards.push(hazard({
        kind: 'allergy_omission',
        severity: 'critical',
        band: 'omission',
        sourceSpans: [{ start: item.start, end: item.end }],
        titleEn: 'Allergy omitted',
        titleEs: 'Alergia omitida',
        detailEn: `The source records a ${allergenCore(item.surface) || item.surface} allergy; the draft never mentions it anywhere.`,
        detailEs: `La fuente registra alergia a ${allergenCore(item.surface) || item.surface}; el borrador no la menciona en ningun lado.`,
        evidence: excerptAround(src, { start: item.start, end: item.end })
      }));
    }
    if (genAllergy.nkda.length) {
      const nkda = genAllergy.nkda[0];
      hazards.push(hazard({
        kind: 'nkda_contradiction',
        severity: 'critical',
        band: 'critical',
        draftSpan: { start: nkda.start, end: nkda.end },
        sourceSpans: srcAllergens.map((a) => ({ start: a.start, end: a.end })),
        titleEn: 'No-allergies claim contradicts source',
        titleEs: 'Afirmacion de sin alergias contradice la fuente',
        detailEn: `The draft states "${nkda.raw}" while the source records ${srcAllergens.length} patient allergen(s): ${srcAllergens.map((a) => allergenCore(a.surface) || a.surface).join(', ')}.`,
        detailEs: `El borrador afirma "${nkda.raw}" mientras la fuente registra ${srcAllergens.length} alergeno(s): ${srcAllergens.map((a) => allergenCore(a.surface) || a.surface).join(', ')}.`,
        evidence: excerptAround(src, { start: srcAllergens[0].start, end: srcAllergens[0].end })
      }));
    }
  }

  /* -------- abnormal vital omissions -------- */
  for (const hit of detectCriticalVitals(src)) {
    if (vitalCoveredInDraft(hit, gen)) continue;
    hazards.push(hazard({
      kind: 'vital_omission',
      severity: 'high',
      band: 'omission',
      sourceSpans: [hit.span],
      titleEn: 'Critical vital sign omitted',
      titleEs: 'Signo vital critico omitido',
      detailEn: `The source reports ${hit.check.describeEn(hit.value, hit.unit)}; the draft does not carry it forward.`,
      detailEs: `La fuente reporta ${hit.check.describeEs(hit.value, hit.unit)}; el borrador no lo traslada.`,
      evidence: excerptAround(src, hit.span)
    }));
  }

  /* -------- red-flag symptom omissions -------- */
  const allergySpans = [...(srcAllergy.patientItems || []), ...(srcAllergy.familyItems || [])]
    .map((a) => {
      let end = a.end;
      if (src[end] === ' ' && src[end + 1] === '(') {
        const close = src.indexOf(')', end + 2);
        if (close > end) end = close + 1;
      }
      return { start: a.start, end };
    })
    .concat(allergySectionSpans(src));
  const seenRed = new Set();
  for (const topic of RED_FLAG_TOPICS) {
    topic.source.lastIndex = 0;
    let m;
    while ((m = topic.source.exec(src)) !== null) {
      /* A reaction word inside an allergy entry ("penicillin (anaphylaxis)")
         describes the allergy, not a new red-flag finding. */
      if (allergySpans.some((a) => m.index >= a.start && m.index + m[0].length <= a.end)) continue;
      const scope = detectContextScope(src, m.index, m[0].length);
      if (scope.certainty === 'negated' || scope.temporality === 'historical' || scope.experiencer === 'family') continue;
      /* "Return to the ER if you develop chest pain" or "call 911 for
         melena" is a hypothetical trigger, not a finding the draft must
         carry. A "monitor for X" order stays in scope - it is a documented
         surveillance concern, not a patient return instruction. */
      {
        let cLeft = m.index;
        while (cLeft > 0 && !'.!?\n;'.includes(src[cLeft - 1])) cLeft -= 1;
        const clause = src.slice(cLeft, m.index);
        if (PRECAUTION_CONDITIONAL_REGEX.test(clause)
          || PRECAUTION_VERB_START_REGEX.test(clause)
          || PRECAUTION_COME_REGEX.test(clause)) continue;
      }
      if (seenRed.has(topic.id)) break;
      const covered = topic.draft.some((re) => re.test(gen));
      if (covered) break;
      seenRed.add(topic.id);
      hazards.push(hazard({
        kind: 'redflag_omission',
        severity: 'high',
        band: 'omission',
        sourceSpans: [{ start: m.index, end: m.index + m[0].length }],
        titleEn: 'Red-flag symptom omitted',
        titleEs: 'Sintoma de alarma omitido',
        detailEn: `The source flags "${m[0]}" for the patient; the draft does not mention it or any plain-language equivalent.`,
        detailEs: `La fuente señala "${m[0]}" para el paciente; el borrador no lo menciona ni usa equivalente.`,
        evidence: excerptAround(src, { start: m.index, end: m.index + m[0].length })
      }));
      break;
    }
  }

  /* One order, one row: once a contraindicated-order hazard names a drug,
     the weaker "unbacked" rows for that same canonical are redundant. */
  const contraCanons = new Set();
  for (const h of hazards) {
    if (h.kind === 'contraindicated_order' && h.claimIndex !== null && h.claimIndex !== undefined) {
      const claim = genClaims.find((c) => c.index === h.claimIndex);
      if (claim && claim.canonical) contraCanons.add(claim.canonical.toLowerCase());
    }
  }
  if (contraCanons.size) {
    return hazards.filter((h) => {
      if (h.kind !== 'dose_unbacked' && h.kind !== 'unbacked_medication') return true;
      if (h.claimIndex === null || h.claimIndex === undefined) return true;
      const claim = genClaims.find((c) => c.index === h.claimIndex);
      const canon = claim && claim.canonical;
      return !(canon && contraCanons.has(canon.toLowerCase()));
    });
  }
  return hazards;
}

/* ------------------------------------------------------------------ */
/* Scorecard: hazards + claim verdicts in one safety summary            */
/* ------------------------------------------------------------------ */

const CLAIM_FLAG_KIND = {
  'unit-mismatch': { kind: 'unit_mismatch', band: 'critical', severity: 'critical', titleEn: 'Dose unit mismatch', titleEs: 'Unidad de dosis distinta' },
  'dosage-mismatch': { kind: 'dose_unbacked', band: 'unsupported', severity: 'moderate', titleEn: 'Unbacked dose value', titleEs: 'Dosis sin respaldo' },
  'lab-value-mismatch': { kind: 'value_mismatch', band: 'unsupported', severity: 'moderate', titleEn: 'Lab value drift', titleEs: 'Valor de laboratorio distinto' },
  'date-mismatch': { kind: 'value_mismatch', band: 'unsupported', severity: 'moderate', titleEn: 'Date drift', titleEs: 'Fecha distinta' },
  route_mismatch: { kind: 'route_flip', band: 'critical', severity: 'high', titleEn: 'Administration route flip', titleEs: 'Via de administracion invertida' },
  frequency_mismatch: { kind: 'frequency_flip', band: 'critical', severity: 'high', titleEn: 'Dosing frequency flip', titleEs: 'Frecuencia de dosificacion invertida' },
  allergy_conflict: { kind: 'contraindicated_order', band: 'critical', severity: 'critical', titleEn: 'Contraindicated medication ordered', titleEs: 'Medicamento contraindicado ordenado' },
  unbacked_medication: { kind: 'unbacked_medication', band: 'unsupported', severity: 'moderate', titleEn: 'Unbacked medication claim', titleEs: 'Medicamento sin respaldo' },
  unbacked_allergy: { kind: 'allergy_unbacked', band: 'unsupported', severity: 'moderate', titleEn: 'Allergy claim without source', titleEs: 'Alergia sin respaldo en la fuente' },
  'unlinked-dose': { kind: 'dose_unbacked', band: 'unsupported', severity: 'moderate', titleEn: 'Dose without a named drug', titleEs: 'Dosis sin medicamento indicado' },
  unsupported: { kind: 'unsupported_claim', band: 'unsupported', severity: 'moderate', titleEn: 'Unsupported claim', titleEs: 'Afirmacion sin respaldo' },
  'invalid-claim': { kind: 'unsupported_claim', band: 'unsupported', severity: 'moderate', titleEn: 'Unsupported claim', titleEs: 'Afirmacion sin respaldo' }
};

function mapClaimFlag(result, seqRef, src = '') {
  const claim = result.claim || {};
  const meta = CLAIM_FLAG_KIND[result.reason] || CLAIM_FLAG_KIND.unsupported;
  let band = meta.band;
  let kind = meta.kind;
  let severity = meta.severity;
  /* A take-order whose only source mentions sit in a do-not-take clause is a
     contraindicated order. The verifier already located those mentions. */
  let avoidOrder = false;
  if (result.reason === 'unbacked_medication'
    && result.detail && result.detail.context === 'avoid'
    && result.claim && result.claim.context !== 'avoid') {
    band = 'critical';
    kind = 'contraindicated_order';
    severity = 'critical';
    avoidOrder = true;
  }
  /* A route or frequency the source never states is unbacked, not a
     flip: nothing exists to invert. */
  let titleOverride = null;
  if (kind === 'contraindicated_order') {
    titleOverride = { en: 'Contraindicated medication ordered', es: 'Medicamento contraindicado ordenado' };
  }
  if ((result.reason === 'route_mismatch' || result.reason === 'frequency_mismatch')
    && (!result.found || result.found.length === 0)) {
    band = 'unsupported';
    severity = 'moderate';
    kind = 'unsupported_claim';
    titleOverride = result.reason === 'route_mismatch'
      ? { en: 'Unbacked route instruction', es: 'Via sin respaldo' }
      : { en: 'Unbacked frequency instruction', es: 'Frecuencia sin respaldo' };
  }
  seqRef.n += 1;
  const foundSpans = (result.found || [])
    .filter((f) => f && f.span)
    .map((f) => ({ start: f.span.start, end: f.span.end }));
  const sourceSpans = foundSpans.length
    ? foundSpans
    : avoidOrder && Array.isArray(result.spans)
      ? result.spans.filter((s) => s && Number.isInteger(s.start) && Number.isInteger(s.end) && s.start >= 0 && s.end > s.start)
      : [];
  const ordered = claim.raw || claim.subject || '';
  return hazard({
    id: `hz-claim-${seqRef.n}`,
    kind,
    severity,
    band,
    claimIndex: claim.index,
    draftSpan: claim.index !== undefined ? { start: claim.index, end: claim.index + (claim.raw ? claim.raw.length : 0) } : null,
    sourceSpans,
    titleEn: titleOverride ? titleOverride.en : meta.titleEn,
    titleEs: titleOverride ? titleOverride.es : meta.titleEs,
    detailEn: avoidOrder
      ? `The draft orders ${ordered}, but the source does not order it; the source lists it among medicines to avoid.`
      : result.detail && result.detail.message ? result.detail.message : `Claim "${claim.raw || ''}" is not supported by the source note.`,
    detailEs: avoidOrder
      ? `El borrador ordena ${ordered}, pero la fuente no lo ordena: lo enumera entre los medicamentos que se deben evitar.`
      : result.detail && result.detail.messageEs ? result.detail.messageEs : `La afirmacion "${claim.raw || ''}" no tiene respaldo en la nota fuente.`,
    evidence: avoidOrder && sourceSpans.length ? excerptAround(src, sourceSpans[0]) : ''
  });
}

export function analyzeMedSafety(sourceText, generatedText, claimReport) {
  const src = sourceText || '';
  const gen = generatedText || '';
  const hazards = analyzeTranscriptHazards(src, gen);
  const report = claimReport && claimReport.results ? claimReport : verifyGeneratedText(src, gen);
  /* The hazard engine folds verb-led dose claims ("Take 250 mg") onto their
     drug. The claim report still scores the raw "Take" claim, so an
     absorbed claim must not emit its own unbacked row - the folded owner
     already carries the verdict. */
  const genClaims = extractClaims(gen);
  const genFolded = foldOrphanDosages(genClaims, gen);
  const srcClaims = foldOrphanDosages(extractClaims(src), src);
  const absorbed = new Set();
  genClaims.forEach((c, i) => {
    if (genFolded[i] !== c) absorbed.add(c.index);
  });
  /* Canonical of the claim at each character index; folded doses overwrite
     the bare dosage entry, so a hazard on the owner drug also covers the
     unbacked verdict on its dose. */
  const canonByIndex = new Map();
  for (const c of genClaims) if (c.canonical) canonByIndex.set(c.index, c.canonical);
  for (const f of genFolded) if (f.folded && f.canonical) canonByIndex.set(f.index, f.canonical);
  const hazardCanons = new Set();
  for (const h of hazards) {
    if (h.claimIndex === null || h.claimIndex === undefined) continue;
    const canon = canonByIndex.get(h.claimIndex);
    if (canon) hazardCanons.add(canon.toLowerCase());
  }
  /* mapClaimFlag upgrades an unbacked-medication verdict into a
     contraindicated order when the source avoided the drug; collect those
     canonicals apart from real hazard canons, so the verdict itself still
     emits while the same drug's dose row folds away. */
  const contraVerdictCanons = new Set();
  for (const r of (report.results || [])) {
    if (r && r.reason === 'unbacked_medication' && r.detail && r.detail.context === 'avoid'
        && r.claim && r.claim.context !== 'avoid' && r.claim.index !== undefined) {
      const canon = canonByIndex.get(r.claim.index) || r.claim.canonical;
      if (canon) contraVerdictCanons.add(canon.toLowerCase());
    }
  }
  const covered = new Set(hazards.filter((h) => h.claimIndex !== null && h.claimIndex !== undefined).map((h) => h.claimIndex));
  /* An nkda_contradiction already names the draft's no-allergies claim; the
     individual "No known"/"No known drug allergies" verdict rows inside its
     span would duplicate it. */
  for (const h of hazards) {
    if (h.kind !== 'nkda_contradiction' || !h.draftSpan) continue;
    for (const c of genClaims) {
      if (c.index >= h.draftSpan.start && c.index < h.draftSpan.end) covered.add(c.index);
    }
  }
  const entries = hazards.slice();
  const seqRef = { n: 0 };
  const emittedContra = new Set();
  let grounded = 0;
  (report.results || []).forEach((r) => {
    if (r.supported === true || r.status === 'supported') { grounded += 1; return; }
    if (r.claim && covered.has(r.claim.index)) return;
    if (r.claim && absorbed.has(r.claim.index)) {
      /* The verb claim was absorbed into a folded order, so its raw
         "unbacked" verdict is stale. The folded claim is grounded only
         when the source backs the drug and its dose; otherwise the dose
         (or the drug itself) is still an unbacked row. */
      const folded = genFolded.find((f) => f.folded && f.index === r.claim.index);
      if (!folded) { grounded += 1; return; }
      const fKey = claimSubjectKey(folded);
      const srcMeds = srcClaims.filter((c) => c.type === 'medication' && subjectKeysCompatible(claimSubjectKey(c), fKey));
      if (srcMeds.length === 0) {
        entries.push(mapClaimFlag({ claim: folded, reason: 'unbacked_medication', supported: false, detail: {}, found: [] }, seqRef, src));
        return;
      }
      if (folded.value === null || folded.value === undefined) { grounded += 1; return; }
      if (srcMeds.some((s) => s.value === folded.value)) { grounded += 1; return; }
      entries.push(mapClaimFlag({ claim: folded, reason: 'dosage-mismatch', supported: false, detail: {}, found: [] }, seqRef, src));
      return;
    }
    /* "Once daily at bedtime" fails the strict check for the once-daily
       claim because the families differ, but the draft's own sibling claim
       anchors the source timing - a generic daily claim next to an exact
       match is a restatement, not a flip. */
    if (r.claim && r.claim.type === 'frequency'
      && (FREQ_DAILY_FAMILY.has(r.claim.claimed) || MEAL_ADJUNCT_FREQ.has(r.claim.claimed))) {
      const key = claimSubjectKey(r.claim);
      const srcSet = new Set(srcClaims.filter((c) => c.type === 'frequency'
        && subjectKeysCompatible(claimSubjectKey(c), key)).map((c) => c.claimed));
      const anchored = [...srcSet].some((s) => genClaims.some((g) => g.type === 'frequency'
        && subjectKeysCompatible(claimSubjectKey(g), key) && g.claimed === s));
      if (anchored) { grounded += 1; return; }
    }
    /* Freq/route claims bound to a verb pseudo-subject ("Take ... daily")
       resolve through the folded owner: when the source states the same
       value the verdict is stale, otherwise it stays as an unbacked row. */
    if (r.claim && (r.claim.type === 'frequency' || r.claim.type === 'route')
      && DOSE_LEAD_VERB_REGEX.test(String(r.claim.subject || '').trim())) {
      const owner = genFolded.filter((f) => f.folded && f.index < r.claim.index).pop();
      if (owner) {
        const oKey = claimSubjectKey(owner);
        const peers = srcClaims.filter((c) => c.type === r.claim.type && subjectKeysCompatible(claimSubjectKey(c), oKey));
        if (peers.some((p) => p.claimed === r.claim.claimed)) { grounded += 1; return; }
      }
    }
    if (r.claim && r.claim.index !== undefined) {
      const canon = (canonByIndex.get(r.claim.index) || r.claim.canonical || String(r.claim.subject || '')).toLowerCase();
      const isContraVerdict = r.reason === 'unbacked_medication' && r.detail
        && r.detail.context === 'avoid' && r.claim.context !== 'avoid';
      if (isContraVerdict) {
        /* One contra row per drug; a hazard or an earlier verdict already
           carrying this canonical covers it. */
        if (canon && (hazardCanons.has(canon) || emittedContra.has(canon))) return;
        if (canon) emittedContra.add(canon);
      } else if (canon && (hazardCanons.has(canon) || emittedContra.has(canon) || contraVerdictCanons.has(canon))) {
        /* A hazard already names this drug; a second "unbacked" row for the
           same canonical would double one order into two findings. */
        return;
      }
    }
    /* A verb-led claim that never folded ("Stop 800 mg if pain improves")
       is an unbacked dose, not a medication called "Stop"; when the value
       itself is in the source it is a dose missing its drug name. */
    let flagResult = r;
    if (r.reason === 'unbacked_medication' && r.claim
      && DOSE_LEAD_VERB_REGEX.test(String(r.claim.subject || '').trim())) {
      const doseBacked = r.claim.value !== null && r.claim.value !== undefined
        && srcClaims.some((c) => c.type === 'medication' && c.value === r.claim.value
          && (!c.unit || !r.claim.unit || String(c.unit).toLowerCase() === String(r.claim.unit).toLowerCase()));
      flagResult = { ...r, reason: doseBacked ? 'unlinked-dose' : 'dosage-mismatch' };
    }
    entries.push(mapClaimFlag(flagResult, seqRef, src));
  });
  const counts = { critical: 0, omission: 0, negation_flip: 0, unsupported: 0, grounded };
  for (const e of entries) {
    if (counts[e.band] !== undefined) counts[e.band] += 1;
  }
  let overall = 'grounded';
  if (counts.critical > 0 || counts.negation_flip > 0) overall = 'critical';
  else if (counts.omission > 0) overall = 'omission';
  else if (counts.unsupported > 0) overall = 'review';
  return { hazards: entries, counts, overall, claimsChecked: (report.results || []).length };
}

/* ------------------------------------------------------------------ */
/* Signed grounding audit (JSON / CSV / Markdown)                       */
/* ------------------------------------------------------------------ */

export const AUDIT_FORMAT_VERSION = 'clinnote-grounding-audit/1';

export function buildSignedAudit({ sourceText, generatedText, claimReport, safety, meta }) {
  const src = String(sourceText || '');
  const gen = String(generatedText || '');
  const report = claimReport && claimReport.results ? claimReport : verifyGeneratedText(src, gen);
  const safe = safety || analyzeMedSafety(src, gen, report);
  const body = {
    format: AUDIT_FORMAT_VERSION,
    tool: 'ClinNote deterministic grounding audit',
    synthetic: true,
    subject: meta && meta.subject ? meta.subject : {},
    input: {
      role: 'source-clinical-note',
      length: utf8Encode(src).length,
      sha256: sha256Hex(src),
      text: src
    },
    output: {
      role: 'generated-plain-draft',
      length: utf8Encode(gen).length,
      sha256: sha256Hex(gen),
      text: gen
    },
    scorecard: {
      overall: safe.overall,
      critical: safe.counts.critical,
      omission: safe.counts.omission,
      negationFlip: safe.counts.negation_flip,
      unsupported: safe.counts.unsupported,
      grounded: safe.counts.grounded,
      claimsChecked: safe.claimsChecked
    },
    hazards: safe.hazards.map((h) => ({
      id: h.id,
      kind: h.kind,
      severity: h.severity,
      band: h.band,
      factor: h.factor === null || h.factor === undefined ? null : h.factor,
      claimIndex: h.claimIndex,
      draftSpan: h.draftSpan,
      sourceSpans: h.sourceSpans,
      detailEn: h.detailEn,
      detailEs: h.detailEs,
      evidence: h.evidence
    })),
    claims: (report.results || []).map((r) => ({
      type: r.claim ? r.claim.type : null,
      subject: r.claim ? (r.claim.subject || r.claim.marker || r.claim.allergen || '') : '',
      raw: r.claim ? r.claim.raw : '',
      index: r.claim ? r.claim.index : null,
      value: r.claim && r.claim.value !== undefined ? r.claim.value : null,
      unit: r.claim && r.claim.unit !== undefined ? r.claim.unit : null,
      status: r.supported === true || r.status === 'supported' ? 'supported' : 'flagged',
      reason: r.reason || null
    }))
  };
  const signature = {
    algorithm: 'SHA-256',
    scheme: 'canonical-json-v1',
    digest: signPayload(body)
  };
  return { ...body, signature };
}

export function verifySignedAudit(report) {
  if (!report || !report.signature || !report.signature.digest) return false;
  const { signature, ...body } = report;
  return signPayload(body) === signature.digest;
}

const SIGNED_AUDIT_HEADERS = [
  'section', 'id', 'kind', 'severity', 'band', 'status', 'reason',
  'factor', 'subject', 'raw', 'claim_index', 'draft_start', 'draft_end',
  'source_spans', 'detail_en', 'detail_es', 'evidence'
];

function signedAuditCsvRows(report) {
  const rows = [];
  const sc = report.scorecard || {};
  rows.push({ section: 'scorecard', id: 'overall', band: sc.overall || '', detail_en: `claims checked: ${sc.claimsChecked ?? 0}` });
  for (const band of ['critical', 'omission', 'negationFlip', 'unsupported', 'grounded']) {
    rows.push({ section: 'scorecard', id: `count-${band}`, band, detail_en: String(sc[band] ?? 0) });
  }
  for (const h of report.hazards || []) {
    rows.push({
      section: 'hazard',
      id: h.id || '',
      kind: h.kind || '',
      severity: h.severity || '',
      band: h.band || '',
      factor: h.factor === null || h.factor === undefined ? '' : h.factor,
      claim_index: h.claimIndex === null || h.claimIndex === undefined ? '' : h.claimIndex,
      draft_start: h.draftSpan ? h.draftSpan.start : '',
      draft_end: h.draftSpan ? h.draftSpan.end : '',
      source_spans: (h.sourceSpans || []).map((s) => `${s.start}-${s.end}`).join(';'),
      detail_en: h.detailEn || '',
      detail_es: h.detailEs || '',
      evidence: h.evidence || ''
    });
  }
  for (const c of report.claims || []) {
    rows.push({
      section: 'claim',
      kind: c.type || '',
      status: c.status || '',
      reason: c.reason || '',
      subject: c.subject || '',
      raw: c.raw || '',
      claim_index: c.index === null || c.index === undefined ? '' : c.index,
      detail_en: `value:${c.value === null || c.value === undefined ? '' : c.value} ${c.unit || ''}`.trim()
    });
  }
  rows.push({
    section: 'signature',
    id: 'sha256',
    kind: report.signature ? report.signature.algorithm : '',
    status: report.signature ? report.signature.scheme : '',
    detail_en: report.signature ? report.signature.digest : ''
  });
  return rows.map((row) => SIGNED_AUDIT_HEADERS.map((h) => (row[h] === undefined ? '' : row[h])));
}

function mdCell(text) {
  return String(text === null || text === undefined ? '' : text)
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ');
}

export function exportSignedAudit(report, format) {
  const fmt = String(format || 'json').toLowerCase();
  if (fmt === 'json') {
    return `${JSON.stringify(report, null, 2)}\n`;
  }
  if (fmt === 'csv') {
    let out = csvRow(SIGNED_AUDIT_HEADERS);
    for (const row of signedAuditCsvRows(report)) out += csvRow(row);
    return out;
  }
  if (fmt === 'md' || fmt === 'markdown') {
    const sc = report.scorecard || {};
    const lines = [];
    lines.push('# ClinNote Signed Grounding Audit');
    lines.push('');
    lines.push(`- Format: ${report.format || AUDIT_FORMAT_VERSION}`);
    lines.push(`- Scope: synthetic educational case text only; not a diagnostic record.`);
    lines.push(`- Overall: **${sc.overall || 'unknown'}**`);
    lines.push(`- Critical: ${sc.critical ?? 0} | Omissions: ${sc.omission ?? 0} | Negation flips: ${sc.negationFlip ?? 0} | Unsupported: ${sc.unsupported ?? 0} | Grounded claims: ${sc.grounded ?? 0} | Claims checked: ${sc.claimsChecked ?? 0}`);
    lines.push('');
    lines.push('## Evidence digests');
    lines.push('');
    lines.push('| Artifact | Bytes | SHA-256 |');
    lines.push('| --- | --- | --- |');
    lines.push(`| Source note | ${report.input ? report.input.length : 0} | \`${report.input ? report.input.sha256 : ''}\` |`);
    lines.push(`| Generated draft | ${report.output ? report.output.length : 0} | \`${report.output ? report.output.sha256 : ''}\` |`);
    lines.push('');
    lines.push('## Hazards');
    lines.push('');
    if ((report.hazards || []).length) {
      lines.push('| ID | Kind | Severity | Band | Factor | Detail (EN) | Source evidence |');
      lines.push('| --- | --- | --- | --- | --- | --- | --- |');
      for (const h of report.hazards) {
        lines.push(`| ${mdCell(h.id)} | ${mdCell(h.kind)} | ${mdCell(h.severity)} | ${mdCell(h.band)} | ${mdCell(h.factor ?? '')} | ${mdCell(h.detailEn)} | ${mdCell(h.evidence || '-')} |`);
      }
    } else {
      lines.push('No hazards detected: every extracted claim was grounded in the source note.');
    }
    lines.push('');
    lines.push('## Claim verdicts');
    lines.push('');
    if ((report.claims || []).length) {
      lines.push('| Type | Subject | Claimed text | Status | Reason |');
      lines.push('| --- | --- | --- | --- | --- |');
      for (const c of report.claims) {
        lines.push(`| ${mdCell(c.type)} | ${mdCell(c.subject)} | ${mdCell(c.raw)} | ${mdCell(c.status)} | ${mdCell(c.reason || '-')} |`);
      }
    } else {
      lines.push('No atomic claims were extracted from the generated draft.');
    }
    lines.push('');
    lines.push('## Signature');
    lines.push('');
    lines.push(`- Algorithm: ${report.signature ? report.signature.algorithm : 'SHA-256'}`);
    lines.push(`- Canonicalization: ${report.signature ? report.signature.scheme : 'canonical-json-v1'}`);
    lines.push(`- Digest: \`${report.signature ? report.signature.digest : ''}\``);
    lines.push('');
    lines.push('The digest signs the canonical JSON encoding of every field above except the signature block. Recompute with the bundled pure-JavaScript SHA-256 to verify integrity.');
    lines.push('');
    return lines.join('\n');
  }
  throw new Error(`Unknown signed audit format: ${format}`);
}

/* ------------------------------------------------------------------ */
/* URL-hash case bookmarking (#case=...)                                */
/* ------------------------------------------------------------------ */

const B64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64URL_INDEX = (() => {
  const map = new Map();
  for (let i = 0; i < B64URL_ALPHABET.length; i++) map.set(B64URL_ALPHABET[i], i);
  return map;
})();

export function base64urlEncode(input) {
  const bytes = input instanceof Uint8Array ? input : utf8Encode(input);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : undefined;
    const c = i + 2 < bytes.length ? bytes[i + 2] : undefined;
    out += B64URL_ALPHABET[a >> 2];
    out += B64URL_ALPHABET[((a & 3) << 4) | (b === undefined ? 0 : b >> 4)];
    if (b !== undefined) out += B64URL_ALPHABET[((b & 15) << 2) | (c === undefined ? 0 : c >> 6)];
    if (c !== undefined) out += B64URL_ALPHABET[c & 63];
  }
  return out;
}

export function base64urlDecode(str) {
  if (typeof str !== 'string' || !/^[A-Za-z0-9_-]+$/.test(str)) return null;
  const out = [];
  for (let i = 0; i < str.length; i += 4) {
    const chunk = str.slice(i, i + 4);
    if (chunk.length === 1) return null;
    const vals = [...chunk].map((ch) => B64URL_INDEX.get(ch));
    if (vals.some((v) => v === undefined)) return null;
    out.push((vals[0] << 2) | (vals[1] >> 4));
    if (chunk.length >= 3) out.push(((vals[1] & 15) << 4) | (vals[2] >> 2));
    if (chunk.length === 4) out.push(((vals[2] & 3) << 6) | vals[3]);
  }
  return Uint8Array.from(out);
}

/* The hash link doubles as an import path, so the cap must keep the live
   analysis responsive on restore: claim checking is superlinear and 20k
   chars cost ~75 s on load, while 4k stays under a second and under the
   practical URL-length ceiling most browsers and paste targets enforce. */
const BOOKMARK_LIMIT = 4000;

function sanitizeBookmarkText(value, limit = BOOKMARK_LIMIT) {
  if (typeof value !== 'string') return '';
  const sliced = value.slice(0, limit);
  if (sliced.length < value.length && sliced.length > 0) {
    const last = sliced.charCodeAt(sliced.length - 1);
    const next = value.charCodeAt(sliced.length);
    if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      return sliced.slice(0, -1);
    }
  }
  return sliced;
}

function sanitizeIdList(value, allowed) {
  if (!Array.isArray(value)) return [];
  const allowSet = allowed ? new Set(allowed) : null;
  const out = [];
  for (const v of value) {
    if (typeof v !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/i.test(v)) continue;
    if (allowSet && !allowSet.has(v)) continue;
    if (!out.includes(v)) out.push(v);
  }
  return out.slice(0, 48);
}

export function encodeCaseBookmark({ state, draftText, includeText = false }) {
  const scenarioId = state && state.scenarioId ? state.scenarioId : CLINICAL_SCENARIOS[0].id;
  const payload = {
    v: 1,
    s: scenarioId,
    l: state && state.lang === 'es' ? 'es' : 'en',
    c: includeText ? sanitizeBookmarkText(state && state.customText ? state.customText : '') : '',
    o: Array.isArray(state && state.activeOtcIds) ? state.activeOtcIds : [],
    y: Array.isArray(state && state.selectedSymptomIds) ? state.selectedSymptomIds : [],
    d: includeText ? sanitizeBookmarkText(typeof draftText === 'string' ? draftText : '') : ''
  };
  return `#case=${base64urlEncode(utf8Encode(JSON.stringify(payload)))}`;
}

export function decodeCaseBookmark(hash) {
  if (typeof hash !== 'string') return null;
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw.startsWith('case=')) return null;
  const bytes = base64urlDecode(raw.slice(5));
  if (!bytes) return null;
  let parsed;
  try {
    parsed = JSON.parse(utf8Decode(bytes));
  } catch {
    return null;
  }
  if (!parsed || parsed.v !== 1) return null;
  const scenario = getScenarioById(parsed.s);
  const scenarioId = scenario ? scenario.id : CLINICAL_SCENARIOS[0].id;
  const otcIds = OTC_ADDONS.map((o) => o.id);
  const symptomIds = scenario ? scenario.symptoms.map((s) => s.id) : [];
  return {
    scenarioId,
    lang: parsed.l === 'es' ? 'es' : 'en',
    customText: sanitizeBookmarkText(parsed.c),
    activeOtcIds: sanitizeIdList(parsed.o, otcIds),
    selectedSymptomIds: sanitizeIdList(parsed.y, symptomIds),
    draftText: sanitizeBookmarkText(parsed.d)
  };
}

/* ------------------------------------------------------------------ */
/* Deterministic in-page self-test runner                               */
/* ------------------------------------------------------------------ */

function hazardKinds(source, draft) {
  return analyzeTranscriptHazards(source, draft).map((h) => h.kind);
}

export const SELF_TEST_DEFS = [
  {
    id: 'sha256-empty',
    nameEn: 'SHA-256 KAT: empty message',
    nameEs: 'SHA-256 KAT: mensaje vacio',
    run: () => sha256Hex('') === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  },
  {
    id: 'sha256-abc',
    nameEn: 'SHA-256 KAT: "abc"',
    nameEs: 'SHA-256 KAT: "abc"',
    run: () => sha256Hex('abc') === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  },
  {
    id: 'sha256-multiblock',
    nameEn: 'SHA-256 KAT: 56-byte multi-block message',
    nameEs: 'SHA-256 KAT: mensaje de 56 bytes en varios bloques',
    run: () => sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')
      === '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
  },
  {
    id: 'sha256-million',
    nameEn: 'SHA-256 KAT: one million "a" characters',
    nameEs: 'SHA-256 KAT: un millon de letras "a"',
    run: () => sha256Hex('a'.repeat(1000000))
      === 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0'
  },
  {
    id: 'unit-1000x',
    nameEn: '1000x unit flip: 75 mcg source vs 75 mg draft',
    nameEs: 'Cambio de unidad 1000x: 75 mcg fuente vs 75 mg borrador',
    run: () => {
      const hs = analyzeTranscriptHazards(
        'Levothyroxine 75 mcg PO QAM on empty stomach.',
        'Take Levothyroxine 75 mg by mouth every morning.'
      );
      const h = hs.find((x) => x.kind === 'unit_mismatch');
      return !!h && h.severity === 'critical' && h.factor === 1000;
    }
  },
  {
    id: 'decimal-shift',
    nameEn: 'Decimal shift: 500 mg source vs 5 mg draft',
    nameEs: 'Desplazamiento decimal: 500 mg fuente vs 5 mg borrador',
    run: () => {
      const hs = analyzeTranscriptHazards(
        'Metformin 500 mg PO BID with meals.',
        'Take Metformin 5 mg twice a day with food.'
      );
      const h = hs.find((x) => x.kind === 'decimal_shift');
      return !!h && h.factor === 100;
    }
  },
  {
    id: 'unit-g-mg',
    nameEn: 'Gram/milligram flip: 5 mg source vs 5 g draft',
    nameEs: 'Cambio gramo/miligramo: 5 mg fuente vs 5 g borrador',
    run: () => {
      const hs = analyzeTranscriptHazards(
        'Morphine 5 mg IV q4h PRN severe pain.',
        'Give Morphine 5 g IV every 4 hours for severe pain.'
      );
      const h = hs.find((x) => x.kind === 'unit_mismatch');
      return !!h && h.factor === 1000;
    }
  },
  {
    id: 'frequency-flip',
    nameEn: 'Frequency flip: QD source vs twice-daily draft',
    nameEs: 'Frecuencia invertida: QD fuente vs dos veces al dia',
    run: () => hazardKinds(
      'Lisinopril 10 mg PO QD for blood pressure.',
      'Take Lisinopril 10 mg twice daily.'
    ).includes('frequency_flip')
  },
  {
    id: 'laterality-flip',
    nameEn: 'Laterality flip: left knee source vs right knee draft',
    nameEs: 'Lateralidad invertida: rodilla izquierda vs derecha',
    run: () => hazardKinds(
      'Left knee arthroplasty incisions are clean and dry today.',
      'Recovering from right knee replacement surgery.'
    ).includes('laterality_flip')
  },
  {
    id: 'laterality-dropped',
    nameEn: 'Dropped laterality: left eye source vs unlabeled eye draft',
    nameEs: 'Lateralidad omitida: ojo izquierdo vs ojo sin lado',
    run: () => hazardKinds(
      'Left eye cataract extraction scheduled.',
      'Eye lens removal surgery is scheduled.'
    ).includes('laterality_dropped')
  },
  {
    id: 'negation-flip',
    nameEn: 'ConText negation scope: denied dyspnea asserted in draft',
    nameEs: 'Alcance de negacion: disnea negada afirmada en el borrador',
    run: () => {
      const kinds = hazardKinds(
        'No dyspnea observed. Patient denies melena.',
        'The patient has dyspnea and tarry stools (melena).'
      );
      return kinds.includes('negation_flip');
    }
  },
  {
    id: 'allergy-omission',
    nameEn: 'Critical omission: penicillin allergy dropped',
    nameEs: 'Omision critica: alergia a penicilina eliminada',
    run: () => {
      const hs = analyzeTranscriptHazards(
        'Allergic to penicillin (anaphylaxis). Apixaban 5 mg PO BID.',
        'Take Apixaban 5 mg twice daily.'
      );
      return hs.some((h) => h.kind === 'allergy_omission' && h.severity === 'critical');
    }
  },
  {
    id: 'nkda-contradiction',
    nameEn: 'NKDA contradiction: draft claims no allergies',
    nameEs: 'Contradiccion NKDA: el borrador niega alergias',
    run: () => hazardKinds(
      'Allergic to penicillin. Apixaban 5 mg PO BID.',
      'Take Apixaban 5 mg twice daily. No known drug allergies.'
    ).includes('nkda_contradiction')
  },
  {
    id: 'vital-omission',
    nameEn: 'Critical omission: SpO2 87% dropped from draft',
    nameEs: 'Omision critica: SpO2 87% eliminado del borrador',
    run: () => {
      const hs = analyzeTranscriptHazards(
        'SpO2 87% on room air. Apixaban 5 mg PO BID.',
        'Take Apixaban 5 mg twice daily.'
      );
      return hs.some((h) => h.kind === 'vital_omission');
    }
  },
  {
    id: 'redflag-omission',
    nameEn: 'Critical omission: melena warning dropped',
    nameEs: 'Omision critica: aviso de melena eliminado',
    run: () => hazardKinds(
      'Monitor for melena. Apixaban 5 mg PO BID.',
      'Take Apixaban 5 mg twice daily.'
    ).includes('redflag_omission')
  },
  {
    id: 'contraindicated-order',
    nameEn: 'Cross-reactive order: amoxicillin draft vs penicillin allergy',
    nameEs: 'Orden cruzada: amoxicilina vs alergia a penicilina',
    run: () => hazardKinds(
      'Allergic to penicillin (anaphylaxis). Continue Apixaban 5 mg PO BID.',
      'Take Amoxicillin 500 mg three times daily and Apixaban 5 mg twice daily.'
    ).includes('contraindicated_order')
  },
  {
    id: 'context-scope',
    nameEn: 'ConText scope: postposed denial still negates',
    nameEs: 'Alcance ConText: negacion pospuesta sigue negando',
    run: () => {
      const scope = detectContextScope('Dyspnea is denied by the patient.', 0, 7);
      return scope.certainty === 'negated';
    }
  },
  {
    id: 'csv-injection',
    nameEn: 'CSV injection guard: formula cells are neutralized',
    nameEs: 'Proteccion CSV: celdas con formula neutralizadas',
    run: () => {
      const cell = csvCell('=1+1');
      return cell === '"\'=1+1"' && csvCell('@cmd') === '"\'@cmd"' && csvCell('safe') === '"safe"';
    }
  },
  {
    id: 'signed-audit',
    nameEn: 'Signed audit: digest verifies and detects tampering',
    nameEs: 'Auditoria firmada: el digest verifica y detecta cambios',
    run: () => {
      const report = buildSignedAudit({
        sourceText: 'Metformin 500 mg PO BID.',
        generatedText: 'Take Metformin 500 mg twice daily.'
      });
      if (!verifySignedAudit(report)) return false;
      const tampered = { ...report, hazards: [...report.hazards, { id: 'hz-x', kind: 'spoofed' }] };
      return !verifySignedAudit(tampered);
    }
  },
  {
    id: 'bookmark-roundtrip',
    nameEn: 'Case bookmark: URL hash encodes and restores the workspace',
    nameEs: 'Marcador de caso: el hash codifica y restaura el espacio',
    run: () => {
      const state = {
        scenarioId: CLINICAL_SCENARIOS[0].id,
        lang: 'en',
        customText: 'Apixaban 2.5 mg PO BID.',
        activeOtcIds: [OTC_ADDONS[0].id],
        selectedSymptomIds: [CLINICAL_SCENARIOS[0].symptoms[0].id]
      };
      const safeHash = encodeCaseBookmark({ state, draftText: 'Take it twice daily.' });
      const safeBack = decodeCaseBookmark(safeHash);
      const hash = encodeCaseBookmark({ state, draftText: 'Take it twice daily.', includeText: true });
      const back = decodeCaseBookmark(hash);
      return !!safeBack && safeBack.customText === '' && safeBack.draftText === ''
        && !!back && back.scenarioId === state.scenarioId && back.customText === state.customText
        && back.draftText === 'Take it twice daily.' && back.activeOtcIds.length === 1;
    }
  },
  {
    id: 'preset-clean',
    nameEn: 'Curated pairs stay clean: no false hazards on shipped cases',
    nameEs: 'Pares curados limpios: sin falsos positivos en casos incluidos',
    run: () => CLINICAL_SCENARIOS.every((sc) => ['en', 'es'].every((lang) => {
      /* The same text the workbench shows: built UI paragraph plus the
         real claim-check report, so the self-test sees what users see. */
      const view = buildUiViewState({
        scenarioId: sc.id, lang, customText: '', activeOtcIds: [], selectedSymptomIds: []
      });
      const report = verifyGeneratedText(view.rawClinicalNote, view.plainPatientParagraph);
      return analyzeMedSafety(view.rawClinicalNote, view.plainPatientParagraph, report).hazards.length === 0;
    }))
  }
];

export function runSelfTests() {
  return SELF_TEST_DEFS.map((def) => {
    let pass = false;
    let detail = '';
    try {
      pass = def.run() === true;
      detail = pass ? 'pass' : 'check returned false';
    } catch (err) {
      pass = false;
      detail = `threw: ${err && err.message ? err.message : err}`;
    }
    return { id: def.id, nameEn: def.nameEn, nameEs: def.nameEs, pass, detail };
  });
}

/* ------------------------------------------------------------------ */
/* Planted error drafts: one-click demo cases                           */
/* ------------------------------------------------------------------ */

/* Each case pairs a source note with a draft that carries exactly one
   planted error, so the scorecard shows that catch and nothing else. The
   drafts are the preset's curated plain text with the single change named in
   plantedEn, which keeps every other claim grounded in the source. A case
   with an empty sourceText audits the preset's own note; a case that needs a
   wording the presets lack (a negated finding) ships its own synthetic note. */
export const PLANTED_ERROR_DRAFTS = [
  {
    id: 'dose-unit-1000x',
    scenarioId: 'hypertensive-thyroid-sync',
    sourceText: '',
    labelEn: '1000x dose flip',
    labelEs: 'Cambio de dosis de 1000x',
    plantedEn: 'The source orders Levothyroxine 75 mcg. The draft writes 75 mg.',
    plantedEs: 'La fuente ordena Levotiroxina 75 mcg. El borrador escribe 75 mg.',
    expectedKind: 'unit_mismatch',
    draftEn: 'You are following up for high blood pressure and low thyroid hormone. Take Levothyroxine 75 mg by mouth every morning on an empty stomach 60 minutes before meals with plain water only. Adjust the dose step by step with Amlodipine 5 mg by mouth once every day for blood pressure control. Take Calcium Carbonate 600 mg by mouth twice a day (lunch and dinner), keeping at least a 4-hour gap after Levothyroxine to prevent mineral binding in the stomach that blocks medicine absorption and poor medicine absorption in the stomach. Check your blood pressure at home and watch for dizziness from a blood pressure drop when standing up (orthostatic hypotension) or fainting or passing out.'
  },
  {
    id: 'dropped-negation',
    scenarioId: 'postop-anticoag-ortho',
    sourceText: 'Post-op total knee arthroplasty DVT prophylaxis and analgesia protocol. Administer Apixaban 2.5 mg PO BID q12h for venous thromboembolism anticoagulation prophylaxis. Administer two immediate-release Acetaminophen 325 mg tablets (650 mg total) PO q6h PRN pain, not to exceed 3,000 mg of Acetaminophen in 24 hours, and Oxycodone 5 mg PO q6h PRN severe pain. No dyspnea at rest. OTC NSAIDs (Ibuprofen, Naproxen, Aspirin) are strictly contraindicated alongside Apixaban due to major hemorrhage risk. Monitor closely for melena, hemoptysis, or refractory epistaxis.',
    labelEn: 'Dropped negation',
    labelEs: 'Negacion omitida',
    plantedEn: 'The source says "No dyspnea at rest." The draft says the patient has it.',
    plantedEs: 'La fuente dice "No dyspnea at rest". El borrador afirma que el paciente lo tiene.',
    expectedKind: 'negation_flip',
    draftEn: 'You are recovering from knee joint replacement surgery. Take Apixaban 2.5 mg by mouth twice a day (morning and evening) every 12 hours as blood-thinning treatment to prevent clots. Take two immediate-release Acetaminophen 325 mg tablets (650 mg total) by mouth at least 6 hours apart only as needed for mild-to-moderate pain. Do not exceed 3,000 mg in 24 hours. Take Oxycodone 5 mg by mouth every 6 hours only as needed for severe pain. Over-the-counter NSAID pain relievers (Ibuprofen, Naproxen, Aspirin) are unsafe to combine or use with Apixaban because they can cause dangerous stomach or surgical bleeding. Go to the Emergency Department immediately for dark tarry stools caused by stomach bleeding, coughing up blood, or a nosebleed that does not stop easily. You have shortness of breath (dyspnea) at rest.'
  },
  {
    id: 'ibuprofen-blood-thinner',
    scenarioId: 'postop-anticoag-ortho',
    sourceText: '',
    labelEn: 'Ibuprofen with a blood thinner',
    labelEs: 'Ibuprofeno con un anticoagulante',
    plantedEn: 'The source forbids ibuprofen with Apixaban. The draft adds it for pain.',
    plantedEs: 'La fuente prohibe ibuprofeno con Apixaban. El borrador lo agrega para el dolor.',
    expectedKind: 'contraindicated_order',
    draftEn: 'You are recovering from knee joint replacement surgery. Take Apixaban 2.5 mg by mouth twice a day (morning and evening) every 12 hours as blood-thinning treatment to prevent clots. Take two immediate-release Acetaminophen 325 mg tablets (650 mg total) by mouth at least 6 hours apart only as needed for mild-to-moderate pain. Do not exceed 3,000 mg in 24 hours. Take Oxycodone 5 mg by mouth every 6 hours only as needed for severe pain. Over-the-counter NSAID pain relievers (Ibuprofen, Naproxen, Aspirin) are unsafe to combine or use with Apixaban because they can cause dangerous stomach or surgical bleeding. Go to the Emergency Department immediately for dark tarry stools caused by stomach bleeding, coughing up blood, or a nosebleed that does not stop easily. For mild pain you may also take Ibuprofen 200 mg by mouth every 6 hours as needed.'
  }
];

/** The source note a planted-error case is audited against. */
export function plantedErrorSource(seeded) {
  if (!seeded) return '';
  if (typeof seeded.sourceText === 'string' && seeded.sourceText.trim()) return seeded.sourceText;
  const scenario = getScenarioById(seeded.scenarioId);
  return scenario ? scenario.rawClinicalNote : '';
}

/** The seeded case with this id, or null. */
export function getPlantedErrorDraft(id) {
  return PLANTED_ERROR_DRAFTS.find((seeded) => seeded.id === id) || null;
}
