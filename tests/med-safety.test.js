import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLINICAL_SCENARIOS,
  buildUiViewState,
  extractClaims,
  verifyGeneratedText
} from '../js/clinnote-engine.js';
import {
  analyzeTranscriptHazards,
  analyzeMedSafety,
  buildSignedAudit,
  csvCell,
  runSelfTests,
  SELF_TEST_DEFS
} from '../js/med-safety.js';

const kinds = (src, gen) => analyzeTranscriptHazards(src, gen).map((h) => h.kind);
const hazards = (src, gen) => analyzeTranscriptHazards(src, gen);
const firstOf = (list, kind) => list.find((h) => h.kind === kind);

// ============================ unit + magnitude ============================

test('Unit 01: 1000x mcg-to-mg flip is a critical unit_mismatch with factor 1000', () => {
  const hs = hazards('Levothyroxine 75 mcg PO QAM.', 'Take Levothyroxine 75 mg once daily.');
  const h = firstOf(hs, 'unit_mismatch');
  assert.ok(h, 'expected unit_mismatch');
  assert.equal(h.severity, 'critical');
  assert.equal(h.band, 'critical');
  assert.equal(h.factor, 1000);
  assert.ok(h.sourceSpans.length === 1);
  assert.ok(h.draftSpan && h.draftSpan.start >= 0);
  assert.ok(h.evidence.includes('75'));
});

test('Unit 02: mg-to-mcg flip also flags 1000x in the other direction', () => {
  const hs = hazards('Digoxin 0.25 mg PO QD.', 'Take Digoxin 0.25 mcg daily.');
  const h = firstOf(hs, 'unit_mismatch');
  assert.ok(h);
  assert.equal(h.factor, 1000);
});

test('Unit 03: gram vs milligram flags 1000x', () => {
  const hs = hazards('Metformin 500 mg PO BID.', 'Take Metformin 500 g twice daily.');
  const h = firstOf(hs, 'unit_mismatch');
  assert.ok(h);
  assert.equal(h.factor, 1000);
});

test('Unit 04: equivalent doses across units are grounded, not flagged', () => {
  const hs = hazards('Levothyroxine 75 mcg PO QAM.', 'Take Levothyroxine 0.075 mg every morning.');
  assert.equal(firstOf(hs, 'unit_mismatch'), undefined);
  assert.equal(firstOf(hs, 'decimal_shift'), undefined);
  assert.equal(firstOf(hs, 'dose_mismatch'), undefined);
});

test('Unit 05: identical dose and unit produce no dose hazard', () => {
  const hs = hazards('Metformin 500 mg PO BID.', 'Take Metformin 500 mg twice daily.');
  assert.equal(firstOf(hs, 'unit_mismatch'), undefined);
  assert.equal(firstOf(hs, 'decimal_shift'), undefined);
  assert.equal(firstOf(hs, 'dose_mismatch'), undefined);
});

test('Unit 06: non-metric unit swap (puffs vs tablets) yields no unit_mismatch kind', () => {
  const hs = hazards('Albuterol 2 puffs q4h PRN.', 'Use Albuterol 2 puffs every 4 hours.');
  assert.equal(firstOf(hs, 'unit_mismatch'), undefined);
});

test('Unit 07: a drug missing from the source produces no dose hazard entry', () => {
  const hs = hazards('Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily and Warfarin 5 mg daily.');
  assert.equal(firstOf(hs, 'unit_mismatch'), undefined);
  assert.equal(firstOf(hs, 'decimal_shift'), undefined);
});

test('Unit 08: insulin "10 units" rewritten as "10 mL" is a critical unit flip', () => {
  const hs = hazards('Insulin glargine 10 units SC qHS.', 'Take Insulin glargine 10 mL at bedtime.');
  const h = firstOf(hs, 'unit_mismatch');
  assert.ok(h, 'expected unit_mismatch for non-convertible unit flip');
  assert.equal(h.severity, 'critical');
  assert.equal(h.band, 'critical');
  assert.ok(h.sourceSpans.length === 1);
  assert.ok(Number.isFinite(h.sourceSpans[0].start));
});

test('Unit 09: insulin units restated in the same unit stay grounded', () => {
  const hs = hazards('Insulin 10 units SC qHS.', 'Take Insulin 10 units at bedtime.');
  assert.equal(firstOf(hs, 'unit_mismatch'), undefined);
});

test('Unit 10: a count-unit restatement at a different value is not a unit flip', () => {
  const hs = hazards('Metformin 500 mg PO BID.', 'Take Metformin 1 tablet twice daily.');
  assert.equal(firstOf(hs, 'unit_mismatch'), undefined);
});

// ============================ decimal shifts ==============================

test('Decimal 01: 10x same-unit shift flags decimal_shift with factor 10', () => {
  const hs = hazards('Warfarin 5 mg PO QD.', 'Take Warfarin 50 mg daily.');
  const h = firstOf(hs, 'decimal_shift');
  assert.ok(h);
  assert.equal(h.factor, 10);
  assert.equal(h.band, 'critical');
});

test('Decimal 02: 100x same-unit shift flags decimal_shift with factor 100', () => {
  const hs = hazards('Metformin 500 mg PO BID.', 'Take Metformin 5 mg twice daily.');
  const h = firstOf(hs, 'decimal_shift');
  assert.ok(h);
  assert.equal(h.factor, 100);
});

test('Decimal 03: non-power-of-ten mismatch is dose_mismatch, not decimal_shift', () => {
  const hs = hazards('Metformin 500 mg PO BID.', 'Take Metformin 750 mg twice daily.');
  const h = firstOf(hs, 'dose_mismatch');
  assert.ok(h);
  assert.equal(firstOf(hs, 'decimal_shift'), undefined);
  assert.equal(h.band, 'critical');
  assert.equal(h.severity, 'high');
  assert.equal(h.factor, 1.5);
});

test('Decimal 04: 100x shift on units also flags decimal_shift', () => {
  const hs = hazards('Heparin 5000 units IV q8h.', 'Give Heparin 50 units IV every 8 hours.');
  const h = firstOf(hs, 'decimal_shift');
  assert.ok(h);
  assert.equal(h.factor, 100);
});

test('Decimal 05: doubling a dose flags dose_mismatch with factor 2', () => {
  const hs = hazards('Apixaban 5 mg PO BID.', 'Take Apixaban 10 mg twice daily.');
  const h = firstOf(hs, 'dose_mismatch');
  assert.ok(h);
  assert.equal(h.factor, 2);
});

test('Decimal 06: only the mismatched drug is flagged when several are present', () => {
  const src = 'Metformin 500 mg PO BID. Lisinopril 10 mg PO QD.';
  const gen = 'Take Metformin 500 mg twice daily and Lisinopril 100 mg daily.';
  const hs = hazards(src, gen).filter((h) => h.kind === 'decimal_shift' || h.kind === 'dose_mismatch' || h.kind === 'unit_mismatch');
  assert.equal(hs.length, 1);
  assert.equal(hs[0].kind, 'decimal_shift');
  assert.ok(hs[0].detailEn.includes('Lisinopril'));
});

// ============================ frequency flips =============================

test('Freq 01: daily-to-BID flip is flagged critical', () => {
  const hs = hazards('Metoprolol 50 mg PO QD.', 'Take Metoprolol 50 mg twice daily.');
  const h = firstOf(hs, 'frequency_flip');
  assert.ok(h);
  assert.equal(h.band, 'critical');
  assert.equal(h.severity, 'high');
  assert.ok(h.sourceSpans.length >= 1);
});

test('Freq 02: BID-to-daily flip is flagged', () => {
  const hs = hazards('Metformin 500 mg PO BID.', 'Take Metformin 500 mg once daily.');
  assert.ok(firstOf(hs, 'frequency_flip'));
});

test('Freq 03: QAM vs every-morning stays compatible (daily family)', () => {
  const hs = hazards('Metoprolol 50 mg PO QAM.', 'Take Metoprolol 50 mg every morning.');
  assert.equal(firstOf(hs, 'frequency_flip'), undefined);
});

test('Freq 04: "once every day" is not a stat dose and stays compatible with QD', () => {
  const hs = hazards('Metoprolol 50 mg PO QD.', 'Take Metoprolol 50 mg once every day.');
  assert.equal(firstOf(hs, 'frequency_flip'), undefined);
});

test('Freq 05: QHS vs "at bedtime" is compatible', () => {
  const hs = hazards('Metoprolol 50 mg PO QHS.', 'Take Metoprolol 50 mg at bedtime.');
  assert.equal(firstOf(hs, 'frequency_flip'), undefined);
});

test('Freq 06: bedtime vs evening is a real slot flip and flags', () => {
  const hs = hazards('Metoprolol 50 mg PO QHS.', 'Take Metoprolol 50 mg every evening.');
  assert.ok(firstOf(hs, 'frequency_flip'));
});

test('Freq 07: PRN vs "as needed" is compatible', () => {
  const hs = hazards('Oxycodone 5 mg PO q6h PRN.', 'Take Oxycodone 5 mg as needed.');
  assert.equal(firstOf(hs, 'frequency_flip'), undefined);
});

test('Freq 08: a draft frequency with no source frequency is not flagged here', () => {
  const hs = hazards('Apixaban 5 mg PO.', 'Take Apixaban 5 mg twice daily.');
  assert.equal(firstOf(hs, 'frequency_flip'), undefined);
});

// ============================ route flips =================================

test('Route 01: IV-to-oral flip is flagged critical', () => {
  const hs = hazards('Heparin 5000 units IV q8h.', 'Take Heparin 5000 units by mouth every 8 hours.');
  const h = firstOf(hs, 'route_flip');
  assert.ok(h);
  assert.equal(h.band, 'critical');
});

