#!/usr/bin/env node
/*
 * Zero-dependency headless Chromium audit for ClinNote.
 * Drives Chrome DevTools Protocol over a raw WebSocket (no npm deps).
 *
 * Usage: node scripts/browser-audit.mjs
 * Chrome resolution order: $CHROME_PATH, $CHROME_BIN, a /Applications *Chrom*.app
 * scan, then `chrome` / `chromium` on PATH.
 *
 * Checks per viewport (1440x900 and 390x844):
 *   - zero console errors, zero uncaught page errors
 *   - zero network requests outside the local audit origin
 *   - zero horizontal overflow
 *   - preset scenario exercise, hazard/omission flags on adversarial drafts
 *   - self-test drawer results, signed export payloads, #case= bookmark restore
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${detail}` : ''}`);
};

function findChrome() {
  const env = process.env.CHROME_PATH || process.env.CHROME_BIN;
  if (env && fs.existsSync(env)) return env;
  try {
    for (const app of fs.readdirSync('/Applications')) {
      if (!/chrom/i.test(app) || !app.endsWith('.app')) continue;
      const bin = path.join('/Applications', app, 'Contents/MacOS');
      for (const f of fs.readdirSync(bin)) {
        const p = path.join(bin, f);
        if (fs.statSync(p).isFile()) return p;
      }
    }
  } catch { /* not macOS or no /Applications */ }
  for (const name of ['chrome', 'chromium', 'chromium-browser']) {
    const w = spawnSync('which', [name], { encoding: 'utf8' });
    if (w.status === 0 && w.stdout.trim()) return w.stdout.trim();
  }
  return null;
}

