import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { findPii, redactText } = await import(resolve(ROOT, 'src/redact/text-pii.js'));
const { findPiiInWords } = await import(resolve(ROOT, 'src/redact/ocr.js'));

test('env-block secrets from review 2 are all caught', () => {
  // Fixture values are split so secret scanners never see a complete key
  // literal in the source. Runtime values are what the redactor receives.
  const stripeKey = ['sk_live_', '51H8xYzSECRETKEYVALUE1234567890'].join('');
  const openaiKey = ['sk-proj-', 'abcdef1234567890abcdef1234567890'].join('');
  const ghToken = ['ghp_', 'AbCdEfGhIjKlMnOpQrStUvWxYz1234567890'].join('');
  const jwt = ['eyJhbGciOiJIUzI1NiJ9', '.eyJzdWIiOiIxIn0', '.SflKxwRJSMeKKF'].join('');
  const cases = [
    ['DB_PASSWORD=hunter2-secret-value-1234', 'KEY'],
    [`STRIPE_SECRET_KEY=${stripeKey}`, 'KEY'],
    [`OPENAI_API_KEY=${openaiKey}`, 'KEY'],
    [`GITHUB_TOKEN=${ghToken}`, 'KEY'],
    [`Authorization: Bearer ${jwt}`, 'TOKEN'],
  ];
  for (const [text, type] of cases) {
    const hits = findPii(text);
    assert.ok(hits.length > 0, `no hit for: ${text}`);
    assert.equal(hits[0].type, type, `wrong type for: ${text} (got ${hits[0].type})`);
  }
});

test('IBAN is detected as its own type, not PHONE', () => {
  const hits = findPii('IBAN DE89 3704 0044 0532 0130 00');
  assert.ok(hits.length > 0, 'IBAN missed');
  assert.equal(hits[0].type, 'IBAN', `typed ${hits[0].type}`);
});

test('card numbers are detected as CARD via Luhn, not PHONE', () => {
  const hits = findPii('Card 4111 1111 1111 1111');
  assert.ok(hits.length > 0, 'card missed');
  assert.equal(hits[0].type, 'CARD', `typed ${hits[0].type}`);
  // Luhn-invalid lookalike stays untouched
  assert.equal(findPii('Card 4111 1111 1111 1112').length, 0, 'non-Luhn flagged');
});

test('UK and DE phone formats are detected', () => {
  assert.ok(findPii('+44 20 7946 0958').length > 0, 'UK phone missed');
  assert.ok(findPii('+49 30 12345678').length > 0, 'DE phone missed');
});

test('person names in labeled contexts are detected as NAME', () => {
  const hits = findPii('Name: Jane Doe');
  assert.ok(hits.length > 0, 'name missed');
  assert.equal(hits[0].type, 'NAME');
});

test('split OCR tokens are caught via space-free joins', () => {
  // OCR often splits long tokens with spaces: ghp_AbCd... becomes
  // "ghp_ AbCd ..." or "sk- proj- ..." across word boxes.
  const words = [
    { text: 'GITHUB_TOKEN=ghp_', bbox: { x0: 0, y0: 0, x1: 140, y1: 20 } },
    { text: 'AbCdEfGhIjKlMnOpQrStUvWxYz1234567890', bbox: { x0: 145, y0: 0, x1: 460, y1: 20 } },
  ];
  const hits = findPiiInWords(words);
  assert.ok(hits.length > 0, 'split ghp_ token missed');
  assert.equal(hits[0].type, 'KEY');

  const words2 = [
    { text: 'sk-', bbox: { x0: 0, y0: 0, x1: 30, y1: 20 } },
    { text: 'proj-abcdef1234567890abcdef1234567890', bbox: { x0: 35, y0: 0, x1: 350, y1: 20 } },
  ];
  const hits2 = findPiiInWords(words2);
  assert.ok(hits2.length > 0, 'split sk- token missed');

  const words3 = [
    { text: 'Bearer', bbox: { x0: 0, y0: 0, x1: 50, y1: 20 } },
    { text: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.SflKxwRJSMeKKF', bbox: { x0: 55, y0: 0, x1: 420, y1: 20 } },
  ];
  const hits3 = findPiiInWords(words3);
  assert.ok(hits3.length > 0, 'split JWT missed');
});

test('split OCR card number is caught', () => {
  const words = [
    { text: '4111', bbox: { x0: 0, y0: 0, x1: 40, y1: 20 } },
    { text: '1111', bbox: { x0: 45, y0: 0, x1: 85, y1: 20 } },
    { text: '1111', bbox: { x0: 90, y0: 0, x1: 130, y1: 20 } },
    { text: '1111', bbox: { x0: 135, y0: 0, x1: 175, y1: 20 } },
  ];
  const hits = findPiiInWords(words);
  assert.ok(hits.length > 0, 'split card missed');
  assert.equal(hits[0].type, 'CARD');
});

test('ordinary words still untouched (no false positives)', () => {
  for (const clean of [
    'the quick brown fox',
    'version 1.2.3 build 4567',
    'see https://example.com/docs for details',
    // 'author = Jane Doe' IS a labeled name context and is correctly caught;
    // unlabeled prose names must stay untouched:
    'yesterday Jane Doe wrote about foxes',
  ]) {
    assert.equal(findPii(clean).length, 0, `false positive on: ${clean}`);
  }
});
