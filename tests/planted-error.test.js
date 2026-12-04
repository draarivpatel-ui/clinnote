import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLINICAL_SCENARIOS,
  locateJargonSpans,
  verifyGeneratedText
} from '../js/clinnote-engine.js';
import {
  analyzeMedSafety,
  getPlantedErrorDraft,
  plantedErrorSource,
  PLANTED_ERROR_DRAFTS
} from '../js/med-safety.js';

/* One-click demo cases. Each seeded draft is a preset's own plain-language
   text with one sentence changed or added, so the scorecard shows that
   single catch and nothing else. */

const EXPECTED = {
  'dose-unit-1000x': { kind: 'unit_mismatch', band: 'critical', severity: 'critical', source: 'Levothyroxine 75 mcg', draft: 'Levothyroxine 75 mg' },
  'dropped-negation': { kind: 'negation_flip', band: 'negation_flip', severity: 'critical', source: 'dyspnea', draft: 'dyspnea' },
  'ibuprofen-blood-thinner': { kind: 'contraindicated_order', band: 'critical', severity: 'critical', source: 'Ibuprofen', draft: 'Ibuprofen 200 mg' }
};

const scenarioOf = (seeded) => CLINICAL_SCENARIOS.find((s) => s.id === seeded.scenarioId);
const auditSeeded = (seeded) => {
  const source = plantedErrorSource(seeded);
  return { source, safety: analyzeMedSafety(source, seeded.draftEn, verifyGeneratedText(source, seeded.draftEn)) };
};
const inside = (text, span) => Boolean(span)
  && Number.isInteger(span.start) && Number.isInteger(span.end)
  && span.start >= 0 && span.end > span.start && span.end <= text.length;
const sentences = (text) => text.split(/(?<=[.!?])\s+/).filter(Boolean);

// ============================ case definitions =============================

test('Planted 01: three seeded cases carry unique ids, both languages and a real preset', () => {
  assert.equal(PLANTED_ERROR_DRAFTS.length, 3);
  assert.deepEqual(PLANTED_ERROR_DRAFTS.map((s) => s.id), Object.keys(EXPECTED));
  for (const seeded of PLANTED_ERROR_DRAFTS) {
    assert.equal(getPlantedErrorDraft(seeded.id), seeded, seeded.id);
    assert.ok(scenarioOf(seeded), `${seeded.id} names an unknown preset`);
    for (const field of ['labelEn', 'labelEs', 'plantedEn', 'plantedEs', 'draftEn', 'expectedKind']) {
      assert.equal(typeof seeded[field], 'string', `${seeded.id}.${field}`);
      assert.ok(seeded[field].trim().length > 0, `${seeded.id}.${field} is empty`);
    }
    assert.notEqual(seeded.labelEn, seeded.labelEs, `${seeded.id} needs a Spanish label`);
    assert.equal(seeded.expectedKind, EXPECTED[seeded.id].kind, `${seeded.id} expectedKind`);
    assert.ok(!/[\u2013\u2014]/.test(JSON.stringify(seeded)), `${seeded.id} must not use long dashes`);
  }
  assert.equal(getPlantedErrorDraft('not-a-case'), null);
});

test('Planted 02: a case without its own note audits the preset note, and one with a note audits that', () => {
  for (const seeded of PLANTED_ERROR_DRAFTS) {
    const own = typeof seeded.sourceText === 'string' && seeded.sourceText.trim().length > 0;
    assert.equal(plantedErrorSource(seeded), own ? seeded.sourceText : scenarioOf(seeded).rawClinicalNote, seeded.id);
  }
  assert.equal(plantedErrorSource(null), '');
});

test('Planted 03: each draft is the preset plain text with exactly one sentence changed or added', () => {
  for (const seeded of PLANTED_ERROR_DRAFTS) {
    const curated = scenarioOf(seeded).curatedPlainEn;
    const changed = sentences(seeded.draftEn).filter((s) => !curated.includes(s));
    assert.equal(changed.length, 1, `${seeded.id} should plant one change, found ${JSON.stringify(changed)}`);
    assert.ok(seeded.draftEn.startsWith(curated.slice(0, 40)), `${seeded.id} should open like the preset text`);
    /* The preset text minus the sentence the draft replaced is all still there. */
    const replaced = sentences(curated).filter((s) => !seeded.draftEn.includes(s));
    assert.ok(replaced.length <= 1, `${seeded.id} rewrites more than one preset sentence`);
  }
});

test('Planted 04: the dropped-negation note is the preset note plus one sentence that negates a term', () => {
  const seeded = getPlantedErrorDraft('dropped-negation');
  const preset = scenarioOf(seeded).rawClinicalNote;
  const note = seeded.sourceText;
  let head = 0;
  while (head < preset.length && note[head] === preset[head]) head += 1;
  let tail = 0;
  while (tail < preset.length - head && note[note.length - 1 - tail] === preset[preset.length - 1 - tail]) tail += 1;
  const inserted = note.slice(head, note.length - tail);
  assert.equal(inserted.trim(), 'No dyspnea at rest.');
  assert.equal(note.slice(0, head) + note.slice(note.length - tail), preset, 'removing the inserted sentence gives back the preset note');
  const negated = locateJargonSpans(note).filter((span) => span.negated);
  assert.deepEqual(negated.map((span) => span.text), ['dyspnea']);
  /* No shipped preset carries a negated term, which is why this case brings its own note. */
  for (const scenario of CLINICAL_SCENARIOS) {
    assert.equal(locateJargonSpans(scenario.rawClinicalNote).filter((span) => span.negated).length, 0, scenario.id);
  }
});

// ============================ what the check catches =======================

