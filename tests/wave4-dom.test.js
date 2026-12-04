import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { locateJargonSpans } from '../js/clinnote-engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
const engineJs = fs.readFileSync(path.join(repoRoot, 'js/clinnote-engine.js'), 'utf8');
const evalJs = fs.readFileSync(path.join(repoRoot, 'js/evaluation.js'), 'utf8');
const medSafetyJs = fs.readFileSync(path.join(repoRoot, 'js/med-safety.js'), 'utf8');
const appJs = fs.readFileSync(path.join(repoRoot, 'js/app.js'), 'utf8');

function parseStaticIds(html) {
  const ids = new Set();
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) ids.add(m[1]);
  return ids;
}

class FakeElement {
  constructor(id, tag = 'div', attrs = {}) {
    this.id = id;
    this.tagName = tag.toUpperCase();
    this._attrs = { ...attrs };
    this._text = '';
    this._html = '';
    this.hidden = 'hidden' in this._attrs;
    this.value = '';
    this.listeners = {};
    this.style = {};
    this.classList = {
      _set: new Set(),
      add: (c) => this.classList._set.add(c),
      remove: (c) => this.classList._set.delete(c),
      contains: (c) => this.classList._set.has(c),
      toggle: (c, force) => {
        if (force === true) this.classList._set.add(c);
        else if (force === false) this.classList._set.delete(c);
        else if (this.classList._set.has(c)) this.classList._set.delete(c);
        else this.classList._set.add(c);
      }
    };
  }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); }
  get innerHTML() { return this._html; }
  set innerHTML(v) { this._html = String(v); }
  getAttribute(k) { return this._attrs[k] === undefined ? null : String(this._attrs[k]); }
  setAttribute(k, v) { this._attrs[k] = String(v); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  focus() { documentShim.activeElement = this; }
  closest(selector) {
    let node = this;
    while (node) {
      if (selector.startsWith('#') && node.id === selector.slice(1)) return node;
      const m = selector.match(/^\[([^\]=]+)(?:="([^"]+)")?\]$/);
      if (m && node.getAttribute(m[1]) !== null && (!m[2] || node.getAttribute(m[1]) === m[2])) return node;
      node = node.parent;
    }
    return null;
  }
  fire(type, extra = {}) {
    const event = { type, target: this, preventDefault() { this.defaultPrevented = true; }, ...extra };
    for (const fn of this.listeners[type] || []) fn(event);
    return event;
  }
}

let documentShim;

function buildDocument() {
  const ids = parseStaticIds(indexHtml);
  const elements = new Map();
  for (const id of ids) elements.set(id, new FakeElement(id, 'div', {}));
  const attrMap = new Map();
  for (const m of indexHtml.matchAll(/<(\w+)[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const attrs = { tag: m[1].toLowerCase() };
    for (const a of m[0].matchAll(/([\w-]+)="([^"]*)"/g)) attrs[a[1]] = a[2];
    attrMap.set(m[2], attrs);
  }
  for (const [id, attrs] of attrMap) {
    if (elements.has(id)) {
      const el = new FakeElement(id, attrs.tag, attrs);
      elements.set(id, el);
      if ('hidden' in attrs) el.hidden = true;
    }
  }
  for (const m of indexHtml.matchAll(/<(\w+)[^>]*\bid="([^"]+)"[^>]*>/g)) {
    if (/\shidden(?:\s|>|=)/.test(m[0])) {
      const el = elements.get(m[2]);
      if (el) el.hidden = true;
    }
  }
  const langBtns = ['en', 'es'].map((code) => new FakeElement(`lang-${code}`, 'button', { 'data-lang-btn': code }));
  const scenarioBtns = [...indexHtml.matchAll(/data-scenario-tab="([^"]+)"/g)].map((m) =>
    new FakeElement(`scenario-${m[1]}`, 'button', { 'data-scenario-tab': m[1] })
  );
  const otcBtns = ['otc-ibuprofen', 'otc-calcium-iron', 'otc-diphenhydramine', 'otc-grapefruit'].map((id) =>
    new FakeElement(`otc-${id}`, 'button', { 'data-otc-id': id })
  );
  const claimBtns = [...indexHtml.matchAll(/data-claim-filter="([^"]+)"/g)].map((m) =>
    elements.get(`claim-filter-${m[1]}`) || new FakeElement(`claim-filter-${m[1]}`, 'button', { 'data-claim-filter': m[1] })
  );
  documentShim = {
    activeElement: null,
    readyState: 'complete',
    _elements: elements,
    _listeners: {},
    getElementById(id) { return elements.get(id) || null; },
    querySelectorAll(selector) {
      const clauses = [...selector.matchAll(/\[([^\]=]+)(?:="([^"]+)")?\]/g)];
      if (!clauses.length) return [];
      return [...elements.values()]
        .concat(langBtns, scenarioBtns, otcBtns, claimBtns)
        .filter((el) => clauses.every((c) => {
          const v = el.getAttribute(c[1]);
          return v !== null && (!c[2] || v === c[2]);
        }));
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); },
    fire(type, target, extra = {}) {
      const event = { type, target, preventDefault() { this.defaultPrevented = true; }, ...extra };
      for (const fn of this._listeners[type] || []) fn(event);
      return event;
    },
    printCalls: 0
  };
  for (const el of [...langBtns, ...scenarioBtns, ...otcBtns]) el.parent = null;
  return documentShim;
}