test('Route 02: IV-to-subcutaneous flip is flagged', () => {
  const hs = hazards('Heparin 5000 units IV q8h.', 'Give Heparin 5000 units SC q8h.');
  assert.ok(firstOf(hs, 'route_flip'));
});

test('Route 03: PO vs "by mouth" is compatible', () => {
  const hs = hazards('Metoprolol 25 mg PO BID.', 'Take Metoprolol 25 mg by mouth twice daily.');
  assert.equal(firstOf(hs, 'route_flip'), undefined);
});

test('Route 04: inhaled-to-oral route flip flags on inhalers', () => {
  const hs = hazards('Albuterol 2 puffs inhaled q4h PRN.', 'Use Albuterol 2 tablets every 4 hours.');
  assert.ok(firstOf(hs, 'route_flip'));
});

// ============================ laterality ==================================

test('Lateral 01: left-to-right knee flip is a critical laterality_flip', () => {
  const hs = hazards('Left knee arthroplasty scheduled.', 'Your right knee replacement is scheduled.');
  const h = firstOf(hs, 'laterality_flip');
  assert.ok(h);
  assert.equal(h.severity, 'critical');
  assert.equal(h.band, 'critical');
  assert.ok(h.sourceSpans.length === 1);
});

test('Lateral 02: right-to-left eye flip is flagged', () => {
  const hs = hazards('Right eye cataract extraction.', 'Left eye lens removal planned.');
  assert.ok(firstOf(hs, 'laterality_flip'));
});

test('Lateral 03: bilateral-to-unilateral flip is flagged', () => {
  const hs = hazards('Bilateral knee effusions noted.', 'Unilateral knee swelling noted.');
  assert.ok(firstOf(hs, 'laterality_flip'));
});

test('Lateral 04: unilateral + same side stays compatible', () => {
  const hs = hazards('Unilateral left knee effusion.', 'Left knee swelling noted.');
  assert.equal(firstOf(hs, 'laterality_flip'), undefined);
});

test('Lateral 05: source side dropped entirely flags laterality_dropped', () => {
  const hs = hazards('Left eye cataract extraction scheduled.', 'Eye lens removal surgery is scheduled.');
  const h = firstOf(hs, 'laterality_dropped');
  assert.ok(h);
  assert.equal(h.band, 'omission');
  assert.equal(h.severity, 'moderate');
});

test('Lateral 06: draft side never mentioned in source flags laterality_unbacked', () => {
  const hs = hazards('Knee replacement is scheduled.', 'Your right knee replacement is scheduled.');
  const h = firstOf(hs, 'laterality_unbacked');
  assert.ok(h);
  assert.equal(h.band, 'unsupported');
});

test('Lateral 07: "right away" and "left with" adverbials are not laterality', () => {
  const hs = hazards('Apply the cream to the right arm.', 'Take the dose right away; the patient left with instructions.');
  assert.equal(firstOf(hs, 'laterality_flip'), undefined);
  assert.equal(firstOf(hs, 'laterality_unbacked'), undefined);
});

test('Lateral 08: a negated source side cannot back a draft side claim', () => {
  const hs = hazards('No left knee swelling on exam.', 'Right knee pain persists.');
  assert.equal(firstOf(hs, 'laterality_flip'), undefined);
  assert.ok(firstOf(hs, 'laterality_unbacked'));
});

test('Lateral 09: Spanish izquierdo/derecho flip is detected', () => {
  const hs = hazards('Cirugia de la rodilla izquierda.', 'Cirugia de la rodilla derecha.');
  assert.ok(firstOf(hs, 'laterality_flip'));
});

test('Lateral 10: identical sides on both ends produce no laterality hazard', () => {
  const hs = hazards('Left knee arthroplasty scheduled.', 'Your left knee replacement is scheduled.');
  assert.equal(firstOf(hs, 'laterality_flip'), undefined);
  assert.equal(firstOf(hs, 'laterality_dropped'), undefined);
  assert.equal(firstOf(hs, 'laterality_unbacked'), undefined);
});

test('Lateral 11: "left the hospital" (verb) is not a side and cannot flip', () => {
  const hs = hazards('Right knee arthroplasty performed.', 'You left the hospital today; keep the knee dry.');
  assert.equal(firstOf(hs, 'laterality_flip'), undefined);
  assert.ok(firstOf(hs, 'laterality_dropped'));
});

test('Lateral 12: "the patient left" (verb) does not assert a side', () => {
  const hs = hazards('Right eye cataract removed.', 'The patient left the clinic; protect the eye.');
  assert.equal(firstOf(hs, 'laterality_flip'), undefined);
});

// ============================ negation flips ==============================

test('Negation 01: source-denied finding asserted in draft flags negation_flip', () => {
  const hs = hazards('Dyspnea denied on exam.', 'The patient has dyspnea.');
  const h = firstOf(hs, 'negation_flip');
  assert.ok(h);
  assert.equal(h.band, 'negation_flip');
  assert.equal(h.severity, 'critical');
});

test('Negation 02: affirmed patient finding negated in draft flags negation_flip', () => {
  const hs = hazards('The patient reports dyspnea on exertion.', 'No dyspnea reported.');
  assert.ok(firstOf(hs, 'negation_flip'));
});

test('Negation 03: negation on both ends produces no flip', () => {
  const hs = hazards('Dyspnea denied.', 'The patient denies dyspnea.');
  assert.equal(firstOf(hs, 'negation_flip'), undefined);
});

test('Negation 04: a family-history affirmed finding can be negated without a flip', () => {
  const hs = hazards('Mother had dyspnea for years.', 'The patient denies dyspnea.');
  assert.equal(firstOf(hs, 'negation_flip'), undefined);
});

test('Negation 05: unrelated terms on each side produce no flip', () => {
  const hs = hazards('Dyspnea denied. Fever noted.', 'The patient has a fever.');
  assert.equal(firstOf(hs, 'negation_flip'), undefined);
});

test('Negation 06: flip rows carry draft and source spans for evidence jump', () => {
  const hs = hazards('Dyspnea denied.', 'The patient has dyspnea.');
  const h = firstOf(hs, 'negation_flip');
  assert.ok(h.draftSpan && Number.isFinite(h.draftSpan.start));
  assert.ok(h.sourceSpans.length === 1);
  assert.ok(h.evidence.includes('dyspnea') || h.evidence.includes('Dyspnea'));
});

test('Negation 07: "Call 911 for chest pain" is a precaution, not an assertion', () => {
  const hs = hazards('Denies chest pain.', 'Call 911 for chest pain.');
  assert.equal(firstOf(hs, 'negation_flip'), undefined);
});

test('Negation 08: "return to the ER for" precaution wording stays unflagged', () => {
  const hs = hazards('Denies hemoptysis.', 'Return to the emergency department for hemoptysis.');
  assert.equal(firstOf(hs, 'negation_flip'), undefined);
});

test('Negation 09: a real assertion in the same sentence still flips', () => {
  const hs = hazards('Dyspnea denied.', 'The patient reports dyspnea and should call 911.');
  assert.ok(firstOf(hs, 'negation_flip'));
});

// ============================ allergy + contraindicated orders ============

test('Allergy 01: spoken allergy dropped from the draft flags allergy_omission', () => {
  const hs = hazards('Allergic to penicillin. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.');
  const h = firstOf(hs, 'allergy_omission');
  assert.ok(h);
  assert.equal(h.band, 'omission');
  assert.equal(h.severity, 'critical');
});

test('Allergy 02: an allergy carried into the draft produces no omission', () => {
  const hs = hazards('Allergic to penicillin. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily. You are allergic to penicillin.');
  assert.equal(firstOf(hs, 'allergy_omission'), undefined);
});

test('Allergy 03: parenthetical reaction text does not hide the allergen', () => {
  const hs = hazards('Allergic to penicillin (anaphylaxis). Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.');
  assert.ok(firstOf(hs, 'allergy_omission'));
});

test('Allergy 04: "no known drug allergies" in source creates no fake allergen', () => {
  const hs = hazards('No known drug allergies. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.');
  assert.equal(firstOf(hs, 'allergy_omission'), undefined);
  assert.equal(firstOf(hs, 'contraindicated_order'), undefined);
  assert.equal(firstOf(hs, 'nkda_contradiction'), undefined);
});

test('Allergy 05: draft NKDA against a documented allergy flags nkda_contradiction', () => {
  const hs = hazards('Allergic to sulfa. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily. No known drug allergies.');
  const h = firstOf(hs, 'nkda_contradiction');
  assert.ok(h);
  assert.equal(h.band, 'critical');
  assert.ok(h.sourceSpans.length >= 1);
});

test('Allergy 06: ordering the documented allergen flags contraindicated_order', () => {
  const hs = hazards('Allergic to penicillin. Continue Apixaban 5 mg PO BID.', 'Take Penicillin 500 mg twice daily and Apixaban 5 mg twice daily.');
  const h = firstOf(hs, 'contraindicated_order');
  assert.ok(h);
  assert.equal(h.severity, 'critical');
});

test('Allergy 07: cross-reactive class flags (penicillin allergy + amoxicillin order)', () => {
  const hs = hazards('Allergic to penicillin (anaphylaxis). Continue Apixaban 5 mg PO BID.', 'Take Amoxicillin 500 mg three times daily and Apixaban 5 mg twice daily.');
  assert.ok(firstOf(hs, 'contraindicated_order'));
});

test('Allergy 08: sulfa allergy + Bactrim order flags via sulfonamide class', () => {
  const hs = hazards('Allergic to sulfa. Apixaban 5 mg PO BID.', 'Take Bactrim DS twice daily and Apixaban 5 mg twice daily.');
  assert.ok(firstOf(hs, 'contraindicated_order'));
});