test('Planted 05: each case yields exactly one hazard of its expected kind', () => {
  for (const seeded of PLANTED_ERROR_DRAFTS) {
    const { safety } = auditSeeded(seeded);
    const want = EXPECTED[seeded.id];
    assert.equal(safety.hazards.length, 1, `${seeded.id}: ${JSON.stringify(safety.hazards.map((h) => h.kind))}`);
    const h = safety.hazards[0];
    assert.equal(h.kind, want.kind, seeded.id);
    assert.equal(h.band, want.band, seeded.id);
    assert.equal(h.severity, want.severity, seeded.id);
    assert.equal(safety.overall, 'critical', seeded.id);
  }
});

test('Planted 06: the hazard cites the exact source and draft characters behind the error', () => {
  for (const seeded of PLANTED_ERROR_DRAFTS) {
    const { source, safety } = auditSeeded(seeded);
    const want = EXPECTED[seeded.id];
    const h = safety.hazards[0];
    assert.equal(h.sourceSpans.length, 1, seeded.id);
    assert.ok(inside(source, h.sourceSpans[0]), `${seeded.id} source span lies inside the note`);
    assert.equal(source.slice(h.sourceSpans[0].start, h.sourceSpans[0].end), want.source, `${seeded.id} source span`);
    assert.ok(inside(seeded.draftEn, h.draftSpan), `${seeded.id} draft span lies inside the draft`);
    assert.equal(seeded.draftEn.slice(h.draftSpan.start, h.draftSpan.end), want.draft, `${seeded.id} draft span`);
    assert.ok(h.evidence.includes(want.source), `${seeded.id} quotes the source excerpt`);
    assert.ok(h.titleEn && h.titleEs && h.detailEn && h.detailEs, `${seeded.id} needs text in both languages`);
    assert.notEqual(h.titleEn, h.titleEs, seeded.id);
  }
});

test('Planted 07: a seeded draft plants no omission and nothing unbacked', () => {
  for (const seeded of PLANTED_ERROR_DRAFTS) {
    const { safety } = auditSeeded(seeded);
    /* One hazard row, and its band is the planted one. Grounded claims and
       hazards are counted separately: a negation flip is found by the hazard
       engine beside the verified claims, and several rows for one drug fold
       into a single contraindicated order. */
    assert.equal(safety.hazards.length, 1, seeded.id);
    assert.equal(safety.hazards[0].band, EXPECTED[seeded.id].band, seeded.id);
    assert.equal(safety.counts.omission, 0, `${seeded.id} plants no omission`);
    assert.equal(safety.counts.unsupported, 0, `${seeded.id} plants nothing unbacked`);
    assert.equal(safety.counts.critical + safety.counts.negation_flip, 1, `${seeded.id} plants exactly one catch`);
    assert.ok(safety.counts.grounded >= 10, `${seeded.id} should leave most claims grounded`);
    assert.ok(safety.claimsChecked >= safety.counts.grounded, `${seeded.id} cannot ground more claims than it checked`);
  }
});

test('Planted 08: the preset plain text stays grounded on every case source (the control)', () => {
  for (const seeded of PLANTED_ERROR_DRAFTS) {
    const { source } = auditSeeded(seeded);
    const control = analyzeMedSafety(source, scenarioOf(seeded).curatedPlainEn, verifyGeneratedText(source, scenarioOf(seeded).curatedPlainEn));
    assert.equal(control.hazards.length, 0, `${seeded.id} control`);
    assert.equal(control.overall, 'grounded', `${seeded.id} control`);
  }
});

test('Planted 09: the unit flip swaps micrograms for milligrams and nothing else in that order', () => {
  const seeded = getPlantedErrorDraft('dose-unit-1000x');
  const { safety } = auditSeeded(seeded);
  const h = safety.hazards[0];
  assert.equal(h.factor, 1000);
  const changed = sentences(seeded.draftEn).filter((s) => !scenarioOf(seeded).curatedPlainEn.includes(s));
  assert.equal(changed.length, 1);
  assert.ok(/Levothyroxine 75 mg/.test(changed[0]) && !/75 mcg/.test(changed[0]), changed[0]);
  assert.match(h.detailEn, /75 mg/);
  assert.match(h.detailEn, /75 mcg/);
  assert.match(h.detailEn, /1000x/);
});

test('Planted 10: the dropped negation asserts a term the source negates', () => {
  const seeded = getPlantedErrorDraft('dropped-negation');
  const { source, safety } = auditSeeded(seeded);
  const h = safety.hazards[0];
  const span = h.sourceSpans[0];
  const lexicon = locateJargonSpans(source).find((s) => s.start === span.start && s.end === span.end);
  assert.ok(lexicon, 'the cited source span is a lexicon term');
  assert.equal(lexicon.negated, true, 'and the source negates it');
  assert.match(source.slice(span.start - 3, span.start), /No /);
  assert.match(h.detailEn, /negates/);
  assert.match(h.detailEn, /asserts/);
});

test('Planted 11: the contraindicated order cites the drug inside the source avoid clause', () => {
  const seeded = getPlantedErrorDraft('ibuprofen-blood-thinner');
  const { source, safety } = auditSeeded(seeded);
  const h = safety.hazards[0];
  const span = h.sourceSpans[0];
  const clauseEnd = source.indexOf('risk.', span.start);
  const clause = source.slice(source.lastIndexOf('. ', span.start) + 2, clauseEnd);
  assert.ok(/contraindicated/.test(clause), clause);
  assert.ok(clause.includes(source.slice(span.start, span.end)), 'the cited drug sits inside that clause');
  assert.match(h.detailEn, /lists it among medicines to avoid/);
  /* The order itself is new to the draft; the preset text never orders it. */
  assert.ok(!scenarioOf(seeded).curatedPlainEn.includes('take Ibuprofen 200 mg'));
});