function bootApp(winExtras = {}) {
  const doc = buildDocument();
  const sandbox = {
    document: doc,
    window: { print() { doc.printCalls += 1; }, addEventListener() {}, ...winExtras },
    performance: { now: () => 0 },
    console, Date, JSON, Math, Set, Map, Object, Array, String, Number, Boolean, RegExp, Error,
    parseInt, parseFloat, isNaN, Uint8Array, Uint32Array,
    setTimeout: (fn) => 0, clearTimeout: () => {}
  };
  sandbox.globalThis = sandbox;
  const context = vm.createContext(sandbox);
  const strip = (src) => src
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^export\s+/gm, '');
  vm.runInContext(`${strip(engineJs)}\n${strip(evalJs)}\n${strip(medSafetyJs)}\n${strip(appJs)}`, context, { filename: 'clinnote-composed.js' });
  return { doc, context };
}

const setCustom = (doc, text) => {
  const input = doc.getElementById('custom-discharge-textarea');
  input.value = text;
  input.fire('input');
};
const setDraft = (doc, text) => {
  const draft = doc.getElementById('draft-audit-textarea');
  draft.value = text;
  draft.fire('input');
};

// ============================ static markup ================================

test('W4 DOM 01: scorecard, hazard list, self-test drawer and export buttons exist in markup', () => {
  for (const id of [
    'safety-scorecard', 'safety-band-row', 'safety-scorecard-note', 'med-safety-list',
    'selftest-drawer', 'selftest-summary', 'selftest-list', 'run-selftests-btn',
    'signed-export-json-btn', 'signed-export-csv-btn', 'signed-export-md-btn', 'copy-case-link-btn',
    'copy-full-case-link-btn'
  ]) {
    assert.ok(indexHtml.includes(`id="${id}"`), id);
  }
  assert.match(indexHtml, /default link omits pasted note and draft text/);
  assert.match(indexHtml, /Use synthetic or de-identified text only/);
  assert.equal((indexHtml.match(/input-caution/g) || []).length >= 2, true);
});

test('W4 DOM 02: scorecard renders on boot with five band chips and an overall badge', () => {
  const { doc } = bootApp();
  const card = doc.getElementById('safety-scorecard');
  assert.equal(card.hidden, false);
  const row = doc.getElementById('safety-band-row').innerHTML;
  assert.match(row, /score-overall overall-(grounded|review|critical|omission)/);
  for (const band of ['critical', 'omission', 'negation_flip', 'unsupported', 'grounded']) {
    assert.match(row, new RegExp(`data-safety-filter="${band}"`), band);
  }
});

test('W4 DOM 03: scorecard note reports the checked-claim count', () => {
  const { doc } = bootApp();
  assert.match(doc.getElementById('safety-scorecard-note').textContent, /\d+ claims checked/);
});

test('W4 DOM 04: a clean preset shows the no-hazards row', () => {
  const { doc } = bootApp();
  const html = doc.getElementById('med-safety-list').innerHTML;
  assert.match(html, /hazard-row-clean/);
  assert.match(html, /No hazards|grounded in the source note/);
});

// ============================ hazard rendering =============================

test('W4 DOM 05: a 1000x unit flip in the draft renders a critical hazard row', () => {
  const { doc } = bootApp();
  setCustom(doc, 'Levothyroxine 75 mcg PO QAM.');
  setDraft(doc, 'Take Levothyroxine 75 mg once daily.');
  const list = doc.getElementById('med-safety-list').innerHTML;
  assert.match(list, /data-band="critical"/);
  assert.match(list, /data-kind="unit_mismatch"/);
  assert.match(list, /hazard-sev sev-critical/);
  assert.match(doc.getElementById('safety-band-row').innerHTML, /overall-critical/);
});

test('W4 DOM 06: hazard rows carry band tags, severity pills and jump buttons', () => {
  const { doc } = bootApp();
  setCustom(doc, 'Allergic to penicillin. SpO2 88% on room air. Apixaban 5 mg PO BID.');
  setDraft(doc, 'Take Apixaban 5 mg twice daily.');
  const list = doc.getElementById('med-safety-list').innerHTML;
  assert.match(list, /hazard-band-tag/);
  assert.match(list, /data-hazard-idx="0"/);
  assert.match(list, /claim-src-mark/);
  assert.match(list, /data-band="omission"/);
});

test('W4 DOM 07: band chip click toggles the list filter attribute', () => {
  const { doc } = bootApp();
  setCustom(doc, 'Levothyroxine 75 mcg PO QAM. Allergic to penicillin.');
  setDraft(doc, 'Take Levothyroxine 75 mg once daily.');
  const chip = new FakeElement('chip-critical', 'button', { 'data-safety-filter': 'critical' });
  doc.fire('click', chip);
  assert.equal(doc.getElementById('med-safety-list').getAttribute('data-filter'), 'critical');
  doc.fire('click', chip);
  assert.equal(doc.getElementById('med-safety-list').getAttribute('data-filter'), 'all');
});