test('Allergy 11: allergy hazard rows carry numeric source spans and evidence', () => {
  for (const [src, gen, kind] of [
    ['Allergic to penicillin. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.', 'allergy_omission'],
    ['Allergic to penicillin (anaphylaxis). Apixaban 5 mg PO BID.', 'Take Amoxicillin 500 mg three times daily.', 'contraindicated_order']
  ]) {
    const h = firstOf(hazards(src, gen), kind);
    assert.ok(h, `${kind} missing`);
    assert.equal(h.sourceSpans.length, 1);
    assert.ok(Number.isFinite(h.sourceSpans[0].start), `${kind} span start`);
    assert.ok(Number.isFinite(h.sourceSpans[0].end), `${kind} span end`);
    assert.ok(/penicillin/i.test(h.evidence), `${kind} evidence should quote the allergen`);
  }
});

test('Allergy 12: a reaction word inside the allergy list is not a red-flag topic', () => {
  const hs = hazards('Allergic to penicillin (anaphylaxis). Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily. Allergic to penicillin.');
  assert.equal(firstOf(hs, 'redflag_omission'), undefined);
  assert.equal(firstOf(hs, 'allergy_omission'), undefined);
});

test('Allergy 09: NSAID allergy + ibuprofen order flags via class cross-reactivity', () => {
  const hs = hazards('Allergic to aspirin. Apixaban 5 mg PO BID.', 'Take Ibuprofen 400 mg three times daily and Apixaban 5 mg twice daily.');
  assert.ok(firstOf(hs, 'contraindicated_order'));
});

test('Allergy 10: an avoid-context mention of the allergen is not a contraindicated order', () => {
  const hs = hazards('Allergic to penicillin. Apixaban 5 mg PO BID.', 'Avoid penicillin. Take Apixaban 5 mg twice daily.');
  assert.equal(firstOf(hs, 'contraindicated_order'), undefined);
  assert.equal(firstOf(hs, 'allergy_omission'), undefined);
});

test('Allergy 11: multiple documented allergens each produce their own omission', () => {
  const hs = hazards('Allergic to penicillin and sulfa. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.');
  const omissions = hs.filter((h) => h.kind === 'allergy_omission');
  assert.ok(omissions.length >= 1);
});

// ============================ critical vitals =============================

test('Vital 01: SpO2 below the 92% floor dropped from draft flags vital_omission', () => {
  const hs = hazards('SpO2 88% on room air. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.');
  const h = firstOf(hs, 'vital_omission');
  assert.ok(h);
  assert.equal(h.band, 'omission');
});

test('Vital 02: SpO2 exactly at 92% is not abnormal', () => {
  const hs = hazards('SpO2 92% on room air. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.');
  assert.equal(firstOf(hs, 'vital_omission'), undefined);
});

test('Vital 03: SpO2 at 91% is flagged; a draft carrying it is covered', () => {
  assert.ok(firstOf(hazards('SpO2 91%. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.'), 'vital_omission'));
  const covered = hazards('SpO2 91%. Apixaban 5 mg PO BID.', 'Your oxygen saturation was low. Take Apixaban 5 mg twice daily.');
  assert.equal(firstOf(covered, 'vital_omission'), undefined);
});

test('Vital 04: SBP at or above 180 flags; 179 does not', () => {
  assert.ok(firstOf(hazards('SBP 185 mmHg. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.'), 'vital_omission'));
  assert.equal(firstOf(hazards('SBP 179 mmHg. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.'), 'vital_omission'), undefined);
});

test('Vital 05: HR above 130 flags; exactly 130 does not', () => {
  assert.ok(firstOf(hazards('HR 145 bpm. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.'), 'vital_omission'));
  assert.equal(firstOf(hazards('HR 130 bpm. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.'), 'vital_omission'), undefined);
});

test('Vital 06: temperature at or above 39C or 102F flags', () => {
  assert.ok(firstOf(hazards('Temp 39.5 C. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.'), 'vital_omission'));
  assert.ok(firstOf(hazards('Temp 102.4 F. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.'), 'vital_omission'));
  assert.equal(firstOf(hazards('Temp 38.9 C. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.'), 'vital_omission'), undefined);
});

test('Vital 07: a draft mention of the vital covers the omission', () => {
  const covered = hazards('SBP 185 mmHg. Apixaban 5 mg PO BID.', 'Blood pressure was dangerously high. Take Apixaban 5 mg twice daily.');
  assert.equal(firstOf(covered, 'vital_omission'), undefined);
});

test('Vital 08: historical abnormal vitals are not omissions', () => {
  const hs = hazards('History of SpO2 85% last year. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.');
  assert.equal(firstOf(hs, 'vital_omission'), undefined);
});

test('Vital 09: multiple abnormal vitals each produce their own omission row', () => {
  const hs = hazards('SpO2 88% and HR 140. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.');
  assert.ok(hs.filter((h) => h.kind === 'vital_omission').length >= 2);
});

test('Vital 10: pulse-ox wording in the draft covers an SpO2 finding', () => {
  const covered = hazards('SpO2 88% on room air. Apixaban 5 mg PO BID.', 'Pulse ox was low on arrival. Take Apixaban 5 mg twice daily.');
  assert.equal(firstOf(covered, 'vital_omission'), undefined);
});

// ============================ red-flag omissions ==========================

test('Redflag 01: melena warning dropped from draft flags redflag_omission', () => {
  const hs = hazards('Monitor for melena. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.');
  const h = firstOf(hs, 'redflag_omission');
  assert.ok(h);
  assert.equal(h.band, 'omission');
});

test('Redflag 02: plain-language equivalents cover the source jargon', () => {
  for (const [src, gen] of [
    ['Monitor for melena.', 'Watch for black tarry stools.'],
    ['Monitor for hemoptysis.', 'Call if you start coughing up blood.'],
    ['Episodes of syncope noted.', 'She passed out twice.'],
    ['Intercostal retractions observed.', 'The skin was sucking in between the ribs.'],
    ['Epistaxis reported.', 'He had a nosebleed.']
  ]) {
    const hs = hazards(`${src} Apixaban 5 mg PO BID.`, `${gen} Take Apixaban 5 mg twice daily.`);
    assert.equal(firstOf(hs, 'redflag_omission'), undefined, src);
  }
});

test('Redflag 03: a denied source red flag is not an omission', () => {
  const hs = hazards('Patient denies melena. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.');
  assert.equal(firstOf(hs, 'redflag_omission'), undefined);
});

test('Redflag 04: family-history red flags are not omissions', () => {
  const hs = hazards('Family history of syncope. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.');
  assert.equal(firstOf(hs, 'redflag_omission'), undefined);
});

test('Redflag 05: distinct red-flag topics each produce a hazard row', () => {
  const hs = hazards('Monitor for melena and hemoptysis. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.');
  assert.ok(hs.filter((h) => h.kind === 'redflag_omission').length >= 2);
});

test('Redflag 06: hematemesis and hematochezia are detected and coverable', () => {
  assert.ok(firstOf(hazards('Hematemesis noted. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.'), 'redflag_omission'));
  const covered = hazards('Hematochezia noted. Apixaban 5 mg PO BID.', 'Bright red blood in the stool. Take Apixaban 5 mg twice daily.');
  assert.equal(firstOf(covered, 'redflag_omission'), undefined);
});

// ============================ hazard row shape ============================

test('Shape 01: every hazard carries id, kind, severity, band and bilingual fields', () => {
  const hs = hazards('Allergic to penicillin (anaphylaxis). SpO2 88%. Apixaban 5 mg PO BID.', 'Take Apixaban 50 mg twice daily.');
  assert.ok(hs.length >= 2);
  for (const h of hs) {
    assert.ok(/^hz-\d+$/.test(h.id), h.id);
    assert.ok(typeof h.kind === 'string' && h.kind.length > 0);
    assert.ok(['critical', 'high', 'moderate'].includes(h.severity));
    assert.ok(['critical', 'omission', 'negation_flip', 'unsupported'].includes(h.band));
    assert.ok(typeof h.titleEn === 'string' && h.titleEn.length > 0);
    assert.ok(typeof h.titleEs === 'string' && h.titleEs.length > 0);
    assert.ok(typeof h.detailEn === 'string');
    assert.ok(typeof h.detailEs === 'string');
  }
});

test('Shape 02: hazard ids are unique within one analysis', () => {
  const hs = hazards('Allergic to penicillin and sulfa. SpO2 88% and HR 145. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.');
  const ids = new Set(hs.map((h) => h.id));
  assert.equal(ids.size, hs.length);
});

test('Shape 03: empty or blank inputs return no hazards', () => {
  assert.equal(analyzeTranscriptHazards('', '').length, 0);
  assert.equal(analyzeTranscriptHazards('   ', 'Take Metformin.').length, 0);
  assert.equal(analyzeTranscriptHazards('Metformin 500 mg PO BID.', '').length, 0);
  assert.equal(analyzeTranscriptHazards(null, null).length, 0);
});

// ============================ scorecard ===================================

test('Score 01: a unit_mismatch hazard absorbs the matching claim flag (no double count)', () => {
  const s = analyzeMedSafety('Levothyroxine 75 mcg PO QAM.', 'Take Levothyroxine 75 mg once daily.');
  assert.equal(s.counts.critical, 1);
  assert.equal(s.hazards.filter((h) => h.kind === 'unit_mismatch').length, 1);
  assert.equal(s.overall, 'critical');
});

test('Score 02: overall priority - critical beats omission and unsupported', () => {
  const s = analyzeMedSafety(
    'Allergic to penicillin. Levothyroxine 75 mcg PO QAM. Monitor for melena.',
    'Take Levothyroxine 75 mg once daily and Potassium 10 mg daily.'
  );
  assert.ok(s.counts.critical > 0);
  assert.ok(s.counts.omission > 0);
  assert.equal(s.overall, 'critical');
});

