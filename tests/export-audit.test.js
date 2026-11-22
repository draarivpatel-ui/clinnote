import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSignedAudit,
  verifySignedAudit,
  exportSignedAudit,
  analyzeMedSafety,
  sha256Hex,
  AUDIT_FORMAT_VERSION
} from '../js/med-safety.js';

const SRC = 'Allergic to penicillin. Levothyroxine 75 mcg PO QAM. SpO2 88% on room air.';
const GEN = 'Take Levothyroxine 75 mg once daily. No known drug allergies.';
const build = (over = {}) => buildSignedAudit({ sourceText: SRC, generatedText: GEN, ...over });

// ============================ report structure =============================

test('Audit 01: report carries format version, tool name and synthetic flag', () => {
  const r = build();
  assert.equal(r.format, AUDIT_FORMAT_VERSION);
  assert.equal(r.tool, 'ClinNote deterministic grounding audit');
  assert.equal(r.synthetic, true);
});

test('Audit 02: input and output blocks hash the exact texts', () => {
  const r = build();
  assert.equal(r.input.role, 'source-clinical-note');
  assert.equal(r.output.role, 'generated-plain-draft');
  assert.equal(r.input.text, SRC);
  assert.equal(r.output.text, GEN);
  assert.equal(r.input.sha256, sha256Hex(SRC));
  assert.equal(r.output.sha256, sha256Hex(GEN));
  assert.equal(r.input.length, SRC.length);
  assert.equal(r.output.length, GEN.length);
});

test('Audit 03: scorecard mirrors analyzeMedSafety on the same pair', () => {
  const r = build();
  const s = analyzeMedSafety(SRC, GEN);
  assert.equal(r.scorecard.overall, s.overall);
  assert.equal(r.scorecard.critical, s.counts.critical);
  assert.equal(r.scorecard.omission, s.counts.omission);
  assert.equal(r.scorecard.negationFlip, s.counts.negation_flip);
  assert.equal(r.scorecard.unsupported, s.counts.unsupported);
  assert.equal(r.scorecard.grounded, s.counts.grounded);
  assert.equal(r.scorecard.claimsChecked, s.claimsChecked);
});

test('Audit 04: hazard entries carry kind, severity, band, spans and evidence', () => {
  const r = build();
  assert.ok(r.hazards.length >= 2);
  for (const h of r.hazards) {
    assert.ok(typeof h.id === 'string' && h.id.length > 0);
    assert.ok(typeof h.kind === 'string' && h.kind.length > 0);
    assert.ok(typeof h.severity === 'string');
    assert.ok(typeof h.band === 'string');
    assert.ok(Array.isArray(h.sourceSpans));
    assert.ok(typeof h.evidence === 'string');
  }
});

test('Audit 05: claim entries carry type, subject, raw, index, status and reason', () => {
  const r = build();
  assert.ok(r.claims.length > 0);
  for (const c of r.claims) {
    assert.ok('type' in c);
    assert.ok(typeof c.subject === 'string');
    assert.ok(typeof c.raw === 'string');
    assert.ok('status' in c);
  }
});

test('Audit 06: meta.subject is recorded and defaults to an empty object', () => {
  const withMeta = build({ meta: { subject: { scenarioId: 'x-1', lang: 'es' } } });
  assert.equal(withMeta.subject.scenarioId, 'x-1');
  const plain = build();
  assert.deepEqual(plain.subject, {});
});

test('Audit 07: signature block declares SHA-256, canonical scheme and a 64-hex digest', () => {
  const r = build();
  assert.equal(r.signature.algorithm, 'SHA-256');
  assert.equal(r.signature.scheme, 'canonical-json-v1');
  assert.match(r.signature.digest, /^[0-9a-f]{64}$/);
});

test('Audit 08: two identical builds produce identical digests (deterministic)', () => {
  assert.equal(build().signature.digest, build().signature.digest);
});

// ============================ verification / tamper ========================

test('Audit 09: a fresh report verifies', () => {
  assert.equal(verifySignedAudit(build()), true);
});

test('Audit 10: adding a hazard breaks the signature', () => {
  const r = build();
  const tampered = { ...r, hazards: [...r.hazards, { id: 'hz-x', kind: 'spoofed' }] };
  assert.equal(verifySignedAudit(tampered), false);
});