test('W4 DOM 08: hazard row click flashes the source note host', () => {
  const { doc } = bootApp();
  setCustom(doc, 'Levothyroxine 75 mcg PO QAM.');
  setDraft(doc, 'Take Levothyroxine 75 mg once daily.');
  const row = new FakeElement('hz-row-0', 'button', { 'data-hazard-idx': '0' });
  doc.fire('click', row);
  const note = doc.getElementById('raw-clinical-note-display');
  assert.ok(note.classList.contains('is-jump') || note.classList.contains('is-jump-flash'));
});

test('W4 DOM 09: hazard rows update when the draft changes back to grounded', () => {
  const { doc } = bootApp();
  setCustom(doc, 'Levothyroxine 75 mcg PO QAM.');
  setDraft(doc, 'Take Levothyroxine 75 mg once daily.');
  assert.match(doc.getElementById('med-safety-list').innerHTML, /unit_mismatch/);
  setDraft(doc, 'Take Levothyroxine 75 mcg once daily.');
  assert.doesNotMatch(doc.getElementById('med-safety-list').innerHTML, /unit_mismatch/);
});

test('W4 DOM 10: Spanish mode renders hazard titles in Spanish', () => {
  const { doc } = bootApp();
  doc.fire('click', doc.querySelector('[data-lang-btn="es"]') || new FakeElement('lang-es', 'button', { 'data-lang-btn': 'es' }));
  setCustom(doc, 'Levothyroxine 75 mcg PO QAM.');
  setDraft(doc, 'Tome Levothyroxine 75 mg una vez al dia.');
  assert.match(doc.getElementById('med-safety-list').innerHTML, /Unidad de dosis distinta/);
});

// ============================ signed exports ===============================

test('W4 DOM 11: JSON signed export stores a verifiable signed report', () => {
  const { doc, context } = bootApp();
  doc.fire('click', doc.getElementById('signed-export-json-btn'));
  const stored = vm.runInContext('__clinnoteSignedAudit', context);
  assert.equal(stored.format, 'json');
  const report = JSON.parse(stored.payload);
  assert.match(report.signature.digest, /^[0-9a-f]{64}$/);
  assert.equal(vm.runInContext('verifySignedAudit(__clinnoteSignedAudit.report)', context), true);
});

test('W4 DOM 12: CSV signed export produces the documented header and sections', () => {
  const { doc, context } = bootApp();
  doc.fire('click', doc.getElementById('signed-export-csv-btn'));
  const stored = vm.runInContext('__clinnoteSignedAudit', context);
  assert.equal(stored.format, 'csv');
  assert.ok(stored.payload.startsWith('"section","id","kind"'));
  assert.match(stored.payload, /"signature","sha256"/);
});