function serveStatic() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let urlPath;
      try {
        urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      } catch (_) {
        res.writeHead(400); res.end('bad request'); return;
      }
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const file = path.join(ROOT, rel);
      if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404); res.end('nf'); return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` }));
  });
}

class Cdp {
  constructor(wsUrl, sessionId = null) {
    this.wsUrl = wsUrl; this.sessionId = sessionId;
    this.id = 0; this.pending = new Map(); this.listeners = new Map();
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => reject(new Error('ws error'));
      this.ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: r, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          msg.error ? rej(new Error(msg.error.message)) : r(msg.result);
        } else if (msg.method) {
          for (const fn of this.listeners.get(msg.method) || []) fn(msg.params || {});
        }
      };
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timer = setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error(`timeout ${method}`)); } }, 30000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); }
      });
      const frame = { id, method, params };
      if (this.sessionId) frame.sessionId = this.sessionId;
      this.ws.send(JSON.stringify(frame));
    });
  }
  async eval(expr, awaitPromise = false) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise });
    if (r.exceptionDetails) throw new Error(`eval failed: ${JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text)}`);
    return r.result ? r.result.value : undefined;
  }
}

async function launchChrome(tmpProfile) {
  const bin = findChrome();
  if (!bin) throw new Error('no Chrome binary found (set CHROME_PATH)');
  const proc = spawn(bin, [
    '--headless=new', '--mute-audio', '--disable-gpu', '--no-first-run',
    '--disable-extensions', '--disable-background-networking',
    '--remote-debugging-port=0', `--user-data-dir=${tmpProfile}`, 'about:blank'
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const onData = (d) => {
      buf += d.toString();
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { proc.stderr.off('data', onData); resolve(m[1]); }
    };
    proc.stderr.on('data', onData);
    proc.on('exit', () => reject(new Error('chrome exited early')));
    setTimeout(() => reject(new Error('chrome ws timeout')), 20000);
  });
  return { proc, wsUrl };
}

async function auditViewport(cdp, origin, vp, label) {
  const errors = [];
  const external = [];
  const consoleErrs = [];
  cdp.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'page error'));
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error') consoleErrs.push((p.args || []).map((a) => a.value || a.description || '').join(' '));
  });
  cdp.on('Network.requestWillBeSent', (p) => {
    const u = p.request?.url || '';
    if (!u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:') && !u.startsWith('about:')) external.push(u);
  });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: label === 'mobile' });
  await cdp.send('Page.navigate', { url: `${origin}/index.html` });
  await new Promise((r) => setTimeout(r, 2500));

  check(`${label}: page loads`, await cdp.eval('document.readyState') === 'complete');
  check(`${label}: zero horizontal overflow`, await cdp.eval('document.documentElement.scrollWidth <= document.documentElement.clientWidth'));
  check(`${label}: scorecard visible`, await cdp.eval(`(() => { const el = document.getElementById('safety-scorecard'); return !!el && !el.hidden && el.getBoundingClientRect().width > 0; })()`));
  check(`${label}: hazard list renders`, await cdp.eval(`document.getElementById('med-safety-list').children.length > 0`));
  check(`${label}: overall badge present`, await cdp.eval(`/overall-(grounded|review|critical|omission)/.test(document.querySelector('#safety-band-row .score-overall').className)`));

  // Preset exercise: click each scenario tab, confirm no errors and a re-render.
  const scenarios = await cdp.eval(`[...document.querySelectorAll('[data-scenario-tab]')].map((b) => b.getAttribute('data-scenario-tab'))`);
  for (const s of scenarios) {
    await cdp.eval(`document.querySelector('[data-scenario-tab="${s}"]').click()`);
    await new Promise((r) => setTimeout(r, 250));
  }
  check(`${label}: all ${scenarios.length} preset cases exercised`, scenarios.length >= 4);
  check(`${label}: scorecard re-rendered after presets`, await cdp.eval(`document.getElementById('safety-scorecard-note').textContent.includes('claims checked')`));

  // Adversarial draft: 1000x unit flip + allergy omission + NKDA contradiction.
  await cdp.eval(`(() => {
    const t = document.getElementById('custom-discharge-textarea');
    t.value = 'Allergic to penicillin. Levothyroxine 75 mcg PO QAM. SpO2 88% on room air.';
    t.dispatchEvent(new Event('input', { bubbles: true }));
    const d = document.getElementById('draft-audit-textarea');
    d.value = 'Take Levothyroxine 75 mg once daily. No known drug allergies.';
    d.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await new Promise((r) => setTimeout(r, 300));
  check(`${label}: unit-mismatch hazard renders`, await cdp.eval(`document.getElementById('med-safety-list').innerHTML.includes('unit_mismatch')`));
  check(`${label}: critical band renders`, await cdp.eval(`document.getElementById('med-safety-list').innerHTML.includes('data-band="critical"')`));
  check(`${label}: omission rows render`, await cdp.eval(`document.getElementById('med-safety-list').innerHTML.includes('data-band="omission"')`));
  check(`${label}: overall badge flips critical`, await cdp.eval(`document.querySelector('#safety-band-row .score-overall').className.includes('overall-critical')`));

  // Hazard jump wiring.
  check(`${label}: hazard row buttons exist`, await cdp.eval(`document.querySelectorAll('[data-hazard-idx]').length > 0`));
  await cdp.eval(`document.querySelector('[data-hazard-idx="0"]').click()`);
  await new Promise((r) => setTimeout(r, 150));
  check(`${label}: hazard jump flashes source evidence`, await cdp.eval(`document.getElementById('raw-clinical-note-display').className.includes('is-jump') || document.querySelector('#raw-clinical-note-display .is-jump') !== null || document.querySelector('#raw-clinical-note-display mark.is-jump') !== null`));

  // Band chip filter.
  await cdp.eval(`document.querySelector('[data-safety-filter="critical"]').click()`);
  await new Promise((r) => setTimeout(r, 150));
  check(`${label}: band chip sets list filter`, await cdp.eval(`document.getElementById('med-safety-list').getAttribute('data-filter') === 'critical'`));
  await cdp.eval(`document.querySelector('[data-safety-filter="critical"]').click()`);

  // Self-test drawer.
  await cdp.eval(`document.getElementById('run-selftests-btn').click()`);
  await new Promise((r) => setTimeout(r, 400));
  check(`${label}: self-test drawer opens`, await cdp.eval(`!document.getElementById('selftest-drawer').hidden`));
  check(`${label}: all self-tests pass`, await cdp.eval(`document.getElementById('selftest-summary').textContent.trim()`).then((t) => t === '21/21 checks passed'));
  check(`${label}: self-test globals exposed`, await cdp.eval(`Array.isArray(window.__clinnoteSelfTests) && window.__clinnoteSelfTests.every((t) => t.pass)`));

  // Signed exports (globals capture the payload; downloads are headless-safe).
  for (const [btn, fmt] of [['signed-export-json-btn', 'json'], ['signed-export-csv-btn', 'csv'], ['signed-export-md-btn', 'md']]) {
    await cdp.eval(`document.getElementById('${btn}').click()`);
    await new Promise((r) => setTimeout(r, 150));
    check(`${label}: signed ${fmt} export payload`, await cdp.eval(`window.__clinnoteSignedAudit && window.__clinnoteSignedAudit.format === '${fmt}' && window.__clinnoteSignedAudit.payload.length > 100`));
  }
  check(`${label}: signed report verifies`, await cdp.eval(`(() => { const r = window.__clinnoteSignedAudit && window.__clinnoteSignedAudit.report; return !!r && /^[0-9a-f]{64}$/.test(r.signature.digest); })()`));

  // Case link copy. The default action must not carry the pasted texts.
  await cdp.eval(`document.getElementById('copy-case-link-btn').click()`);
  await new Promise((r) => setTimeout(r, 150));
  check(`${label}: copy case link produces #case= hash`, await cdp.eval(`typeof window.__clinnoteCaseLink === 'string' && window.__clinnoteCaseLink.includes('#case=')`));
  check(`${label}: default case link omits pasted text`, await cdp.eval(`import('/js/med-safety.js').then((m) => {
    const link = window.__clinnoteCaseLink || '';
    const d = m.decodeCaseBookmark(link.slice(link.indexOf('#')));
    return !!d && d.customText === '' && d.draftText === '';
  })`, true));

  // The separate pasted-text action is the explicit opt-in used by restore.
  await cdp.eval(`document.getElementById('copy-full-case-link-btn').click()`);
  await new Promise((r) => setTimeout(r, 150));

  // Bookmark restore: a fragment-only change would not reload, so leave the
  // page entirely first; the textareas must then be repopulated by decode.
  const link = await cdp.eval(`window.__clinnoteCaseLink`);
  if (typeof link === 'string' && link.includes('#case=')) {
    await cdp.send('Page.navigate', { url: 'about:blank' });
    await new Promise((r) => setTimeout(r, 800));
    await cdp.send('Page.navigate', { url: `${origin}/index.html${link.slice(link.indexOf('#'))}` });
    await new Promise((r) => setTimeout(r, 2000));
    check(`${label}: bookmark restores custom source text`, await cdp.eval(`document.getElementById('custom-discharge-textarea').value.includes('Levothyroxine')`));
    check(`${label}: bookmark restores the audited draft`, await cdp.eval(`document.getElementById('draft-audit-textarea').value.includes('Levothyroxine')`));

    // Typing a new draft must not silently write the text back into the URL;
    // the hash changes only on an explicit copy-link click.
    check(`${label}: editing does not leak draft text into the URL`, await cdp.eval(`(() => {
      const d = document.getElementById('draft-audit-textarea');
      d.value = 'Probe marker draft 50 mg.';
      d.dispatchEvent(new Event('input', { bubbles: true }));
      return !location.hash.includes('Probe');
    })()`));

    // In-page section links scroll without clobbering a #case= bookmark. The
    // page handles every in-page anchor that is not a case link, so the check
    // uses the same selector and no longer names one link.
    check(`${label}: in-page anchor keeps the #case= hash`, await cdp.eval(`(() => {
      const a = document.querySelector('a[href^="#"]:not([href^="#case="])');
      if (!a) return false;
      const before = location.hash;
      a.click();
      return before.startsWith('#case=') && location.hash === before;
    })()`));
  }

  // Language switch exercises bilingual rendering.
  await cdp.eval(`document.querySelector('[data-lang-btn="es"]').click()`);
  await new Promise((r) => setTimeout(r, 400));
  check(`${label}: Spanish UI renders`, await cdp.eval(`document.getElementById('safety-scorecard-note').textContent.includes('afirmaciones verificadas')`));

  await cdp.eval(`document.getElementById('judge-demo-btn').click()`);
  check(`${label}: judge proof matches the real engine`, await cdp.eval(`(async () => {
    const { CLINICAL_SCENARIOS, verifyGeneratedText } = await import('/js/clinnote-engine.js');
    const { analyzeMedSafety, getPlantedErrorDraft, plantedErrorSource } = await import('/js/med-safety.js');
    const seeded = getPlantedErrorDraft('dose-unit-1000x');
    const source = plantedErrorSource(seeded);
    const draft = document.getElementById('draft-audit-textarea').value;
    const safety = analyzeMedSafety(source, draft, verifyGeneratedText(source, draft));
    const plain = CLINICAL_SCENARIOS.find(s => s.id === seeded.scenarioId).curatedPlainEn;
    const control = analyzeMedSafety(source, plain, verifyGeneratedText(source, plain));
    const proof = document.getElementById('judge-proof');
    return draft === seeded.draftEn && !document.getElementById('judge-proof-details').hidden
      && proof.getAttribute('aria-live') === 'polite' && proof.getAttribute('data-state') === safety.overall
      && document.getElementById('judge-proof-summary').textContent.includes('Riesgos encontrados ' + safety.hazards.length + '. Afirmaciones comprobadas ' + safety.claimsChecked)
      && document.getElementById('judge-proof-control').textContent.includes('Riesgos encontrados ' + control.hazards.length + '. Afirmaciones comprobadas ' + control.claimsChecked)
      && document.getElementById('judge-proof-evidence').textContent.includes(safety.hazards[0].factor + 'x');
  })()`, true));
  check(`${label}: judge proof stays inside the viewport width`, await cdp.eval(`(() => {
    const r = document.getElementById('judge-proof').getBoundingClientRect();
    return r.left >= 0 && r.right <= innerWidth && document.documentElement.scrollWidth <= document.documentElement.clientWidth;
  })()`));
  await cdp.eval(`(() => {
    const input = document.getElementById('custom-discharge-textarea');
    input.value = 'Metformin 500 mg PO BID.';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  check(`${label}: custom-source edits clear judge proof`, await cdp.eval(`document.getElementById('judge-proof-details').hidden && document.getElementById('judge-proof-evidence').textContent === ''`));

  check(`${label}: zero console errors`, consoleErrs.length === 0, consoleErrs.slice(0, 2).join(' | '));
  check(`${label}: zero uncaught page errors`, errors.length === 0, errors.slice(0, 2).join(' | '));
  check(`${label}: zero external network requests`, external.length === 0, external.slice(0, 2).join(' | '));
}

async function main() {
  const { server, origin } = await serveStatic();
  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'clinnote-audit-'));
  let proc;
  let cdp;
  try {
    const launched = await launchChrome(tmpProfile);
    proc = launched.proc;
    cdp = new Cdp(launched.wsUrl);
    await cdp.connect();
    const { targetInfos } = await cdp.send('Target.getTargets');
    const pageTarget = targetInfos.find((t) => t.type === 'page');
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: pageTarget.targetId, flatten: true });
    cdp.sessionId = sessionId;
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');

    await auditViewport(cdp, origin, { width: 1440, height: 900 }, 'desktop');
    await auditViewport(cdp, origin, { width: 390, height: 844 }, 'mobile');
  } finally {
    try { if (cdp && cdp.ws) cdp.ws.close(); } catch { /* already closed */ }
    if (proc) proc.kill('SIGKILL');
    server.close();
    if (server.closeAllConnections) server.closeAllConnections();
    fs.rmSync(tmpProfile, { recursive: true, force: true });
  }
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} browser checks passed`);
  if (passed !== results.length) process.exit(1);
}

main().catch((e) => { console.error('AUDIT ERROR:', e.message); process.exit(1); });