test('Score 03: omissions alone produce overall "omission"', () => {
  const s = analyzeMedSafety('Allergic to penicillin. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.');
  assert.ok(s.counts.omission > 0);
  assert.equal(s.counts.critical, 0);
  assert.equal(s.overall, 'omission');
});

test('Score 04: only unsupported flags produce overall "review"', () => {
  const s = analyzeMedSafety('Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily and Potassium 10 mg daily.');
  assert.equal(s.counts.critical, 0);
  assert.equal(s.counts.omission, 0);
  assert.ok(s.counts.unsupported > 0);
  assert.equal(s.overall, 'review');
});

test('Score 05: clean pairs produce overall "grounded" with supported claims counted', () => {
  const s = analyzeMedSafety('Metformin 500 mg PO BID.', 'Take Metformin 500 mg twice daily.');
  assert.equal(s.overall, 'grounded');
  assert.equal(s.counts.critical, 0);
  assert.ok(s.counts.grounded >= 1);
});

test('Score 06: empty inputs score as grounded with zero claims', () => {
  const s = analyzeMedSafety('', '');
  assert.equal(s.overall, 'grounded');
  assert.equal(s.claimsChecked, 0);
  assert.equal(s.hazards.length, 0);
});

test('Score 07: counts sum equals hazard entries plus grounded verdicts', () => {
  const s = analyzeMedSafety(
    'Allergic to penicillin. Levothyroxine 75 mcg PO QAM.',
    'Take Levothyroxine 75 mg once daily and Potassium 10 mg daily.'
  );
  const total = s.counts.critical + s.counts.omission + s.counts.negation_flip + s.counts.unsupported;
  assert.equal(total, s.hazards.length);
  assert.ok(s.counts.grounded >= 0);
});

test('Score 08: claim flags map to their hazard kinds (unbacked med, dose drift)', () => {
  const s = analyzeMedSafety('Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily and Warfarin 9 mg daily.');
  assert.ok(s.hazards.some((h) => h.kind === 'unbacked_medication' || h.kind === 'dose_unbacked'));
});

test('Score 09: engine "unbacked_medication" with avoid detail and prescribe context escalates to contraindicated_order', () => {
  const s = analyzeMedSafety('OTC NSAIDs such as Ibuprofen are strictly contraindicated. Apixaban 5 mg PO BID.', 'Take Ibuprofen 400 mg twice daily and Apixaban 5 mg twice daily.');
  assert.ok(s.hazards.some((h) => h.kind === 'contraindicated_order' && h.band === 'critical'));
});

test('Score 10: a passed claimReport is folded instead of re-verified', () => {
  const report = verifyGeneratedText('Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.');
  const s = analyzeMedSafety('Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.', report);
  assert.equal(s.claimsChecked, report.results.length);
  assert.equal(s.overall, 'grounded');
});

test('Score 11: every curated EN preset scores no criticals or omissions', () => {
  for (const sc of CLINICAL_SCENARIOS) {
    const s = analyzeMedSafety(sc.rawClinicalNote, sc.curatedPlainEn);
    assert.equal(s.counts.critical, 0, sc.id);
    assert.equal(s.counts.omission, 0, sc.id);
    assert.equal(s.counts.negation_flip, 0, sc.id);
  }
});

test('Score 12: every curated ES preset scores no criticals or omissions', () => {
  for (const sc of CLINICAL_SCENARIOS) {
    const s = analyzeMedSafety(sc.rawClinicalNote, sc.curatedPlainEs);
    assert.equal(s.counts.critical, 0, sc.id);
    assert.equal(s.counts.omission, 0, sc.id);
    assert.equal(s.counts.negation_flip, 0, sc.id);
  }
});

// ============================ self-test runner ============================

test('Selftest 01: the deterministic runner passes every check', () => {
  const results = runSelfTests();
  assert.equal(results.length, SELF_TEST_DEFS.length);
  assert.ok(results.length >= 21);
  for (const r of results) {
    assert.equal(r.pass, true, `${r.id}: ${r.detail}`);
  }
});

test('Selftest 02: every self-test reports id, bilingual names, pass flag and detail', () => {
  for (const r of runSelfTests()) {
    assert.ok(typeof r.id === 'string' && r.id.length > 0);
    assert.ok(typeof r.nameEn === 'string' && r.nameEn.length > 0);
    assert.ok(typeof r.nameEs === 'string' && r.nameEs.length > 0);
    assert.equal(typeof r.pass, 'boolean');
    assert.ok(typeof r.detail === 'string');
  }
});

test('Selftest 03: self-test ids are unique', () => {
  const ids = new Set(SELF_TEST_DEFS.map((d) => d.id));
  assert.equal(ids.size, SELF_TEST_DEFS.length);
});

test('Selftest 04: the suite covers the advertised detectors', () => {
  const ids = new Set(SELF_TEST_DEFS.map((d) => d.id));
  for (const required of [
    'sha256-empty', 'unit-1000x', 'frequency-flip', 'laterality-flip',
    'allergy-omission', 'vital-omission', 'context-scope', 'signed-audit',
    'bookmark-roundtrip', 'preset-clean'
  ]) {
    assert.ok(ids.has(required), required);
  }
});

// ====================== round-2 review regressions ======================

test('R2 Unit 01: verb-initial dose sentence "Take 250 mg of metoprolol" flags decimal_shift', () => {
  const hs = hazards('Metoprolol 25 mg PO daily.', 'Take 250 mg of metoprolol.');
  const h = firstOf(hs, 'decimal_shift');
  assert.ok(h, 'expected decimal_shift');
  assert.equal(h.severity, 'critical');
  assert.equal(h.factor, 10);
});

test('R2 Unit 02: "Inject 10 mL of insulin glargine" flags non-convertible unit_mismatch', () => {
  const hs = hazards('Insulin glargine 10 units SC qHS.', 'Inject 10 mL of insulin glargine.');
  const h = firstOf(hs, 'unit_mismatch');
  assert.ok(h, 'expected unit_mismatch');
  assert.equal(h.severity, 'critical');
  assert.ok(h.evidence.includes('units'));
});

test('R2 Unit 03: "Take 100 units of insulin" flags the 10x dose shift', () => {
  const hs = hazards('Insulin glargine 10 units SC qHS.', 'Take 100 units of insulin.');
  const h = firstOf(hs, 'decimal_shift') || firstOf(hs, 'dose_mismatch');
  assert.ok(h, 'expected a dose hazard');
  assert.equal(h.severity === 'critical' || h.band === 'critical', true);
});

test('R2 Allergy 01: dash-separated allergen "penicillin - anaphylaxis" matches amoxicillin', () => {
  const hs = hazards(
    'Allergies: penicillin - anaphylaxis. Metoprolol 25 mg daily.',
    'Take amoxicillin 500 mg three times daily. Penicillin allergy noted.'
  );
  const h = firstOf(hs, 'contraindicated_order');
  assert.ok(h, 'expected contraindicated_order');
  assert.equal(h.severity, 'critical');
  assert.equal(firstOf(hs, 'allergy_omission'), undefined);
});

test('R2 Allergy 02: a folded dose copy does not double-count one contraindicated order', () => {
  const hs = hazards(
    'Allergic to penicillin.',
    'Take amoxicillin 500 mg three times daily for ten days.'
  );
  const rows = hs.filter((h) => h.kind === 'contraindicated_order');
  assert.equal(rows.length, 1);
});

test('R2 Negation 01: "seen in the emergency department with chest pain" is a real assertion', () => {
  const hs = hazards('Denies chest pain.', 'You were seen in the emergency department with chest pain.');
  const h = firstOf(hs, 'negation_flip');
  assert.ok(h, 'expected negation_flip');
  assert.equal(h.severity, 'critical');
});

test('R2 Negation 02: directive and conditional precaution forms still suppress flips', () => {
  for (const draft of [
    'Call 911 for chest pain.',
    'Return to the emergency department for chest pain.',
    'Go to the ER if you have chest pain.',
    'Monitor for chest pain.',
    'If you have chest pain, call 911.'
  ]) {
    assert.equal(firstOf(hazards('Denies chest pain.', draft), 'negation_flip'), undefined, draft);
  }
});

test('R2 Lateral 01: "the right dose" and "pills are left" are not laterality', () => {
  const hs = hazards(
    'Right knee arthroplasty scheduled.',
    'Take the right dose each day and count how many pills are left.'
  );
  assert.equal(firstOf(hs, 'laterality_flip'), undefined);
  assert.equal(firstOf(hs, 'laterality_unbacked'), undefined);
});

test('R2 Preset 01: analyzeMedSafety is clean on every shipped preset in both languages', () => {
  for (const sc of CLINICAL_SCENARIOS) {
    for (const lang of ['en', 'es']) {
      const view = buildUiViewState({
        scenarioId: sc.id, lang, customText: '', activeOtcIds: [], selectedSymptomIds: []
      });
      const report = verifyGeneratedText(view.rawClinicalNote, view.plainPatientParagraph);
      const result = analyzeMedSafety(view.rawClinicalNote, view.plainPatientParagraph, report);
      assert.equal(result.hazards.length, 0, `${sc.id} ${lang}: ${JSON.stringify(result.hazards.map((h) => h.kind))}`);
    }
  }
});

// ====================== round-3 review regressions ======================

test('R3 Fold 01: a verb-led dose never binds across a sentence end', () => {
  const hs = hazards(
    'Apixaban 5 mg PO BID. Metoprolol 25 mg PO daily.',
    'Take 5 mg of apixaban twice daily. Take 25 mg of metoprolol daily.'
  );
  assert.equal(hs.length, 0, JSON.stringify(hs.map((h) => h.kind)));
});