test('W4 DOM 13: Markdown signed export renders the audit sections', () => {
  const { doc, context } = bootApp();
  doc.fire('click', doc.getElementById('signed-export-md-btn'));
  const stored = vm.runInContext('__clinnoteSignedAudit', context);
  assert.equal(stored.format, 'md');
  assert.ok(stored.payload.startsWith('# ClinNote Signed Grounding Audit'));
  assert.match(stored.payload, /## Signature/);
  assert.match(stored.payload, /## Evidence digests/);
});

test('W4 DOM 14: the signed JSON export audits the pasted draft, not the generated one', () => {
  const { doc, context } = bootApp();
  setCustom(doc, 'Levothyroxine 75 mcg PO QAM.');
  setDraft(doc, 'Take Levothyroxine 75 mg once daily.');
  doc.fire('click', doc.getElementById('signed-export-json-btn'));
  const stored = vm.runInContext('__clinnoteSignedAudit', context);
  const report = JSON.parse(stored.payload);
  assert.equal(report.output.text, 'Take Levothyroxine 75 mg once daily.');
  assert.equal(report.subject.auditedDraft, true);
  assert.ok(report.scorecard.critical >= 1);
});

test('W4 DOM 15: every export button survives a click with no DOM download API', () => {
  const { doc } = bootApp();
  doc.fire('click', doc.getElementById('signed-export-json-btn'));
  doc.fire('click', doc.getElementById('signed-export-csv-btn'));
  doc.fire('click', doc.getElementById('signed-export-md-btn'));
  assert.ok(true);
});

// ============================ case link ====================================

test('W4 DOM 16: copy-case-link stores a #case= URL', () => {
  const { doc, context } = bootApp();
  doc.fire('click', doc.getElementById('copy-case-link-btn'));
  const url = vm.runInContext('__clinnoteCaseLink', context);
  assert.ok(url.includes('#case='), url);
  assert.match(url, /#case=[A-Za-z0-9_-]+$/);
});

test('W4 DOM 17: the default copied link omits pasted source and draft text', () => {
  const { doc, context } = bootApp();
  setCustom(doc, 'Metformin 500 mg PO BID.');
  setDraft(doc, 'Take Metformin 500 mg twice daily.');
  doc.fire('click', doc.getElementById('copy-case-link-btn'));
  const url = vm.runInContext('__clinnoteCaseLink', context);
  const decoded = vm.runInContext(`decodeCaseBookmark(${JSON.stringify(url.slice(url.indexOf('#')))})`, context);
  assert.equal(decoded.customText, '');
  assert.equal(decoded.draftText, '');
  assert.equal(decoded.lang, 'en');
});

test('W4 DOM 17b: the pasted-text link requires its explicit button and restores text', () => {
  const { doc, context } = bootApp();
  setCustom(doc, 'Metformin 500 mg PO BID.');
  setDraft(doc, 'Take Metformin 500 mg twice daily.');
  doc.fire('click', doc.getElementById('copy-full-case-link-btn'));
  const url = vm.runInContext('__clinnoteCaseLink', context);
  const decoded = vm.runInContext(`decodeCaseBookmark(${JSON.stringify(url.slice(url.indexOf('#')))})`, context);
  assert.equal(decoded.customText, 'Metformin 500 mg PO BID.');
  assert.equal(decoded.draftText, 'Take Metformin 500 mg twice daily.');
  assert.equal(decoded.lang, 'en');
});

test('W4 DOM 18: copy button label flips to Copied', () => {
  const { doc } = bootApp();
  const btn = doc.getElementById('copy-case-link-btn');
  doc.fire('click', btn);
  assert.equal(btn.textContent, 'Copied');
});

test('W4 DOM 18b: restoring a bookmark with empty texts clears stale textarea content', () => {
  /* Boot once to learn the bookmark encoding for an empty case. */
  const first = bootApp();
  const hash = vm.runInContext(
    `encodeCaseBookmark({ state: { ...createInitialAppState() }, draftText: '' })`,
    first.context
  );
  /* Rebuild the DOM with stale text already sitting in both textareas,
     then boot with the empty-case hash on the URL. */
  const staleBoot = (() => {
    const doc = buildDocument();
    doc.getElementById('custom-discharge-textarea').value = 'STALE SOURCE TEXT';
    doc.getElementById('draft-audit-textarea').value = 'STALE DRAFT TEXT';
    const sandbox = {
      document: doc,
      window: {
        print() {}, addEventListener() {},
        location: { href: `http://clinnote.test/${hash}`, hash },
        history: { replaceState() {} }
      },
      performance: { now: () => 0 },
      console, Date, JSON, Math, Set, Map, Object, Array, String, Number, Boolean, RegExp, Error,
      parseInt, parseFloat, isNaN, Uint8Array, Uint32Array,
      setTimeout: (fn) => 0, clearTimeout: () => {}
    };
    sandbox.globalThis = sandbox;
    const context = vm.createContext(sandbox);
    const strip = (src) => src
      .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
      .replace(/^export\s+/gm, '');
    vm.runInContext(`${strip(engineJs)}\n${strip(evalJs)}\n${strip(medSafetyJs)}\n${strip(appJs)}`, context, { filename: 'clinnote-composed.js' });
    return { doc, context };
  })();
  assert.equal(staleBoot.doc.getElementById('custom-discharge-textarea').value, '');
  assert.equal(staleBoot.doc.getElementById('draft-audit-textarea').value, '');
});

// ============================ self-test drawer =============================

test('W4 DOM 19: self-test button opens the drawer and renders 21/21', () => {
  const { doc } = bootApp();
  const btn = doc.getElementById('run-selftests-btn');
  assert.equal(doc.getElementById('selftest-drawer').hidden, true);
  doc.fire('click', btn);
  assert.equal(doc.getElementById('selftest-drawer').hidden, false);
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  assert.match(doc.getElementById('selftest-summary').textContent, /^21\/21 checks passed$/);
  const rows = doc.getElementById('selftest-list').innerHTML;
  assert.match(rows, /data-pass="true"/);
  assert.doesNotMatch(rows, /data-pass="false"/);
});

test('W4 DOM 20: self-test drawer lists every deterministic check by id', () => {
  const { doc } = bootApp();
  doc.fire('click', doc.getElementById('run-selftests-btn'));
  const rows = doc.getElementById('selftest-list').innerHTML;
  for (const id of ['sha256-empty', 'unit-1000x', 'frequency-flip', 'laterality-flip', 'allergy-omission', 'vital-omission', 'context-scope', 'signed-audit', 'bookmark-roundtrip', 'preset-clean']) {
    assert.ok(rows.includes(id), id);
  }
});

test('W4 DOM 21: a second click collapses the self-test drawer', () => {
  const { doc } = bootApp();
  const btn = doc.getElementById('run-selftests-btn');
  doc.fire('click', btn);
  doc.fire('click', btn);
  assert.equal(doc.getElementById('selftest-drawer').hidden, true);
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
});

test('W4 DOM 22: self-test results are exposed for the browser audit', () => {
  const { doc, context } = bootApp();
  doc.fire('click', doc.getElementById('run-selftests-btn'));
  const results = vm.runInContext('__clinnoteSelfTests', context);
  assert.equal(results.filter((t) => t.pass).length, 21);
  assert.equal(results.length, 21);
});

test('W4 DOM 23: Spanish self-test rows render Spanish names', () => {
  const { doc } = bootApp();
  doc.fire('click', new FakeElement('lang-es', 'button', { 'data-lang-btn': 'es' }));
  doc.fire('click', doc.getElementById('run-selftests-btn'));
  assert.match(doc.getElementById('selftest-summary').textContent, /comprobaciones aprobadas/);
});

// ============================ planted error drafts =========================

const seededOf = (context, id) => vm.runInContext(`getPlantedErrorDraft(${JSON.stringify(id)})`, context);
const plantedChip = (doc, id) => doc.getElementById(`planted-chip-${id}`);
/* Boot the composed app with a case hash already on the address bar. */
function bootWithHash(hash) {
  const doc = buildDocument();
  const sandbox = {
    document: doc,
    window: {
      print() {}, addEventListener() {},
      location: { href: `http://clinnote.test/${hash}`, hash },
      history: { replaceState() {} }
    },
    performance: { now: () => 0 },
    console, Date, JSON, Math, Set, Map, Object, Array, String, Number, Boolean, RegExp, Error,
    parseInt, parseFloat, isNaN, Uint8Array, Uint32Array,
    setTimeout: (fn) => 0, clearTimeout: () => {}
  };
  sandbox.globalThis = sandbox;
  const context = vm.createContext(sandbox);
  const strip = (src) => src
    .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^export\s+/gm, '');
  vm.runInContext(`${strip(engineJs)}\n${strip(evalJs)}\n${strip(medSafetyJs)}\n${strip(appJs)}`, context, { filename: 'clinnote-composed.js' });
  return { doc, context };
}

test('W4 DOM 24: markup ships the one-click control, three chips and a hero that leads with the term count', () => {
  const button = indexHtml.match(/<button[^>]*id="load-planted-error-btn"[^>]*>([^<]*)<\/button>/);
  assert.ok(button, 'the planted-error button exists');
  assert.equal(button[1].trim(), 'Planted Error Draft');
  assert.match(button[0], /aria-pressed="false"/);
  /* The button sits beside the preset heading, above the workbench. */
  assert.ok(indexHtml.indexOf('id="load-planted-error-btn"') < indexHtml.indexOf('class="dejargonizer-workbench"'));
  const chipIds = [...indexHtml.matchAll(/data-planted-error="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(chipIds, ['dose-unit-1000x', 'dropped-negation', 'ibuprofen-blood-thinner']);
  for (const id of chipIds) assert.ok(indexHtml.includes(`id="planted-chip-${id}"`), id);
  assert.match(indexHtml, /id="planted-error-status"[^>]*aria-live="polite"/);
  /* House rule: the title stands alone, so no lead paragraph follows it. */
  assert.doesNotMatch(indexHtml, /hero-lead/);
  assert.match(indexHtml, /<h1[^>]*>[^<]*<\/h1>\s*<div class="hero-telemetry-bar"/);
  const captions = [...indexHtml.matchAll(/<span class="telemetry-caption">([^<]*)<\/span>/g)].map((m) => m[1]);
  assert.equal(captions.length, 5);
  assert.equal(captions[0], 'Shorthand terms');
  assert.match(indexHtml, /<div class="telemetry-cell telemetry-highlight">\s*<span class="telemetry-caption">Shorthand terms<\/span>/);
  /* The held-out benchmark card lives in the Evaluation section, not the hero. */
  const glance = indexHtml.indexOf('class="glance-card"');
  assert.ok(glance > indexHtml.indexOf('id="evaluation"'), 'the benchmark card follows the Evaluation heading');
  assert.ok(glance > indexHtml.indexOf('class="scenario-selector-section"'), 'the benchmark card is out of the hero');
  assert.match(indexHtml, /<meta property="og:url" content="https:\/\/aariv\.xyz\/clinnote\/" \/>/);
});

test('W4 DOM 25: one click on the default view loads the first case and shows its CRITICAL row', () => {
  const { doc, context } = bootApp();
  const seeded = seededOf(context, 'dose-unit-1000x');
  assert.match(doc.getElementById('med-safety-list').innerHTML, /hazard-row-clean/);
  doc.fire('click', doc.getElementById('load-planted-error-btn'));
  const list = doc.getElementById('med-safety-list').innerHTML;
  assert.equal((list.match(/class="hazard-row"/g) || []).length, 1);
  assert.match(list, /data-band="critical"/);
  assert.match(list, /data-kind="unit_mismatch"/);
  assert.match(list, /hazard-sev sev-critical/);
  assert.match(doc.getElementById('safety-band-row').innerHTML, /overall-critical/);
  assert.equal(doc.getElementById('draft-audit-textarea').value, seeded.draftEn);
  assert.equal(doc.getElementById('load-planted-error-btn').getAttribute('aria-pressed'), 'true');
  assert.equal(doc.getElementById('load-planted-error-btn').textContent, 'Clear planted draft');
  assert.equal(plantedChip(doc, 'dose-unit-1000x').getAttribute('aria-pressed'), 'true');
  assert.equal(plantedChip(doc, 'dropped-negation').getAttribute('aria-pressed'), 'false');
  assert.equal(plantedChip(doc, 'ibuprofen-blood-thinner').getAttribute('aria-pressed'), 'false');
  assert.match(doc.getElementById('planted-error-status').textContent, /^Loaded: 1000x dose flip\. The scorecard shows what the check caught\.$/);
  assert.equal(doc.getElementById('custom-discharge-textarea').value, '', 'a case without its own note keeps the preset note');
});

test('W4 DOM 26: each chip loads its own case, and a case with its own note fills the source box', () => {
  const { doc, context } = bootApp();
  const negation = seededOf(context, 'dropped-negation');
  doc.fire('click', plantedChip(doc, 'dropped-negation'));
  let list = doc.getElementById('med-safety-list').innerHTML;
  assert.equal((list.match(/class="hazard-row"/g) || []).length, 1);
  assert.match(list, /data-kind="negation_flip"/);
  assert.match(list, /data-band="negation_flip"/);
  assert.match(doc.getElementById('safety-band-row').innerHTML, /overall-critical/);
  assert.equal(doc.getElementById('custom-discharge-textarea').value, negation.sourceText);
  assert.equal(plantedChip(doc, 'dropped-negation').getAttribute('aria-pressed'), 'true');
  assert.equal(plantedChip(doc, 'dose-unit-1000x').getAttribute('aria-pressed'), 'false');
  doc.fire('click', plantedChip(doc, 'ibuprofen-blood-thinner'));
  list = doc.getElementById('med-safety-list').innerHTML;
  assert.equal((list.match(/class="hazard-row"/g) || []).length, 1);
  assert.match(list, /data-kind="contraindicated_order"/);
  assert.match(list, /data-band="critical"/);
  assert.equal(doc.getElementById('custom-discharge-textarea').value, '', 'the preset note returns');
});

test('W4 DOM 27: clicking the active control again clears the seeded draft', () => {
  const { doc } = bootApp();
  doc.fire('click', plantedChip(doc, 'dropped-negation'));
  assert.equal(doc.getElementById('custom-discharge-textarea').value.length > 0, true);
  doc.fire('click', plantedChip(doc, 'dropped-negation'));
  assert.match(doc.getElementById('med-safety-list').innerHTML, /hazard-row-clean/);
  assert.equal(doc.getElementById('draft-audit-textarea').value, '');
  assert.equal(doc.getElementById('custom-discharge-textarea').value, '');
  assert.equal(doc.getElementById('load-planted-error-btn').getAttribute('aria-pressed'), 'false');
  assert.equal(doc.getElementById('load-planted-error-btn').textContent, 'Planted Error Draft');
  for (const seeded of ['dose-unit-1000x', 'dropped-negation', 'ibuprofen-blood-thinner']) {
    assert.equal(plantedChip(doc, seeded).getAttribute('aria-pressed'), 'false', seeded);
    assert.equal(plantedChip(doc, seeded).classList.contains('is-active'), false, seeded);
  }
});

test('W4 DOM 28: clicking the CRITICAL row highlights the exact source characters it cites', () => {
  const { doc } = bootApp();
  doc.fire('click', doc.getElementById('load-planted-error-btn'));
  const before = doc.getElementById('raw-clinical-note-display').innerHTML;
  assert.doesNotMatch(before, /prov-evidence/);
  doc.fire('click', new FakeElement('hz-row-0', 'button', { 'data-hazard-idx': '0' }));
  const after = doc.getElementById('raw-clinical-note-display').innerHTML;
  assert.match(after, /<mark class="prov-evidence">Levothyroxine 75 mcg<\/mark>/);
  assert.equal((after.match(/prov-evidence/g) || []).length, 1);
  const note = doc.getElementById('raw-clinical-note-display');
  assert.ok(note.classList.contains('is-jump') || note.classList.contains('is-jump-flash'));
});

test('W4 DOM 29: an evidence range that is not a lexicon term is wrapped, and one inside a term is not doubled', () => {
  const { context } = bootApp();
  const text = 'Administer Levothyroxine 75 mcg PO QAM with water.';
  const spans = locateJargonSpans(text);
  /* A dose range that touches no lexicon span gets its own mark. */
  const dose = { start: text.indexOf('Levothyroxine 75 mcg'), end: text.indexOf('Levothyroxine 75 mcg') + 'Levothyroxine 75 mcg'.length };
  const wrapped = vm.runInContext(`renderProvenanceNote(${JSON.stringify(text)}, ${JSON.stringify(spans)}, ${JSON.stringify(dose)}).html`, context);
  assert.match(wrapped, /<mark class="prov-evidence">Levothyroxine 75 mcg<\/mark>/);
  /* The same text renders plain when no evidence is cited. */
  const plain = vm.runInContext(`renderProvenanceNote(${JSON.stringify(text)}, ${JSON.stringify(spans)}).html`, context);
  assert.doesNotMatch(plain, /prov-evidence/);
  /* A range that cuts through a lexicon term is already selectable as that term. */
  const term = spans[0];
  assert.ok(term, 'the fixture needs at least one lexicon span');
  const overlapping = vm.runInContext(`renderProvenanceNote(${JSON.stringify(text)}, ${JSON.stringify(spans)}, ${JSON.stringify({ start: term.start - 2, end: term.end + 2 })}).html`, context);
  assert.doesNotMatch(overlapping, /prov-evidence/);
  assert.match(overlapping, /prov-mark/);
  /* Out-of-range evidence is ignored rather than throwing. */
  const outOfRange = vm.runInContext(`renderProvenanceNote(${JSON.stringify(text)}, ${JSON.stringify(spans)}, { start: 5, end: 9999 }).html`, context);
  assert.doesNotMatch(outOfRange, /prov-evidence/);
});

test("W4 DOM 30: editing a seeded draft turns it into the user's own draft", () => {
  const { doc, context } = bootApp();
  const seeded = seededOf(context, 'dose-unit-1000x');
  doc.fire('click', doc.getElementById('load-planted-error-btn'));
  setDraft(doc, `${seeded.draftEn} Call the clinic on Tuesday.`);
  assert.equal(doc.getElementById('load-planted-error-btn').getAttribute('aria-pressed'), 'false');
  assert.equal(doc.getElementById('load-planted-error-btn').textContent, 'Planted Error Draft');
  assert.equal(plantedChip(doc, 'dose-unit-1000x').getAttribute('aria-pressed'), 'false');
  /* The edited text is still audited, so the planted error is still caught. */
  assert.match(doc.getElementById('med-safety-list').innerHTML, /unit_mismatch/);
  assert.match(doc.getElementById('planted-error-status').textContent, /Three example drafts/);
});

test('W4 DOM 31: switching presets drops the seeded draft instead of re-auditing it against a new note', () => {
  const { doc } = bootApp();
  doc.fire('click', doc.getElementById('load-planted-error-btn'));
  assert.match(doc.getElementById('med-safety-list').innerHTML, /unit_mismatch/);
  doc.fire('click', doc.querySelector('[data-scenario-tab="t2d-renal-titration"]'));
  assert.equal(doc.getElementById('draft-audit-textarea').value, '');
  assert.match(doc.getElementById('med-safety-list').innerHTML, /hazard-row-clean/);
  assert.equal(doc.getElementById('load-planted-error-btn').getAttribute('aria-pressed'), 'false');
});

test('W4 DOM 32: a band filter left on another band does not hide the seeded catch', () => {
  const { doc } = bootApp();
  doc.getElementById('med-safety-list').setAttribute('data-filter', 'omission');
  doc.fire('click', doc.getElementById('load-planted-error-btn'));
  assert.equal(doc.getElementById('med-safety-list').getAttribute('data-filter'), 'all');
  assert.match(doc.getElementById('med-safety-list').innerHTML, /data-band="critical"/);
});

test('W4 DOM 33: Spanish mode labels the control, the chips, the status line and the hazard', () => {
  const { doc } = bootApp();
  doc.fire('click', new FakeElement('lang-es', 'button', { 'data-lang-btn': 'es' }));
  assert.equal(doc.getElementById('load-planted-error-btn').textContent, 'Borrador con error plantado');
  assert.equal(plantedChip(doc, 'dose-unit-1000x').textContent, 'Cambio de dosis de 1000x');
  assert.equal(plantedChip(doc, 'dropped-negation').textContent, 'Negacion omitida');
  assert.match(plantedChip(doc, 'ibuprofen-blood-thinner').getAttribute('title'), /La fuente prohibe ibuprofeno/);
  doc.fire('click', doc.getElementById('load-planted-error-btn'));
  assert.equal(doc.getElementById('load-planted-error-btn').textContent, 'Quitar el borrador plantado');
  assert.match(doc.getElementById('planted-error-status').textContent, /^Cargado: Cambio de dosis de 1000x\./);
  assert.match(doc.getElementById('med-safety-list').innerHTML, /Unidad de dosis distinta/);
});

test('W4 DOM 34: the default case link omits a seeded draft and the pasted-text link restores it as active', () => {
  const first = bootApp();
  const seeded = seededOf(first.context, 'dropped-negation');
  first.doc.fire('click', plantedChip(first.doc, 'dropped-negation'));
  first.doc.fire('click', first.doc.getElementById('copy-case-link-btn'));
  const plain = vm.runInContext('__clinnoteCaseLink', first.context);
  const plainHash = plain.slice(plain.indexOf('#'));
  const plainState = vm.runInContext(`decodeCaseBookmark(${JSON.stringify(plainHash)})`, first.context);
  assert.equal(plainState.draftText, '');
  assert.equal(plainState.customText, '');
  const restoredPlain = bootWithHash(plainHash);
  assert.equal(restoredPlain.doc.getElementById('draft-audit-textarea').value, '');
  assert.equal(restoredPlain.doc.getElementById('load-planted-error-btn').getAttribute('aria-pressed'), 'false');
  /* The explicit pasted-text link carries both texts. */
  first.doc.fire('click', first.doc.getElementById('copy-full-case-link-btn'));
  const full = vm.runInContext('__clinnoteCaseLink', first.context);
  const fullHash = full.slice(full.indexOf('#'));
  const restored = bootWithHash(fullHash);
  assert.equal(restored.doc.getElementById('draft-audit-textarea').value, seeded.draftEn);
  assert.equal(restored.doc.getElementById('custom-discharge-textarea').value, seeded.sourceText);
  assert.equal(plantedChip(restored.doc, 'dropped-negation').getAttribute('aria-pressed'), 'true');
  assert.equal(restored.doc.getElementById('load-planted-error-btn').textContent, 'Clear planted draft');
  assert.match(restored.doc.getElementById('med-safety-list').innerHTML, /data-kind="negation_flip"/);
});

test('W4 DOM 35: a restored link that carries some other draft leaves no seeded case marked active', () => {
  const first = bootApp();
  const other = 'Take Levothyroxine 75 mg once daily.';
  const hash = vm.runInContext(
    `encodeCaseBookmark({ state: { ...createInitialAppState(), scenarioId: 'hypertensive-thyroid-sync' }, draftText: ${JSON.stringify(other)}, includeText: true })`,
    first.context
  );
  const { doc } = bootWithHash(hash);
  assert.equal(doc.getElementById('draft-audit-textarea').value, other);
  assert.equal(doc.getElementById('load-planted-error-btn').getAttribute('aria-pressed'), 'false');
  assert.equal(doc.getElementById('load-planted-error-btn').textContent, 'Planted Error Draft');
  for (const id of ['dose-unit-1000x', 'dropped-negation', 'ibuprofen-blood-thinner']) {
    assert.equal(plantedChip(doc, id).getAttribute('aria-pressed'), 'false', id);
  }
});

test('judge demo: explicit button and polite proof leave the opening preset unchanged', () => {
  assert.match(indexHtml, /<button type="button" id="judge-demo-btn"[^>]*>Run 30s Judge Demo<\/button>/);
  assert.match(indexHtml, /id="judge-proof"[^>]*aria-live="polite"[^>]*aria-atomic="true"/);
  const { doc, context } = bootApp();
  assert.equal(vm.runInContext('appState.scenarioId', context), 'pediatric-asthma-er');
  assert.equal(doc.getElementById('draft-audit-textarea').value, '');
  assert.equal(doc.getElementById('judge-proof-details').hidden, true);
});

test('judge demo: proof matches the real draft, control and exact dose evidence', () => {
  const { doc, context } = bootApp();
  doc.fire('click', doc.getElementById('judge-demo-btn'));
  const safety = vm.runInContext('lastSafety', context);
  const control = vm.runInContext(`(() => {
    const sc = CLINICAL_SCENARIOS.find(s => s.id === appState.scenarioId);
    return analyzeMedSafety(sc.rawClinicalNote, sc.curatedPlainEn, verifyGeneratedText(sc.rawClinicalNote, sc.curatedPlainEn));
  })()`, context);
  assert.equal(doc.getElementById('judge-proof-details').hidden, false);
  assert.equal(doc.getElementById('judge-proof').getAttribute('data-state'), safety.overall);
  assert.ok(doc.getElementById('judge-proof-summary').textContent.includes(`Hazards found ${safety.hazards.length}. Claims checked ${safety.claimsChecked}.`));
  assert.ok(doc.getElementById('judge-proof-control').textContent.includes(`Hazards found ${control.hazards.length}. Claims checked ${control.claimsChecked}.`));
  assert.match(doc.getElementById('judge-proof-evidence').textContent, /Levothyroxine 75 mcg/);
  assert.match(doc.getElementById('judge-proof-evidence').textContent, /Levothyroxine 75 mg/);
  assert.ok(doc.getElementById('judge-proof-evidence').textContent.includes(`${safety.hazards[0].factor}x`));
  assert.match(doc.getElementById('judge-proof-limit').textContent, /not clinical validation/);
  doc.fire('click', doc.getElementById('judge-demo-btn'));
  assert.equal(doc.getElementById('judge-proof-details').hidden, false, 'replay keeps the proof active');
});

test('judge demo: a changed engine fixture changes the displayed dose factor', () => {
  const { doc, context } = bootApp();
  vm.runInContext(`getPlantedErrorDraft('dose-unit-1000x').draftEn = getPlantedErrorDraft('dose-unit-1000x').draftEn.replace('75 mg', '7.5 mg')`, context);
  doc.fire('click', doc.getElementById('judge-demo-btn'));
  assert.match(doc.getElementById('judge-proof-evidence').textContent, /100x/);
  assert.doesNotMatch(doc.getElementById('judge-proof-evidence').textContent, /1000x/);
});

test('judge demo: source, draft, preset and planted-case changes clear stale proof', () => {
  for (const change of [
    doc => setCustom(doc, 'Metformin 500 mg PO BID.'),
    doc => setDraft(doc, ''),
    doc => doc.fire('click', doc.querySelector('[data-scenario-tab="t2d-renal-titration"]')),
    doc => doc.fire('click', plantedChip(doc, 'dropped-negation'))
  ]) {
    const { doc } = bootApp();
    doc.fire('click', doc.getElementById('judge-demo-btn'));
    change(doc);
    assert.equal(doc.getElementById('judge-proof-details').hidden, true);
    assert.equal(doc.getElementById('judge-proof').getAttribute('data-state'), 'idle');
    assert.equal(doc.getElementById('judge-proof-evidence').textContent, '');
  }
});

test('judge demo: Spanish labels retain the explicitly English synthetic draft', () => {
  const { doc, context } = bootApp();
  doc.fire('click', doc.querySelector('[data-lang-btn="es"]'));
  doc.fire('click', doc.getElementById('judge-demo-btn'));
  assert.match(doc.getElementById('judge-proof-summary').textContent, /Borrador plantado en ingles/);
  assert.match(doc.getElementById('judge-proof-control').textContent, /CON RESPALDO/);
  assert.equal(doc.getElementById('draft-audit-textarea').value, seededOf(context, 'dose-unit-1000x').draftEn);
});

test('W4 DOM 36: the signed export audits the seeded draft that is on screen', () => {
  const { doc, context } = bootApp();
  const seeded = seededOf(context, 'ibuprofen-blood-thinner');
  doc.fire('click', plantedChip(doc, 'ibuprofen-blood-thinner'));
  doc.fire('click', doc.getElementById('signed-export-json-btn'));
  const stored = vm.runInContext('__clinnoteSignedAudit', context);
  const report = JSON.parse(stored.payload);
  assert.equal(report.output.text, seeded.draftEn);
  assert.equal(report.subject.auditedDraft, true);
  assert.equal(report.subject.scenarioId, 'postop-anticoag-ortho');
  assert.ok(report.scorecard.critical >= 1);
  assert.equal(vm.runInContext('verifySignedAudit(__clinnoteSignedAudit.report)', context), true);
});