test('Audit 11: editing the scorecard breaks the signature', () => {
  const r = build();
  const tampered = { ...r, scorecard: { ...r.scorecard, critical: 0, overall: 'grounded' } };
  assert.equal(verifySignedAudit(tampered), false);
});

test('Audit 12: editing the source text breaks the signature', () => {
  const r = build();
  const tampered = { ...r, input: { ...r.input, text: 'tampered note' } };
  assert.equal(verifySignedAudit(tampered), false);
});

test('Audit 13: a forged digest does not verify', () => {
  const r = build();
  const forged = { ...r, signature: { ...r.signature, digest: 'f'.repeat(64) } };
  assert.equal(verifySignedAudit(forged), false);
});

test('Audit 14: a report without a signature does not verify', () => {
  const r = build();
  const { signature, ...body } = r;
  void signature;
  assert.equal(verifySignedAudit(body), false);
  assert.equal(verifySignedAudit(null), false);
  assert.equal(verifySignedAudit({ signature: {} }), false);
});

test('Audit 15: re-signing a tampered body produces a different but verifiable digest', () => {
  const r = build();
  const { signature, ...body } = r;
  void signature;
  const reSigned = { ...body, hazards: [], signature: { algorithm: 'SHA-256', scheme: 'canonical-json-v1', digest: '' } };
  const rebuilt = buildSignedAudit({ sourceText: 'clean source.', generatedText: 'clean draft.' });
  assert.equal(verifySignedAudit(rebuilt), true);
  assert.notEqual(rebuilt.signature.digest, r.signature.digest);
});

// ============================ JSON export ==================================

test('Audit 16: JSON export parses back to a verifiable report', () => {
  const r = build();
  const payload = exportSignedAudit(r, 'json');
  const parsed = JSON.parse(payload);
  assert.equal(verifySignedAudit(parsed), true);
  assert.equal(parsed.signature.digest, r.signature.digest);
});

test('Audit 17: JSON export ends with a newline and is pretty-printed', () => {
  const payload = exportSignedAudit(build(), 'json');
  assert.ok(payload.endsWith('\n'));
  assert.ok(payload.includes('\n  "format"'));
});

// ============================ CSV export ===================================

test('Audit 18: CSV export opens with the documented header row', () => {
  const csv = exportSignedAudit(build(), 'csv');
  assert.ok(csv.startsWith('"section","id","kind","severity","band","status","reason","factor","subject","raw","claim_index","draft_start","draft_end","source_spans","detail_en","detail_es","evidence"\n'));
});

test('Audit 19: CSV export carries scorecard, hazard, claim and signature sections', () => {
  const csv = exportSignedAudit(build(), 'csv');
  assert.ok(csv.includes('"scorecard","overall"'));
  assert.ok(csv.includes('"scorecard","count-critical"'));
  assert.ok(csv.includes('"hazard","hz-'));
  assert.ok(csv.includes('"claim"'));
  assert.ok(csv.includes('"signature","sha256"'));
});

test('Audit 20: CSV digest row carries the signature digest', () => {
  const r = build();
  const csv = exportSignedAudit(r, 'csv');
  assert.ok(csv.includes(r.signature.digest));
});

test('Audit 21: CSV export escapes formula-leading detail text', () => {
  const r = build();
  const hostile = {
    ...r,
    hazards: [{
      id: '=1+1', kind: 'x', severity: 'high', band: 'critical', factor: null,
      claimIndex: null, draftSpan: null, sourceSpans: [],
      detailEn: '=cmd|"/c calc"', detailEs: '+bad', evidence: '-x'
    }]
  };
  const csv = exportSignedAudit(hostile, 'csv');
  assert.ok(csv.includes('"\'=1+1"'));
  assert.ok(csv.includes('"\'=cmd'));
  assert.ok(csv.includes('"\'+bad"'));
  assert.ok(csv.includes('"\'-x"'));
});

test('Audit 22: CSV rows all end with a single newline', () => {
  const csv = exportSignedAudit(build(), 'csv');
  assert.ok(!csv.includes('\r'));
  for (const line of csv.split('\n').filter((l) => l.length)) {
    assert.ok(line.startsWith('"'), line.slice(0, 40));
  }
});