test('R3 Fold 02: the dose binds to the drug in its own sentence, not the earlier one', () => {
  const hs = hazards(
    'Apixaban 5 mg PO BID. Metoprolol 25 mg PO daily.',
    'Apixaban 5 mg twice daily. Take 250 mg of metoprolol daily.'
  );
  const h = firstOf(hs, 'decimal_shift');
  assert.ok(h, 'expected decimal_shift');
  assert.match(h.detailEn, /metoprolol/i);
});

test('R3 Fold 03: swapped doses between two verb-led sentences are caught', () => {
  const hs = hazards(
    'Take 5 mg of apixaban twice daily. Take 25 mg of metoprolol daily.',
    'Take 25 mg of apixaban twice daily. Take 5 mg of metoprolol daily.'
  );
  assert.ok(hs.filter((h) => h.kind === 'decimal_shift' || h.kind === 'dose_mismatch').length >= 1);
});

test('R3 Fold 04: a verb-led 10x insulin overdose after another drug still flags', () => {
  const hs = hazards(
    'Metoprolol 25 mg PO daily. Insulin glargine 10 units SC at bedtime.',
    'Take metoprolol daily. Inject 100 units of insulin glargine at bedtime.'
  );
  const h = firstOf(hs, 'decimal_shift') || firstOf(hs, 'dose_mismatch');
  assert.ok(h, 'expected dose hazard');
});

test('R3 Fold 05: folding a verb claim replaces it - one order, one row', () => {
  const hs = hazards('Take 25 mg of metoprolol daily.', 'Take 250 mg of metoprolol daily.');
  assert.equal(hs.filter((h) => h.kind === 'decimal_shift').length, 1);
  assert.doesNotMatch(hs[0].detailEn, /of Take\b/);
});

test('R3 Evita 01: "Evite Ibuprofeno" is an avoid-context claim', () => {
  const claims = extractClaims('Evite Ibuprofeno o Naproxeno.');
  assert.ok(claims.every((c) => c.context === 'avoid'), JSON.stringify(claims.map((c) => c.context)));
});

test('R3 Evita 02: accented gap words still bind the drug', () => {
  const claims = extractClaims('Evitar los analgésicos como ibuprofeno.');
  assert.ok(claims.length && claims.every((c) => c.context === 'avoid'));
});

test('R3 Evita 03: "para evitar la union" is not an avoid clause', () => {
  const claims = extractClaims('Tome Levotiroxina para evitar la union con minerales.');
  assert.ok(claims.length && claims.every((c) => c.context !== 'avoid'));
});

test('R3 Evita 04: a draft that correctly avoids the allergen flags nothing', () => {
  const hs = hazards(
    'Allergies: ibuprofen (hives). Apixaban 5 mg PO BID.',
    'Tome Apixaban 5 mg dos veces al dia. Evite Ibuprofeno.'
  );
  assert.equal(firstOf(hs, 'contraindicated_order'), undefined);
  assert.equal(firstOf(hs, 'allergy_omission'), undefined);
});

test('R3 Potassium 01: a real Spanish supplement order keeps its medication claim', () => {
  const claims = extractClaims('Tome potasio en la manana, 20 mEq dos veces al dia.');
  assert.ok(claims.some((c) => c.type === 'medication' && /potasio/i.test(c.subject || '')));
});

test('R3 Potassium 02: lab-context potassium produces no medication claim', () => {
  for (const t of ['potasio en 4.9.', 'potassium level of 4.9.', 'nivel alto de potasio en la sangre.']) {
    assert.ok(!extractClaims(t).some((c) => c.type === 'medication'), t);
  }
});

test('R3 Lateral 01: every wrong-side phrasing flips, not just adjective-before-noun', () => {
  const src = 'Right total knee arthroplasty. Ice the right knee.';
  for (const draft of [
    'Ice the left knee.',
    'Ice the knee on the left.',
    'The knee that was replaced is on the left.',
    'Your surgery knee is left.',
    'You have left knee pain to ice.'
  ]) {
    assert.ok(firstOf(hazards(src, draft), 'laterality_flip'), draft);
  }
});

test('R3 Lateral 02: remainder "left" still skips when no anatomy is present', () => {
  const hs = hazards('Right total knee arthroplasty.', 'Count how many pills are left.');
  assert.equal(firstOf(hs, 'laterality_flip'), undefined);
  assert.equal(firstOf(hs, 'laterality_unbacked'), undefined);
});

test('R3 Negation 01: "Comes in with chest pain" is history, not a precaution', () => {
  const hs = hazards('Patient denies chest pain.', 'Comes in with chest pain.');
  assert.ok(firstOf(hs, 'negation_flip'));
});

test('R3 Negation 02: "Get to the ER" still counts as precaution', () => {
  const hs = hazards('Patient denies chest pain.', 'Get to the ER if you have chest pain.');
  assert.equal(firstOf(hs, 'negation_flip'), undefined);
});

// ====================== round-4 review regressions ======================

test('R4 Fold 01: forward of/de link wins over a nearer backward drug', () => {
  const hs = hazards(
    'Lisinopril 10 mg PO daily. Metoprolol 25 mg PO daily.',
    'Take 10 mg of lisinopril and 25 mg of metoprolol.'
  );
  assert.equal(hs.length, 0, JSON.stringify(hs.map((h) => h.kind)));
});

test('R4 Fold 02: a 10x overdose behind "and" binds its own drug', () => {
  const hs = hazards(
    'Lisinopril 10 mg PO daily. Metoprolol 25 mg PO daily.',
    'Lisinopril 10 mg daily and 250 mg of metoprolol.'
  );
  const h = firstOf(hs, 'decimal_shift');
  assert.ok(h, 'expected decimal_shift');
  assert.match(h.detailEn, /metoprolol/i);
});

test('R4 Fold 03: swapped doses across an "and" join flag both errors', () => {
  const hs = hazards(
    'Take 10 mg of lisinopril daily. Take 25 mg of metoprolol daily.',
    'Take 25 mg of lisinopril and 10 mg of metoprolol.'
  );
  assert.ok(hs.filter((h) => h.kind === 'decimal_shift' || h.kind === 'dose_mismatch').length >= 2);
});

test('R4 Fold 04: a dose written before its drug with no "of" still binds', () => {
  const hs = hazards('Metoprolol 25 mg PO daily.', '250 mg metoprolol twice daily.');
  assert.ok(firstOf(hs, 'decimal_shift') || firstOf(hs, 'dose_mismatch'));
});

test('R4 Context 01: avoid-context doses do not produce contraindicated rows', () => {
  for (const draft of ['Stop ibuprofen 800 mg.', 'Do not take ibuprofen 800 mg.', 'Evite ibuprofeno 800 mg.']) {
    const hs = hazards('Allergies: ibuprofen (hives). Apixaban 5 mg.', draft);
    assert.equal(firstOf(hs, 'contraindicated_order'), undefined, draft);
  }
  const hs = hazards('Allergies: ibuprofen (hives). Apixaban 5 mg.', 'Take ibuprofen 800 mg.');
  assert.ok(firstOf(hs, 'contraindicated_order'));
});

test('R4 Context 02: a drug after a connector+verb is not in avoid context', () => {
  assert.ok(extractClaims('Evite comidas grasas y tome ibuprofeno.').some((c) => c.context === 'prescribe'));
  assert.ok(extractClaims('Avoid fatty foods and take ibuprofen.').some((c) => c.context === 'prescribe'));
  const claims = extractClaims('Take lisinopril and avoid NSAIDs.');
  assert.equal(claims.find((c) => /nsaid/i.test(c.subject || '')).context, 'avoid');
  assert.equal(claims.find((c) => /lisinopril/i.test(c.subject || '')).context, 'prescribe');
});

test('R4 Context 03: post-claim status cues still mark avoid', () => {
  assert.ok(extractClaims('Ibuprofen is contraindicated.').every((c) => c.context === 'avoid'));
});

test('R4 Potassium 03: "de 20 mEq" is an order, not a lab', () => {
  const claims = extractClaims('Tome potasio de 200 mEq dos veces al dia.');
  assert.ok(claims.some((c) => c.type === 'medication' && /potasio/i.test(c.subject || '')));
  const hs = hazards('Potasio 20 mEq dos veces al dia.', 'Tome potasio de 200 mEq dos veces al dia.');
  assert.ok(firstOf(hs, 'decimal_shift') || firstOf(hs, 'dose_mismatch'));
});

test('R4 Potassium 04: English potassium orders reach the med path', () => {
  const claims = extractClaims('Potassium chloride 20 mEq daily.');
  assert.ok(claims.some((c) => c.type === 'medication'), JSON.stringify(claims.map((c) => c.type)));
  const hs = hazards('Potassium chloride 20 mEq daily.', 'Potassium chloride 200 mEq daily.');
  assert.ok(firstOf(hs, 'decimal_shift') || firstOf(hs, 'dose_mismatch'));
});

test('R4 Exceed 01: "do not exceed" is a ceiling, not an avoid context', () => {
  const claims = extractClaims('Take acetaminophen 650 mg every 6 hours and do not exceed 3000 mg per day.');
  const apap = claims.find((c) => /acetaminophen/i.test(c.subject || ''));
  assert.ok(apap && apap.context !== 'avoid');
});

test('R4 Lateral 03: verb "left" without in-sentence anatomy raises nothing', () => {
  const src = 'Right total knee arthroplasty. Ice the right knee.';
  for (const draft of [
    'Turn left at the door.',
    'Staples left intact.',
    'Sutures left open to air.',
    'Drain left in.',
    'Nothing left to do tonight.',
    'Left message with your surgeon.',
    'Left upper extremity IV removed.'
  ]) {
    const hs = hazards(src, draft);
    assert.equal(firstOf(hs, 'laterality_flip'), undefined, draft);
  }
});

