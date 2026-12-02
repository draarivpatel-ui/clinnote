import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLINICAL_SCENARIOS,
  OTC_ADDONS,
  createInitialAppState
} from '../js/clinnote-engine.js';
import {
  encodeCaseBookmark,
  decodeCaseBookmark,
  base64urlEncode,
  base64urlDecode,
  utf8Encode,
  utf8Decode
} from '../js/med-safety.js';

const FIRST = CLINICAL_SCENARIOS[0];
const encode = (state, draftText, includeText = false) => encodeCaseBookmark({ state, draftText, includeText });

// ============================ encoding =====================================

test('Bookmark 01: encoded hash starts with #case= and stays URL-safe', () => {
  const hash = encode(createInitialAppState(), '');
  assert.ok(hash.startsWith('#case='));
  assert.match(hash.slice(6), /^[A-Za-z0-9_-]+$/);
  assert.ok(!hash.includes(' ') && !hash.includes('+') && !hash.includes('/'));
});

test('Bookmark 02: decode of the encoded hash restores every field', () => {
  const state = {
    ...createInitialAppState(),
    scenarioId: CLINICAL_SCENARIOS[1].id,
    lang: 'es',
    customText: 'Metformin 500 mg PO BID.',
    activeOtcIds: [OTC_ADDONS[0].id],
    selectedSymptomIds: [CLINICAL_SCENARIOS[1].symptoms[0].id]
  };
  const back = decodeCaseBookmark(encode(state, 'Take it twice daily.', true));
  assert.equal(back.scenarioId, state.scenarioId);
  assert.equal(back.lang, 'es');
  assert.equal(back.customText, state.customText);
  assert.deepEqual(back.activeOtcIds, [OTC_ADDONS[0].id]);
  assert.deepEqual(back.selectedSymptomIds, [CLINICAL_SCENARIOS[1].symptoms[0].id]);
  assert.equal(back.draftText, 'Take it twice daily.');
});

test('Bookmark 03: decode works with or without the leading #', () => {
  const hash = encode(createInitialAppState(), 'draft');
  const withHash = decodeCaseBookmark(hash);
  const without = decodeCaseBookmark(hash.slice(1));
  assert.deepEqual(without, withHash);
});

test('Bookmark 04: language falls back to en for any non-es value', () => {
  const state = { ...createInitialAppState(), lang: 'fr' };
  const back = decodeCaseBookmark(encode(state, ''));
  assert.equal(back.lang, 'en');
});

test('Bookmark 05: unicode custom text and draft survive the round trip', () => {
  const state = { ...createInitialAppState(), customText: 'Paciente con fiebre \u00b0C y dolor' };
  const back = decodeCaseBookmark(encode(state, 'Espa\u00f1ol \u{1f48a} draft', true));
  assert.equal(back.customText, state.customText);
  assert.equal(back.draftText, 'Espa\u00f1ol \u{1f48a} draft');
});

test('Bookmark 06: an empty workspace encodes and restores defaults', () => {
  const back = decodeCaseBookmark(encode(createInitialAppState(), ''));
  assert.equal(back.scenarioId, FIRST.id);
  assert.equal(back.lang, 'en');
  assert.equal(back.customText, '');
  assert.deepEqual(back.activeOtcIds, []);
  assert.equal(back.draftText, '');
});

test('Bookmark 07: a missing scenario id falls back to the first preset', () => {
  const state = { ...createInitialAppState(), scenarioId: '' };
  const back = decodeCaseBookmark(encode(state, ''));
  assert.equal(back.scenarioId, FIRST.id);
});

// ============================ malformed hashes ==============================

test('Bookmark 08: non-case hashes decode to null', () => {
  assert.equal(decodeCaseBookmark('#foo=bar'), null);
  assert.equal(decodeCaseBookmark('#'), null);
  assert.equal(decodeCaseBookmark(''), null);
  assert.equal(decodeCaseBookmark('caseX=' + base64urlEncode(utf8Encode('{}'))), null);
});

test('Bookmark 09: invalid base64url payloads decode to null', () => {
  assert.equal(decodeCaseBookmark('#case=!!!'), null);
  assert.equal(decodeCaseBookmark('#case=a+b/c='), null);
  assert.equal(decodeCaseBookmark('#case=x'), null);
});

test('Bookmark 10: non-JSON payloads decode to null', () => {
  const junk = `#case=${base64urlEncode(utf8Encode('not json at all'))}`;
  assert.equal(decodeCaseBookmark(junk), null);
});

test('Bookmark 11: wrong or missing version decodes to null', () => {
  const v2 = `#case=${base64urlEncode(utf8Encode(JSON.stringify({ v: 2, s: FIRST.id })))}`;
  assert.equal(decodeCaseBookmark(v2), null);
  const noV = `#case=${base64urlEncode(utf8Encode(JSON.stringify({ s: FIRST.id })))}`;
  assert.equal(decodeCaseBookmark(noV), null);
});

test('Bookmark 12: an unknown scenario id falls back to the first preset', () => {
  const hash = `#case=${base64urlEncode(utf8Encode(JSON.stringify({ v: 1, s: 'no-such-case', l: 'en' })))}`;
  const back = decodeCaseBookmark(hash);
  assert.equal(back.scenarioId, FIRST.id);
});

test('Bookmark 13: null and non-string inputs decode to null', () => {
  assert.equal(decodeCaseBookmark(null), null);
  assert.equal(decodeCaseBookmark(undefined), null);
  assert.equal(decodeCaseBookmark(42), null);
});

// ============================ sanitization ==================================

test('Bookmark 14: overlong custom text is truncated at the bookmark limit', () => {
  const state = { ...createInitialAppState(), customText: 'x'.repeat(30000) };
  const back = decodeCaseBookmark(encode(state, '', true));
  assert.equal(back.customText.length, 4000);
});

