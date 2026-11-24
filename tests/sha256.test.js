import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sha256Hex,
  canonicalJson,
  signPayload,
  utf8Encode,
  utf8Decode,
  base64urlEncode,
  base64urlDecode,
  csvCell,
  csvRow
} from '../js/med-safety.js';

// --- FIPS 180-4 known-answer vectors ---------------------------------------

test('SHA256 FIPS 01: empty string matches the published digest', () => {
  assert.equal(
    sha256Hex(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  );
});

test('SHA256 FIPS 02: "abc" matches the published digest', () => {
  assert.equal(
    sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  );
});

test('SHA256 FIPS 03: 448-bit two-block message matches the published digest', () => {
  assert.equal(
    sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
  );
});

test('SHA256 FIPS 04: one million "a" characters matches the published digest', () => {
  assert.equal(
    sha256Hex('a'.repeat(1000000)),
    'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0'
  );
});

// --- Message-length boundaries ----------------------------------------------

test('SHA256 Len 01: 55-byte message (single block edge)', () => {
  const hex = sha256Hex('a'.repeat(55));
  assert.match(hex, /^[0-9a-f]{64}$/);
});

test('SHA256 Len 02: 56-byte message forces a second block', () => {
  const a = sha256Hex('a'.repeat(56));
  const b = sha256Hex('a'.repeat(55));
  assert.notEqual(a, b);
  assert.match(a, /^[0-9a-f]{64}$/);
});

test('SHA256 Len 03: 64-byte message (exact block)', () => {
  assert.match(sha256Hex('b'.repeat(64)), /^[0-9a-f]{64}$/);
});

test('SHA256 Len 04: 65-byte message (block spill)', () => {
  assert.match(sha256Hex('b'.repeat(65)), /^[0-9a-f]{64}$/);
});

test('SHA256 Len 05: 127 and 128 byte messages differ and stay well-formed', () => {
  const a = sha256Hex('z'.repeat(127));
  const b = sha256Hex('z'.repeat(128));
  assert.notEqual(a, b);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.match(b, /^[0-9a-f]{64}$/);
});

// --- Input types and encodings ----------------------------------------------

test('SHA256 Enc 01: Uint8Array input hashes raw bytes', () => {
  assert.equal(sha256Hex(new Uint8Array([0x61, 0x62, 0x63])), sha256Hex('abc'));
});

test('SHA256 Enc 02: UTF-8 text hashes the encoded bytes, not code units', () => {
  const text = 'h\u00e9llo w\u00f6rld';
  assert.equal(sha256Hex(text), sha256Hex(utf8Encode(text)));
  assert.notEqual(sha256Hex(text), sha256Hex('hello world'));
});

test('SHA256 Enc 03: emoji (surrogate pair) hashes deterministically', () => {
  const text = 'dose \u{1f48a} check';
  assert.equal(sha256Hex(text), sha256Hex(text));
  assert.match(sha256Hex(text), /^[0-9a-f]{64}$/);
});

test('SHA256 Enc 04: accented Spanish text round-trips and hashes stably', () => {
  const text = 'Atenci\u00f3n: s\u00edncope y presi\u00f3n';
  assert.equal(utf8Decode(utf8Encode(text)), text);
  assert.equal(sha256Hex(text), sha256Hex(utf8Encode(text)));
});

// --- utf8 helpers ------------------------------------------------------------

test('UTF8 01: encode/decode roundtrip covers ASCII, accents and emoji', () => {
  for (const s of ['', 'plain', 'espa\u00f1ol', '\u{1f512} lock', 'line\nbreak\ttab']) {
    assert.equal(utf8Decode(utf8Encode(s)), s, s);
  }
});

test('UTF8 02: encoder emits valid multibyte sequences', () => {
  const bytes = utf8Encode('\u00e9'); // e-acute -> 0xC3 0xA9
  assert.deepEqual([...bytes], [0xc3, 0xa9]);
});

test('UTF8 03: encoder emits surrogate-pair sequences for astral chars', () => {
  const bytes = utf8Encode('\u{1f48a}'); // pill emoji -> 4-byte sequence
  assert.equal(bytes.length, 4);
  assert.equal(bytes[0] & 0xf0, 0xf0);
});

// --- Canonical JSON -----------------------------------------------------------

test('Canonical 01: object keys sort lexicographically', () => {
  assert.equal(canonicalJson({ b: 1, a: 2, c: 3 }), '{"a":2,"b":1,"c":3}');
});

test('Canonical 02: nested objects and arrays canonicalize recursively', () => {
  const out = canonicalJson({ z: [{ y: 1, x: [3, 2, 1] }], a: 's' });
  assert.equal(out, '{"a":"s","z":[{"x":[3,2,1],"y":1}]}');
});

test('Canonical 03: undefined fields are dropped; null is kept', () => {
  assert.equal(canonicalJson({ a: undefined, b: null }), '{"b":null}');
});

test('Canonical 04: non-finite numbers serialize as null', () => {
  assert.equal(canonicalJson({ n: NaN, i: Infinity, f: 1.5 }), '{"f":1.5,"i":null,"n":null}');
});

test('Canonical 05: strings escape quotes, backslashes and control chars', () => {
  const out = canonicalJson('a"b\\c\nd');
  assert.equal(out, '"a\\"b\\\\c\\nd"');
});

test('Canonical 06: primitives and booleans serialize correctly', () => {
  assert.equal(canonicalJson(true), 'true');
  assert.equal(canonicalJson(false), 'false');
  assert.equal(canonicalJson(0), '0');
  assert.equal(canonicalJson(-1.25), '-1.25');
  assert.equal(canonicalJson(null), 'null');
  assert.equal(canonicalJson(undefined), 'null');
});

test('Canonical 07: equivalent objects with different key order produce identical output', () => {
  const a = { one: 1, two: { deep: [1, 2], first: 'x' }, three: true };
  const b = { three: true, two: { first: 'x', deep: [1, 2] }, one: 1 };
  assert.equal(canonicalJson(a), canonicalJson(b));
});

// --- Signing ------------------------------------------------------------------

test('Sign 01: signPayload is deterministic across calls', () => {
  const payload = { kind: 'audit', n: 3, list: ['a', 'b'] };
  assert.equal(signPayload(payload), signPayload(payload));
});

test('Sign 02: signPayload is key-order independent', () => {
  assert.equal(
    signPayload({ a: 1, b: { c: 2, d: 3 } }),
    signPayload({ b: { d: 3, c: 2 }, a: 1 })
  );
});

test('Sign 03: any field mutation changes the digest', () => {
  const base = { a: 1, b: 2 };
  assert.notEqual(signPayload(base), signPayload({ a: 1, b: 3 }));
  assert.notEqual(signPayload(base), signPayload({ a: 1, b: 2, c: 0 }));
});

test('Sign 04: digest is a lowercase 64-char hex string', () => {
  assert.match(signPayload({ x: 'y' }), /^[0-9a-f]{64}$/);
});

// --- base64url codec ------------------------------------------------------------

test('B64 01: encode emits only URL-safe alphabet with no padding', () => {
  const enc = base64urlEncode('clinnote #case=?&/');
  assert.match(enc, /^[A-Za-z0-9_-]+$/);
});

test('B64 02: encode/decode roundtrip on every remainder length', () => {
  for (const s of ['a', 'ab', 'abc', 'abcd', 'abcde']) {
    const enc = base64urlEncode(s);
    assert.equal(utf8Decode(base64urlDecode(enc)), s, s);
  }
});

test('B64 03: decode rejects characters outside the URL-safe set', () => {
  assert.equal(base64urlDecode('abc+def'), null);
  assert.equal(base64urlDecode('abc/def'), null);
  assert.equal(base64urlDecode('abc=def'), null);
  assert.deepEqual([...base64urlDecode('ab')], [0x69]); // valid 2-char chunk -> one byte
});

test('B64 04: decode of Uint8Array input works', () => {
  const enc = base64urlEncode(new Uint8Array([1, 2, 3, 250]));
  const back = base64urlDecode(enc);
  assert.ok(back instanceof Uint8Array);
  assert.deepEqual([...back], [1, 2, 3, 250]);
});

// --- CSV injection guard --------------------------------------------------------

test('CSV 01: plain text is quoted without mutation', () => {
  assert.equal(csvCell('metformin'), '"metformin"');
});

test('CSV 02: embedded quotes double up', () => {
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
});

test('CSV 03: commas stay inside the quoted cell', () => {
  assert.equal(csvCell('a,b'), '"a,b"');
});

test('CSV 04: formula leads = + - @ are neutralized with a leading apostrophe', () => {
  for (const lead of ['=', '+', '-', '@']) {
    const cell = csvCell(`${lead}cmd()`);
    assert.ok(cell.startsWith(`"'${lead}`), cell);
  }
});

test('CSV 05: leading whitespace and tab also neutralize', () => {
  assert.ok(csvCell(' =x').startsWith('"\' '));
  assert.ok(csvCell('\t=x').startsWith('"\'\t'));
});

test('CSV 06: null and undefined become empty quoted cells', () => {
  assert.equal(csvCell(null), '""');
  assert.equal(csvCell(undefined), '""');
});

test('CSV 07: numbers stringify inside quotes', () => {
  assert.equal(csvCell(1000), '"1000"');
  assert.equal(csvCell(-2.5), '"\'-2.5"');
});

test('CSV 08: csvRow joins cells with commas and ends with newline', () => {
  const row = csvRow(['a', 'b,c', '=d']);
  assert.ok(row.endsWith('\n'));
  assert.equal(row, '"a","b,c","\'=d"\n');
});

test('UTF8 04: lone surrogates encode as standard UTF-8 replacement characters', () => {
  for (const text of ['\ud800', '\udfff', 'dose \ud800 check']) {
    assert.deepEqual([...utf8Encode(text)], [...new TextEncoder().encode(text)]);
  }
});