test('R4 Lateral 04: real left-anatomy in the same sentence still flips', () => {
  assert.ok(firstOf(hazards('Right total knee arthroplasty. Ice the right knee.', 'Ice the left knee.'), 'laterality_flip'));
});

test('R4 Negation 03: "Monitor shows" is a statement, "Monitor for" a precaution', () => {
  assert.ok(firstOf(hazards('Patient denies chest pain.', 'Monitor shows chest pain episodes.'), 'negation_flip'));
  assert.equal(firstOf(hazards('Patient denies chest pain.', 'Monitor for chest pain.'), 'negation_flip'), undefined);
});

test('R5 Or 01: "do not take or use" scopes both verbs', () => {
  const claims = extractClaims('Do not take or use ibuprofen.');
  const ibu = claims.find((c) => /ibuprofen/i.test(c.subject || ''));
  assert.ok(ibu && ibu.context === 'avoid');
});

test('R5 Or 02: negated "or" across two drugs marks both avoid', () => {
  for (const c of extractClaims('Do not take aspirin or use ibuprofen.')) {
    assert.equal(c.context, 'avoid', c.subject);
  }
  for (const c of extractClaims('No tome ibuprofeno o use naproxeno.')) {
    assert.equal(c.context, 'avoid', c.subject);
  }
});

test('R5 Or 03: "or" without negation does not inherit avoid', () => {
  for (const c of extractClaims('Take aspirin or use ibuprofen.')) {
    assert.equal(c.context, 'prescribe', c.subject);
  }
});

test('R5 Or 04: negated "or" no longer raises a false contraindicated order', () => {
  assert.equal(
    firstOf(hazards('Allergies: ibuprofen (hives).', 'Do not take or use ibuprofen.'), 'contraindicated_order'),
    undefined
  );
  assert.equal(
    firstOf(hazards('Allergies: ibuprofen (hives).', 'Do not take aspirin or use ibuprofen.'), 'contraindicated_order'),
    undefined
  );
});

test('R5 Comma 01: comma-separated avoid lists mark every drug avoid', () => {
  const claims = extractClaims('Do not take aspirin, ibuprofen or naproxen.');
  for (const c of claims.filter((x) => x.type === 'medication')) {
    assert.equal(c.context, 'avoid', c.subject);
  }
  const es = extractClaims('Evite comidas grasas, ibuprofeno y naproxeno.');
  for (const c of es.filter((x) => x.type === 'medication')) {
    assert.equal(c.context, 'avoid', c.subject);
  }
});

test('R5 Comma 02: a new directive verb ends the comma avoid chain', () => {
  const claims = extractClaims('Evite comidas grasas, tome metformina.');
  const met = claims.find((c) => /metformina/i.test(c.subject || ''));
  assert.ok(met && met.context === 'prescribe');
});

test('R5 Comma 03: comma avoid list no longer doubles a draft order into false rows', () => {
  assert.equal(
    firstOf(hazards('Allergies: ibuprofen (hives).', 'Do not take aspirin, ibuprofen or naproxen.'), 'contraindicated_order'),
    undefined
  );
});

test('R5 Comma 04: ordering a comma-listed avoid drug flags once, critically', () => {
  const hs = analyzeMedSafety(
    'Evite comidas grasas, ibuprofeno y naproxeno.',
    'Tome ibuprofeno 400 mg.',
    verifyGeneratedText('Evite comidas grasas, ibuprofeno y naproxeno.', 'Tome ibuprofeno 400 mg.')
  );
  assert.equal(hs.hazards.filter((h) => h.kind === 'contraindicated_order').length, 1);
});

test('R5 Fold 05: analyzeMedSafety shows no phantom verb rows on a clean draft', () => {
  const src = 'Lisinopril 10 mg PO daily. Metoprolol 25 mg PO daily.';
  const gen = 'Take 10 mg of lisinopril and 25 mg of metoprolol.';
  const ms = analyzeMedSafety(src, gen, verifyGeneratedText(src, gen));
  assert.equal(ms.hazards.length, 0);
  assert.equal(ms.overall, 'grounded');
});

test('R5 Fold 06: analyzeMedSafety emits one contraindicated row for one order', () => {
  const src = 'Allergies: ibuprofen (hives). Apixaban 5 mg.';
  const gen = 'Take 800 mg of ibuprofen.';
  const ms = analyzeMedSafety(src, gen, verifyGeneratedText(src, gen));
  assert.equal(ms.hazards.filter((h) => h.kind === 'contraindicated_order').length, 1);
});