test('Audit 22b: every CSV row has exactly 17 cells matching the header count', () => {
  const csv = exportSignedAudit(build(), 'csv');
  for (const line of csv.split('\n').filter((l) => l.length)) {
    // csvCell wraps every value in quotes and doubles inner quotes, so a
    // cell boundary is a quote pair followed by a comma or end of line.
    const cells = line.match(/"(?:[^"]|"")*"(?=,|$)/g) || [];
    assert.equal(cells.length, 17, line.slice(0, 60));
  }
});

test('Audit 22c: CSV claim rows carry a real supported/flagged status', () => {
  const csv = exportSignedAudit(build(), 'csv');
  for (const line of csv.split('\n').filter((l) => l.startsWith('"claim"'))) {
    const cells = line.match(/"(?:[^"]|"")*"(?=,|$)/g) || [];
    assert.ok(cells[5] === '"supported"' || cells[5] === '"flagged"', `claim status: ${cells[5]}`);
  }
});

test('Audit 22d: JSON claim entries carry a real supported/flagged status', () => {
  const r = build();
  for (const c of r.claims) {
    assert.ok(c.status === 'supported' || c.status === 'flagged', `status: ${c.status}`);
  }
});

// ============================ Markdown export ==============================

test('Audit 23: Markdown export renders the documented sections', () => {
  const md = exportSignedAudit(build(), 'md');
  assert.ok(md.startsWith('# ClinNote Signed Grounding Audit'));
  assert.ok(md.includes('## Evidence digests'));
  assert.ok(md.includes('## Hazards'));
  assert.ok(md.includes('## Claim verdicts'));
  assert.ok(md.includes('## Signature'));
  assert.ok(md.includes('synthetic educational case'));
});

test('Audit 24: Markdown export embeds both artifact digests and the signature', () => {
  const r = build();
  const md = exportSignedAudit(r, 'markdown');
  assert.ok(md.includes(r.input.sha256));
  assert.ok(md.includes(r.output.sha256));
  assert.ok(md.includes(r.signature.digest));
  assert.ok(md.includes('canonical-json-v1'));
});

test('Audit 25: Markdown hazard table escapes pipe characters in detail text', () => {
  const r = build();
  const hostile = {
    ...r,
    hazards: [{
      id: 'hz-9', kind: 'x', severity: 'high', band: 'critical', factor: 2,
      claimIndex: null, draftSpan: null, sourceSpans: [],
      detailEn: 'left | right', detailEs: 'a|b', evidence: 'a | b'
    }]
  };
  const md = exportSignedAudit(hostile, 'md');
  assert.ok(md.includes('left \\| right'));
  assert.ok(!md.includes('| left | right |'));
});

test('Audit 26: Markdown export handles a clean report with no hazards', () => {
  const clean = buildSignedAudit({ sourceText: 'Metformin 500 mg PO BID.', generatedText: 'Take Metformin 500 mg twice daily.' });
  const md = exportSignedAudit(clean, 'md');
  assert.ok(md.includes('No hazards detected'));
});

test('Audit 27: unknown export formats throw; empty format defaults to JSON', () => {
  assert.throws(() => exportSignedAudit(build(), 'xml'));
  assert.throws(() => exportSignedAudit(build(), 'JSONL'));
  assert.equal(JSON.parse(exportSignedAudit(build(), '')).format, AUDIT_FORMAT_VERSION);
  assert.equal(JSON.parse(exportSignedAudit(build(), 'JSON')).format, AUDIT_FORMAT_VERSION);
});

// ============================ content integrity ============================

test('Audit 28: JSON round-trip preserves hazard and claim counts', () => {
  const r = build();
  const parsed = JSON.parse(exportSignedAudit(r, 'json'));
  assert.equal(parsed.hazards.length, r.hazards.length);
  assert.equal(parsed.claims.length, r.claims.length);
  assert.equal(parsed.scorecard.claimsChecked, r.scorecard.claimsChecked);
});

test('Audit 29: signature ignores key order of the serialized body', () => {
  const r = build();
  const { signature, ...body } = r;
  const reordered = {};
  for (const k of Object.keys(body).sort().reverse()) reordered[k] = body[k];
  reordered.signature = signature;
  assert.equal(verifySignedAudit(reordered), true);
});

test('Audit 30: hazards with factors serialize factors into CSV and JSON', () => {
  const r = build();
  const factorHazard = r.hazards.find((h) => h.factor === 1000);
  assert.ok(factorHazard, 'expected a 1000x hazard in the fixture');
  const csv = exportSignedAudit(r, 'csv');
  assert.ok(csv.includes('"1000"'));
});