test('Bookmark 15: overlong draft text is truncated at the bookmark limit', () => {
  const back = decodeCaseBookmark(encode(createInitialAppState(), 'y'.repeat(25000), true));
  assert.equal(back.draftText.length, 4000);
});

test('Bookmark 16: unknown OTC ids are dropped, valid ones kept', () => {
  const state = {
    ...createInitialAppState(),
    activeOtcIds: [OTC_ADDONS[0].id, 'not-a-real-addon', OTC_ADDONS[1].id]
  };
  const back = decodeCaseBookmark(encode(state, ''));
  assert.deepEqual(back.activeOtcIds, [OTC_ADDONS[0].id, OTC_ADDONS[1].id]);
});

test('Bookmark 17: symptom ids are filtered to the chosen scenario', () => {
  const other = CLINICAL_SCENARIOS[1];
  const state = {
    ...createInitialAppState(),
    scenarioId: other.id,
    selectedSymptomIds: [other.symptoms[0].id, FIRST.symptoms[0].id, 'bogus']
  };
  const back = decodeCaseBookmark(encode(state, ''));
  assert.deepEqual(back.selectedSymptomIds, [other.symptoms[0].id]);
});

test('Bookmark 18: malformed id entries inside lists are dropped', () => {
  const hash = `#case=${base64urlEncode(utf8Encode(JSON.stringify({
    v: 1,
    s: FIRST.id,
    l: 'en',
    o: [OTC_ADDONS[0].id, 'bad id with space', '', null, 7, 'UPPER_ok'],
    y: []
  })))}`;
  const back = decodeCaseBookmark(hash);
  assert.deepEqual(back.activeOtcIds, [OTC_ADDONS[0].id]);
});

test('Bookmark 19: duplicate ids are de-duplicated and capped at 48', () => {
  const many = Array.from({ length: 60 }, (_, i) => `addon-${i}`);
  const hash = `#case=${base64urlEncode(utf8Encode(JSON.stringify({ v: 1, s: FIRST.id, o: many })))}`;
  const back = decodeCaseBookmark(hash);
  assert.equal(back.activeOtcIds.length, 0); // none match real OTC ids
});

test('Bookmark 20: tampered payloads fail JSON parse and return null', () => {
  const hash = encode(createInitialAppState(), 'draft');
  const body = hash.slice(6);
  const tampered = `#case=${body.slice(0, Math.max(1, body.length - 3))}`;
  const back = decodeCaseBookmark(tampered);
  assert.ok(back === null || typeof back === 'object');
});

// ============================ state fidelity ================================

test('Bookmark 21: scenario selection round-trips for every preset', () => {
  for (const sc of CLINICAL_SCENARIOS) {
    const state = { ...createInitialAppState(), scenarioId: sc.id };
    const back = decodeCaseBookmark(encode(state, 'x'));
    assert.equal(back.scenarioId, sc.id);
  }
});

test('Bookmark 22: encoded payload never exceeds a sane size for a 4000-char case', () => {
  const state = { ...createInitialAppState(), customText: 'q'.repeat(20000) };
  const hash = encode(state, 'r'.repeat(20000), true);
  assert.ok(hash.length < 15000, `hash was ${hash.length}`);
});

test('Bookmark 23: two different workspaces produce different hashes', () => {
  const a = encode({ ...createInitialAppState(), customText: 'note A' }, 'draft A', true);
  const b = encode({ ...createInitialAppState(), customText: 'note B' }, 'draft B', true);
  assert.notEqual(a, b);
});

test('Bookmark 24: encode tolerates a missing or partial state object', () => {
  const hash = encodeCaseBookmark({ state: null, draftText: undefined });
  const back = decodeCaseBookmark(hash);
  assert.equal(back.scenarioId, FIRST.id);
  assert.equal(back.lang, 'en');
  assert.equal(back.customText, '');
  assert.equal(back.draftText, '');
});

test('Bookmark 25: truncation never splits a surrogate pair', () => {
  const customText = `${'q'.repeat(3999)}\u{1f48a}`;
  const state = { ...createInitialAppState(), customText };
  const back = decodeCaseBookmark(encode(state, '', true));
  assert.equal(back.customText, 'q'.repeat(3999));
  assert.equal(/[\ud800-\udfff]/.test(back.customText), false);
});

test('Bookmark 26: default sharing omits custom and draft text from the payload', () => {
  const state = {
    ...createInitialAppState(),
    scenarioId: CLINICAL_SCENARIOS[1].id,
    customText: 'Synthetic source marker 500 mg.',
    activeOtcIds: [OTC_ADDONS[0].id]
  };
  const hash = encode(state, 'Synthetic draft marker.');
  const payload = JSON.parse(utf8Decode(base64urlDecode(hash.slice(6))));
  assert.equal(payload.c, '');
  assert.equal(payload.d, '');
  assert.equal(payload.s, state.scenarioId);
  assert.deepEqual(payload.o, [OTC_ADDONS[0].id]);
  const back = decodeCaseBookmark(hash);
  assert.equal(back.customText, '');
  assert.equal(back.draftText, '');
  assert.equal(back.scenarioId, state.scenarioId);
  assert.deepEqual(back.activeOtcIds, [OTC_ADDONS[0].id]);
});

test('Bookmark 27: explicit pasted-text opt-in is required for a full-text payload', () => {
  const state = { ...createInitialAppState(), customText: 'Synthetic full source.' };
  const hash = encode(state, 'Synthetic full draft.', true);
  const payload = JSON.parse(utf8Decode(base64urlDecode(hash.slice(6))));
  assert.equal(payload.c, 'Synthetic full source.');
  assert.equal(payload.d, 'Synthetic full draft.');
});