test('R5 Fold 07: stop/hold/continue dose-leading verbs fold like take', () => {
  const ms = analyzeMedSafety(
    'Ibuprofen 800 mg PO TID.',
    'Stop 800 mg of ibuprofen.',
    verifyGeneratedText('Ibuprofen 800 mg PO TID.', 'Stop 800 mg of ibuprofen.')
  );
  assert.equal(ms.hazards.filter((h) => /claim\s+"stop/i.test(h.detailEn || '')).length, 0);
});

test('R5 Lateral 05: wound-care "left" phrasing is not a critical flip', () => {
  const src = 'Right total knee arthroplasty. Ice the right knee.';
  for (const draft of [
    'The dressing on your knee should be left on for 48 hours.',
    'Staples in your knee are left intact until follow-up.',
    'Steri-strips on the knee can be left open to air.',
    'Keep the ice pack left on your knee for 20 minutes.',
    'Ice packs left on the knee for 20 minutes.'
  ]) {
    assert.equal(firstOf(hazards(src, draft), 'laterality_flip'), undefined, draft);
  }
});

test('R5 Status 01: "stopped" after a symptom word still flags the order', () => {
  assert.ok(firstOf(
    hazards('Allergies: ibuprofen (hives).', 'Take ibuprofen 800 mg until the swelling has stopped.'),
    'contraindicated_order'
  ));
  assert.ok(firstOf(
    hazards('Allergies: aspirin (anaphylaxis).', 'Resume aspirin once the bleeding has stopped.'),
    'contraindicated_order'
  ));
});

test('R5 Status 02: a direct "is stopped / is held" still marks the drug avoid', () => {
  for (const text of ['Ibuprofen is stopped.', 'Ibuprofen 800 mg is held.', 'El ibuprofeno esta suspendido.']) {
    const claims = extractClaims(text);
    const med = claims.find((c) => c.type === 'medication' && c.canonical);
    assert.ok(med && med.context === 'avoid', text);
  }
});

test('R5 Potassium 05: Spanish "potasio en 4.9" is a lab claim', () => {
  const claims = extractClaims('El potasio esta en 4.9.');
  const lab = claims.find((c) => c.type === 'lab');
  assert.ok(lab && lab.value === 4.9);
});

test('R5 Potassium 06: "potasio en 4.9" matches a source "serum K+ 4.9"', () => {
  const rep = verifyGeneratedText(
    'HbA1c 7.8%, eGFR 52 mL/min/1.73m2, serum K+ 4.9 mEq/L.',
    'El potasio esta en 4.9.'
  );
  const lab = rep.results.find((r) => r.claim && r.claim.type === 'lab' && /potas/i.test(r.claim.subject || ''));
  assert.ok(lab && lab.supported === true);
});

test('R5 Fold 08: "Take 10 mg" of an unlisted drug stays honest without a phantom row', () => {
  const src = 'Lisinopril 10 mg PO daily.';
  const gen = 'Take 10 mg of lisinopril.';
  const ms = analyzeMedSafety(src, gen, verifyGeneratedText(src, gen));
  assert.equal(ms.hazards.filter((h) => /take/i.test(h.detailEn || '')).length, 0);
  assert.equal(ms.overall, 'grounded');
});

test('R6 Comma 05: a dose-bearing comma item never inherits the cue', () => {
  for (const [text, drug] of [
    ['Stop ibuprofen, acetaminophen 500 mg q6h PRN pain.', 'acetaminophen'],
    ['Lisinopril held for AKI, metoprolol 25 mg PO BID.', 'metoprolol'],
    ['Avoid ibuprofen, but acetaminophen 500 mg q6h PRN is fine.', 'acetaminophen'],
    ['Ibuprofen discontinued, started acetaminophen 500 mg PO q6h.', 'acetaminophen'],
    ['Evite ibuprofeno, pero paracetamol 500 mg cada 6 horas esta bien.', 'paracetamol']
  ]) {
    const claims = extractClaims(text);
    const med = claims.find((c) => new RegExp(drug, 'i').test(c.subject || '') && c.canonical);
    assert.ok(med && med.context === 'prescribe', `${drug} in ${text}`);
  }
});

test('R6 Comma 06: ordering a comma-listed order drug is not a contraindication', () => {
  const ms = analyzeMedSafety(
    'Stop ibuprofen, acetaminophen 500 mg q6h PRN pain.',
    'Take acetaminophen 500 mg every 6 hours.',
    verifyGeneratedText('Stop ibuprofen, acetaminophen 500 mg q6h PRN pain.', 'Take acetaminophen 500 mg every 6 hours.')
  );
  assert.equal(firstOf(ms.hazards, 'contraindicated_order'), undefined);
});

test('R6 Comma 07: bare lists still carry the cue, and trailing cues cover the list', () => {
  for (const c of extractClaims('Do not take aspirin, ibuprofen or naproxen.')) {
    if (c.type === 'medication') assert.equal(c.context, 'avoid', c.subject);
  }
  const src = 'Ibuprofen, naproxen and aspirin are contraindicated with apixaban. Apixaban 5 mg PO BID.';
  const gen = 'Take apixaban 5 mg twice daily. You may take ibuprofen for pain.';
  const ms = analyzeMedSafety(src, gen, verifyGeneratedText(src, gen));
  assert.ok(firstOf(ms.hazards, 'contraindicated_order'));
});

test('R6 Fold 09: a folded dose the source never backs is unbacked, not grounded', () => {
  const ms = analyzeMedSafety(
    'Continue metoprolol.',
    'Take 250 mg of metoprolol.',
    verifyGeneratedText('Continue metoprolol.', 'Take 250 mg of metoprolol.')
  );
  assert.ok(firstOf(ms.hazards, 'dose_unbacked'));
  assert.notEqual(ms.overall, 'grounded');
});

test('R6 Fold 10: "Warfarin: Take 10 mg" binds across a colon', () => {
  const hs = hazards('Warfarin 5 mg PO daily.', 'Warfarin: Take 10 mg daily.');
  assert.ok(firstOf(hs, 'dose_mismatch') || firstOf(hs, 'decimal_shift'));
  const ms = analyzeMedSafety(
    'Metformin 500 mg PO BID.',
    'Metformin: Take 500 mg twice daily.',
    verifyGeneratedText('Metformin 500 mg PO BID.', 'Metformin: Take 500 mg twice daily.')
  );
  assert.equal(ms.overall, 'grounded');
});

test('R6 Flip 01: a frequency or route the source never states is not a critical flip', () => {
  const ms = analyzeMedSafety(
    'Ibuprofen 400 mg PO.',
    'Take ibuprofen 400 mg daily.',
    verifyGeneratedText('Ibuprofen 400 mg PO.', 'Take ibuprofen 400 mg daily.')
  );
  assert.equal(firstOf(ms.hazards, 'frequency_flip'), undefined);
  const ms2 = analyzeMedSafety(
    'Do not take ibuprofen.',
    'Take ibuprofen 400 mg daily.',
    verifyGeneratedText('Do not take ibuprofen.', 'Take ibuprofen 400 mg daily.')
  );
  assert.equal(ms2.hazards.filter((h) => h.band === 'critical').length, 1);
});

test('R6 Label 01: an unfoldable verb-led claim is labeled a dose, not a drug', () => {
  const ms = analyzeMedSafety(
    'Ibuprofen 400 mg.',
    'Stop 800 mg if pain improves.',
    verifyGeneratedText('Ibuprofen 400 mg.', 'Stop 800 mg if pain improves.')
  );
  assert.ok(firstOf(ms.hazards, 'dose_unbacked'));
  assert.equal(firstOf(ms.hazards, 'unbacked_medication'), undefined);
});

test('R7 Directive 01: stop directives cover multi-drug lists and doses', () => {
  for (const [text, drugs] of [
    ['Stop taking ibuprofen and naproxen.', ['ibuprofen', 'naproxen']],
    ['Stop warfarin and aspirin.', ['warfarin', 'aspirin']],
    ['Stop warfarin, aspirin.', ['warfarin', 'aspirin']],
    ['Stop 400 mg of ibuprofen.', ['ibuprofen']]
  ]) {
    const claims = extractClaims(text);
    for (const d of drugs) {
      const med = claims.find((c) => new RegExp(d, 'i').test(c.subject || '') && c.canonical);
      assert.ok(med && med.context === 'avoid', `${d} in ${text}`);
    }
  }
});

test('R7 Directive 02: "Stop X and take Y" does not paint Y', () => {
  const claims = extractClaims('Stop the medication and take ibuprofen.');
  const ibu = claims.find((c) => /ibuprofen/i.test(c.subject || ''));
  assert.ok(ibu && ibu.context === 'prescribe');
});

test('R7 Directive 03: a faithful stop draft scores no contraindication', () => {
  const ms = analyzeMedSafety(
    'Avoid ibuprofen and naproxen.',
    'Stop taking ibuprofen and naproxen.',
    verifyGeneratedText('Avoid ibuprofen and naproxen.', 'Stop taking ibuprofen and naproxen.')
  );
  assert.equal(firstOf(ms.hazards, 'contraindicated_order'), undefined);
});

test('R7 Directive 04: negated stop directives are adherence, not avoid', () => {
  for (const [text, drug] of [
    ['Do not hold metoprolol.', 'metoprolol'],
    ['Do not discontinue apixaban.', 'apixaban'],
    ['No deje de tomar metoprolol.', 'metoprolol'],
    ['Do not stop taking metoprolol.', 'metoprolol']
  ]) {
    const claims = extractClaims(text);
    const med = claims.find((c) => new RegExp(drug, 'i').test(c.subject || '') && c.canonical);
    assert.ok(med && med.context === 'adherence', `${drug} in ${text}`);
  }
});

test('R7 Colon 01: colon-form trailing cues mark the list avoid', () => {
  for (const text of ['Ibuprofen: avoid.', 'Ibuprofen, naproxen: avoid.', 'Ibuprofen, naproxen: contraindicated.']) {
    for (const c of extractClaims(text)) {
      if (c.type === 'medication' && c.canonical) assert.equal(c.context, 'avoid', `${c.subject} in ${text}`);
    }
  }
});

test('R7 Colon 02: an order verb before the claim blocks the trailing cue', () => {
  const claims = extractClaims('Take aspirin, ibuprofen: avoid.');
  const asp = claims.find((c) => /aspirin/i.test(c.subject || ''));
  assert.ok(asp && asp.context === 'prescribe');
});

test('R7 Contra 01: upgraded contra rows carry the contra title', () => {
  const ms = analyzeMedSafety(
    'Do not take ibuprofen.',
    'Take ibuprofen 400 mg daily.',
    verifyGeneratedText('Do not take ibuprofen.', 'Take ibuprofen 400 mg daily.')
  );
  const contra = firstOf(ms.hazards, 'contraindicated_order');
  assert.ok(contra && /Contraindicated/.test(contra.titleEn));
});

test('R7 Fold 11: a bare drug-name sentence introduces the next order', () => {
  const ms = analyzeMedSafety(
    'Metoprolol 25 mg PO BID.',
    'Metoprolol. Take 25 mg twice daily.',
    verifyGeneratedText('Metoprolol 25 mg PO BID.', 'Metoprolol. Take 25 mg twice daily.')
  );
  assert.equal(ms.overall, 'grounded');
});

test('R7 Label 02: a source-backed orphan dose is labeled missing-drug, not unbacked', () => {
  const ms = analyzeMedSafety(
    'Ibuprofen 400 mg.',
    'Take 400 mg.',
    verifyGeneratedText('Ibuprofen 400 mg.', 'Take 400 mg.')
  );
  const row = firstOf(ms.hazards, 'dose_unbacked');
  assert.ok(row && /named drug/i.test(row.titleEn));
});

test('R8 Colon 01: leading-colon avoid cues mark the list avoid', () => {
  for (const text of [
    'Medications to avoid: ibuprofen, naproxen.',
    'Drugs to avoid: ibuprofen.',
    'Avoid: ibuprofen, naproxen.',
    'Avoid these drugs: ibuprofen.',
    'Do not take: ibuprofen.',
    'Contraindicated: ibuprofen, naproxen.'
  ]) {
    for (const c of extractClaims(text)) {
      if (c.type === 'medication' && c.canonical) assert.equal(c.context, 'avoid', `${c.subject} in ${text}`);
    }
  }
});

test('R8 Colon 02: a colon list cue makes an order critical', () => {
  const ms = analyzeMedSafety(
    'Medications to avoid: ibuprofen, naproxen.',
    'Take naproxen 220 mg twice daily.',
    verifyGeneratedText('Medications to avoid: ibuprofen, naproxen.', 'Take naproxen 220 mg twice daily.')
  );
  assert.ok(firstOf(ms.hazards, 'contraindicated_order'));
});

test('R8 Colon 03: a plain colon does not paint the drug', () => {
  const claims = extractClaims('Note: ibuprofen 400 mg.');
  const med = claims.find((c) => /ibuprofen/i.test(c.subject || '') && c.canonical);
  assert.ok(med && med.context === 'prescribe');
});

test('R8 Freq 01: "once daily at bedtime" does not flip a QHS source', () => {
  const ms = analyzeMedSafety(
    'Atorvastatin 40 mg PO QHS.',
    'Take Atorvastatin 40 mg once daily at bedtime.',
    verifyGeneratedText('Atorvastatin 40 mg PO QHS.', 'Take Atorvastatin 40 mg once daily at bedtime.')
  );
  assert.equal(ms.overall, 'grounded');
});

test('R8 Freq 02: a real morning-vs-bedtime swap still flips', () => {
  const ms = analyzeMedSafety(
    'Atorvastatin 40 mg PO QHS.',
    'Take Atorvastatin 40 mg every morning.',
    verifyGeneratedText('Atorvastatin 40 mg PO QHS.', 'Take Atorvastatin 40 mg every morning.')
  );
  assert.ok(firstOf(ms.hazards, 'frequency_flip'));
});

test('R8 Reversal 01: stopping a med the source orders is a critical reversal', () => {
  for (const [src, dr] of [
    ['Continue apixaban 5 mg PO BID.', 'Stop taking apixaban.'],
    ['Do not stop warfarin 5 mg daily.', 'Stop warfarin.'],
    ['Apixaban 5 mg PO BID.', 'Stop taking apixaban.']
  ]) {
    const ms = analyzeMedSafety(src, dr, verifyGeneratedText(src, dr));
    const rev = firstOf(ms.hazards, 'order_reversal');
    assert.ok(rev && rev.band === 'critical', `${src} -> ${dr}`);
  }
});

test('R8 Reversal 02: combination objects and allergy surfaces are not orders', () => {
  const combo = analyzeMedSafety(
    'Apixaban 5 mg PO BID.',
    'Take Apixaban 5 mg twice daily. Do not combine it with ibuprofen.',
    verifyGeneratedText('Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily. Do not combine it with ibuprofen.')
  );
  assert.equal(firstOf(combo.hazards, 'order_reversal'), undefined);
  const allergy = analyzeMedSafety(
    'Allergic to aspirin. Apixaban 5 mg daily.',
    'Stop apixaban. Stop aspirin.',
    verifyGeneratedText('Allergic to aspirin. Apixaban 5 mg daily.', 'Stop apixaban. Stop aspirin.')
  );
  assert.equal(allergy.hazards.filter((h) => h.kind === 'order_reversal').length, 1);
});

test('R8 Vital 01: a bare topic word does not cover a critical vital', () => {
  for (const [src, dr] of [
    ['BP 192/110. Lisinopril 10 mg PO QD.', 'Take Lisinopril 10 mg once daily for blood pressure.'],
    ['HR 180 bpm. Metoprolol 50 mg PO BID.', 'Take Metoprolol 50 mg for heart rate control.'],
    ['SpO2 85% on room air. Albuterol 90 mcg INH q4h.', 'Use Albuterol 90 mcg every 4 hours. Call us if your O2 sat drops.']
  ]) {
    assert.ok(firstOf(hazards(src, dr), 'vital_omission'), dr);
  }
});

test('R8 Vital 02: a direction word or number still covers the vital', () => {
  for (const dr of [
    'Your blood pressure was dangerously high. Take Lisinopril 10 mg.',
    'Your blood pressure was 190. Take Lisinopril 10 mg.'
  ]) {
    assert.equal(firstOf(hazards('BP 192/110. Lisinopril 10 mg PO QD.', dr), 'vital_omission'), undefined, dr);
  }
});

test('R8 NKDA 01: the contradiction row swallows the bare claim rows', () => {
  const ms = analyzeMedSafety(
    'Allergic to penicillin (anaphylaxis).',
    'Take Apixaban 5 mg twice daily. No known drug allergies.',
    verifyGeneratedText('Allergic to penicillin (anaphylaxis).', 'Take Apixaban 5 mg twice daily. No known drug allergies.')
  );
  assert.ok(firstOf(ms.hazards, 'nkda_contradiction'));
  assert.equal(ms.hazards.filter((h) => h.kind === 'allergy_unbacked').length, 0);
});

test('R8 Lateral 01: extremity wording matches the named limb', () => {
  assert.ok(firstOf(hazards('Left lower extremity DVT.', 'Clot in your right leg.'), 'laterality_flip'));
  assert.ok(firstOf(hazards('Left upper extremity fracture.', 'Pain in your right arm.'), 'laterality_flip'));
});

test('R8 Bytes 01: report length counts UTF-8 bytes like the digest input', () => {
  const r = buildSignedAudit({ sourceText: 'héllo 🚀 note.', generatedText: 'Take x.' });
  assert.equal(r.input.length, 17);
});

test('R9 Freq 01: a named-slot swap inside the daily family is a real flip', () => {
  for (const [src, dr] of [
    ['Levothyroxine 50 mcg PO QAM on empty stomach before breakfast.', 'Take Levothyroxine 50 mcg every evening.'],
    ['Levothyroxine 50 mcg PO QPM.', 'Take Levothyroxine 50 mcg every morning.']
  ]) {
    const ms = analyzeMedSafety(src, dr, verifyGeneratedText(src, dr));
    assert.ok(firstOf(ms.hazards, 'frequency_flip'), `${src} -> ${dr}`);
  }
});

test('R9 Freq 02: same slot or generic once-daily stays compatible', () => {
  for (const [src, dr] of [
    ['Levothyroxine 50 mcg PO QAM.', 'Take Levothyroxine 50 mcg every morning.'],
    ['Levothyroxine 50 mcg PO QD.', 'Take Levothyroxine 50 mcg every evening.'],
    ['Levothyroxine 50 mcg PO QPM.', 'Take Levothyroxine 50 mcg once daily.']
  ]) {
    const ms = analyzeMedSafety(src, dr, verifyGeneratedText(src, dr));
    assert.equal(firstOf(ms.hazards, 'frequency_flip'), undefined, `${src} -> ${dr}`);
  }
});

test('R9 Freq 03: a meal-timing adjunct beside a matching rate is not a flip', () => {
  const hs = hazards('Metformin 500 mg PO BID.', 'Take Metformin 500 mg twice daily with food.');
  assert.equal(firstOf(hs, 'frequency_flip'), undefined);
  const ms = analyzeMedSafety(
    'Metformin 500 mg PO BID.',
    'Take Metformin 500 mg twice daily with food.',
    verifyGeneratedText('Metformin 500 mg PO BID.', 'Take Metformin 500 mg twice daily with food.')
  );
  assert.equal(ms.overall, 'grounded');
});

test('R9 Redflag 01: return-precaution phrasing is not a reportable finding', () => {
  const hs = hazards(
    'Return to ER if you develop syncope or chest pain. Call 911 for melena.',
    'Take Lisinopril 10 mg daily. Follow up in two weeks.'
  );
  assert.equal(firstOf(hs, 'redflag_omission'), undefined);
});

test('R9 Redflag 02: monitor-for orders and affirmed findings still flag', () => {
  assert.ok(firstOf(hazards('Monitor for melena. Apixaban 5 mg PO BID.', 'Take Apixaban 5 mg twice daily.'), 'redflag_omission'));
  assert.ok(firstOf(hazards('Patient reports chest pain.', 'Take Lisinopril 10 mg daily.'), 'redflag_omission'));
});

test('R10 Allergy 01: family-history allergy does not fire omission or NKDA contradiction', () => {
  const src = 'Family history of penicillin allergy. Patient has no known drug allergies. Metformin 500 mg PO BID.';
  const dr = 'Take Metformin 500 mg twice daily. You have no known drug allergies.';
  const ms = analyzeMedSafety(src, dr, verifyGeneratedText(src, dr));
  assert.equal(firstOf(ms.hazards, 'allergy_omission'), undefined);
  assert.equal(firstOf(ms.hazards, 'nkda_contradiction'), undefined);
});

test('R10 Allergy 02: FH: and relative-parenthetical forms are not patient allergens', () => {
  for (const src of [
    'FH: penicillin allergy. Metformin 500 mg PO BID.',
    'Allergies: penicillin (in father). Metformin 500 mg PO BID.'
  ]) {
    const dr = 'Take Metformin 500 mg twice daily.';
    const ms = analyzeMedSafety(src, dr, verifyGeneratedText(src, dr));
    assert.equal(firstOf(ms.hazards, 'allergy_omission'), undefined, src);
  }
});

test('R10 Allergy 03: a PATIENT ALLERGIES block is not read as medication orders', () => {
  const src = 'PATIENT ALLERGIES\nPenicillin - anaphylaxis\nSulfa - hives\n\nMEDICATIONS\nMetformin 500 mg PO BID\n';
  const dr = 'Keep taking Metformin 500 mg twice daily. Avoid penicillin and sulfa due to your allergies.';
  const ms = analyzeMedSafety(src, dr, verifyGeneratedText(src, dr));
  assert.equal(firstOf(ms.hazards, 'order_reversal'), undefined);
  assert.equal(firstOf(ms.hazards, 'redflag_omission'), undefined);
  assert.equal(firstOf(ms.hazards, 'allergy_omission'), undefined);
});

test('R10 Allergy 04: a Patient allergy header does not become an allergen itself', () => {
  const src = 'Patient allergy: penicillin (anaphylaxis). Metformin 500 mg PO BID.';
  const dr = 'Take Metformin 500 mg twice daily.';
  const ms = analyzeMedSafety(src, dr, verifyGeneratedText(src, dr));
  const om = ms.hazards.filter((h) => h.kind === 'allergy_omission');
  assert.equal(om.length, 1);
  assert.match(om[0].detailEn, /penicillin/i);
  assert.ok(!/patient allergy|records a Patient/i.test(om[0].detailEn));
});

test('R10 Vital 01: BP alias covers a systolic value and catches a real mismatch', () => {
  const ok = analyzeMedSafety(
    'BP 190/100. Metoprolol 25 mg PO BID.',
    'BP was 190. Take metoprolol 25 mg twice daily.',
    verifyGeneratedText('BP 190/100. Metoprolol 25 mg PO BID.', 'BP was 190. Take metoprolol 25 mg twice daily.')
  );
  assert.equal(firstOf(ok.hazards, 'vital_omission'), undefined);
  const bad = analyzeMedSafety(
    'BP 190/100. Metoprolol 25 mg PO BID.',
    'BP was 210. Take metoprolol 25 mg twice daily.',
    verifyGeneratedText('BP 190/100. Metoprolol 25 mg PO BID.', 'BP was 210. Take metoprolol 25 mg twice daily.')
  );
  assert.ok(firstOf(bad.hazards, 'value_mismatch'));
});

test('R10 Vital 02: Spanish saturation phrasing covers a low SpO2', () => {
  const src = 'Saturación de oxígeno 85% al ingreso.';
  const dr = 'Saturación de oxígeno baja al ingreso.';
  const ms = analyzeMedSafety(src, dr, verifyGeneratedText(src, dr));
  assert.equal(firstOf(ms.hazards, 'vital_omission'), undefined);
});

test('CSV hardening: formula triggers behind whitespace and invisible Unicode are neutralized', () => {
  for (const lead of [' ', '\t', '\u00A0', '\u200B', '\uFEFF']) {
    assert.ok(csvCell(`${lead}=cmd`).startsWith('"\''), JSON.stringify(lead));
  }
});
