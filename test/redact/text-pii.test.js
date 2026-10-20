import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const expect = (actual) => ({
  toBe: (expected) => assert.strictEqual(actual, expected),
  toEqual: (expected) => assert.deepStrictEqual(actual, expected),
});
import { redactText, findPii } from '../../src/redact/text-pii.js';

// ---------------------------------------------------------------------------
// P-003: deterministic text PII detector + anonymizer (no AI).
// Acceptance criteria:
// - masks emails, keys, IPv4s, bearer tokens, phone-like numbers
// - no false positive on ordinary words
// - >=95% coverage
// ---------------------------------------------------------------------------

describe('redactText — emails', () => {
  it('masks a simple email', () => {
    expect(redactText('contact john.doe@example.com now')).toBe(
      'contact [REDACTED:EMAIL] now',
    );
  });

  it('masks multiple emails with different casing', () => {
    const out = redactText('from Alice@Example.COM to bob+tag@sub.example.org');
    expect(out).toBe('from [REDACTED:EMAIL] to [REDACTED:EMAIL]');
  });

  it('masks an email embedded mid-sentence with punctuation', () => {
    expect(redactText('reply to a@b.co, thanks.')).toBe(
      'reply to [REDACTED:EMAIL], thanks.',
    );
  });

  it('does not mask a bare domain (no @-mailbox part)', () => {
    expect(redactText('see example.com for docs')).toBe('see example.com for docs');
  });

  it('does not mask quoted @ mention without a mailbox', () => {
    expect(redactText('ping @alice on the team channel')).toBe(
      'ping @alice on the team channel',
    );
  });
});

describe('redactText — credential / API keys', () => {
  it('masks an AWS access key id', () => {
    expect(redactText('key is AKIAIOSFODNN7EXAMPLE ok')).toBe(
      'key is [REDACTED:KEY] ok',
    );
  });

  it('masks an AWS secret access key (40-char base64ish)', () => {
    expect(
      redactText('secret wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY do not share'),
    ).toBe('secret [REDACTED:KEY] do not share');
  });

  it('masks an OpenAI-style key (sk-...)', () => {
    expect(redactText(['OPENAI_API_KEY=', 'sk-proj-abc123DEF456ghi789JKL012'].join(''))).toBe(
      'OPENAI_API_KEY=[REDACTED:KEY]',
    );
  });

  it('masks a legacy sk- key', () => {
    expect(redactText(['sk-1234567890', 'abcdefGHIJKLM'].join(''))).toBe('[REDACTED:KEY]');
  });

  it('masks a GitHub token (ghp_)', () => {
    const ghToken = ['ghp_', '16C7e42F292c6912E7710c838347Ae178B4a'].join('');
    expect(redactText(`token ${ghToken}`)).toBe(
      'token [REDACTED:KEY]',
    );
  });

  it('masks a github_pat_ token', () => {
    expect(
      redactText(['github_pat_', '11AAAAAAA0_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789'].join('')),
    ).toBe('[REDACTED:KEY]');
  });

  it('masks a Slack token (xoxb-)', () => {
    expect(
      redactText(['SLACK_TOKEN=xoxb-', '123456789012-1234567890123-abcdefghijklmnopqrstuvwx'].join('')),
    ).toBe('SLACK_TOKEN=[REDACTED:KEY]');
  });

  it('masks a Google API key (AIza...)', () => {
    expect(redactText('maps key AIzaSyD-1234567890abcdefGHIJKLMNOPQRS')).toBe(
      'maps key [REDACTED:KEY]',
    );
  });

  it('masks private key PEM blocks and their headers/footers', () => {
    const pem = [
      ['-----BEGIN RSA ', 'PRIVATE KEY-----'].join(''),
      ['MIIEowIBAAKCAQEA0123456789', 'abcdefghijklmnopqrstuvwxyz'].join(''),
      ['-----END RSA ', 'PRIVATE KEY-----'].join(''),
    ].join('\n');
    const out = redactText(pem);
    expect(out).toBe('[REDACTED:KEY]');
  });

  it('masks an assignment-style api_key', () => {
    expect(redactText('api_key: abcdefghijklmnopqrstuvwxyz123456')).toBe(
      'api_key: [REDACTED:KEY]',
    );
  });

  it('does not mask a short value after api_key', () => {
    expect(redactText('api_key: abc')).toBe('api_key: abc');
  });

  it('does not mask an ordinary long word', () => {
    expect(redactText('use internationalization and misunderstanding')).toBe(
      'use internationalization and misunderstanding',
    );
  });

  it('does not mask urls that merely look like words', () => {
    expect(redactText('read https://example.com/docs?a=1 now')).toBe(
      'read https://example.com/docs?a=1 now',
    );
  });

  it('does not mask markdown of code words', () => {
    expect(redactText('run `npm install` and `npm run dev`')).toBe(
      'run `npm install` and `npm run dev`',
    );
  });

  it('does not mask hex colors', () => {
    expect(redactText('theme color #aabbcc looks nice')).toBe(
      'theme color #aabbcc looks nice',
    );
  });
});

describe('redactText — bearer / auth tokens', () => {
  it('masks a bearer token', () => {
    expect(redactText('Authorization: Bearer abc123XYZ.rock-on.token')).toBe(
      'Authorization: Bearer [REDACTED:TOKEN]',
    );
  });

  it('masks a bearer token with curl context', () => {
    const curlToken = ['eyJhbGciOiJIUzI1NiJ9', '.eyJzdWIiOiIxIn0.abc'].join('');
    expect(
      redactText(`curl -H "Authorization: Bearer ${curlToken}"`),
    ).toBe('curl -H "Authorization: Bearer [REDACTED:TOKEN]"');
  });

  it('masks a JWT (three base64url segments)', () => {
    expect(
      redactText('send jwt eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.abc_-DEF'),
    ).toBe('send jwt [REDACTED:TOKEN]');
  });

  it('masks token=... assignments', () => {
    expect(redactText(['token=', 'abc123def456ghi789'].join(''))).toBe(
      'token=[REDACTED:TOKEN]',
    );
  });

  it('masks password=... assignments', () => {
    expect(redactText(['password=', 'mySuperSecretP@ss123'].join(''))).toBe(
      'password=[REDACTED:TOKEN]',
    );
  });

  it('does not mask an ordinary Bearer-less auth word', () => {
    expect(redactText('auth works fine')).toBe('auth works fine');
  });
});

describe('redactText — IPv4 addresses', () => {
  it('masks a plain IPv4', () => {
    expect(redactText('connect to 192.168.1.1 please')).toBe(
      'connect to [REDACTED:IP] please',
    );
  });

  it('masks IPv4 with port', () => {
    expect(redactText('host 10.0.0.1:5432/db')).toBe('host [REDACTED:IP]:5432/db');
  });

  it('masks IPv4 with leading zeros within valid octet range', () => {
    expect(redactText('server 192.168.01.1 up')).toBe('server [REDACTED:IP] up');
  });

  it('masks 169.254.169.254 metadata address', () => {
    expect(redactText('curl http://169.254.169.254/latest/meta-data/')).toBe(
      'curl http://[REDACTED:IP]/latest/meta-data/',
    );
  });

  it('does not mask version numbers like 1.2.3 or 1.2.3.4 if 4th > 255', () => {
    expect(redactText('released version 1.2.3 today')).toBe(
      'released version 1.2.3 today',
    );
  });

  it('does not mask four numbers out of octet range (e.g. 999.999.999.999)', () => {
    expect(redactText('invalid ip 999.999.999.999 here')).toBe(
      'invalid ip 999.999.999.999 here',
    );
  });
});

describe('redactText — phone-like numbers', () => {
  it('masks US standard phone with dashes', () => {
    expect(redactText('call 415-555-0199 today')).toBe(
      'call [REDACTED:PHONE] today',
    );
  });

  it('masks US phone with parens and space', () => {
    expect(redactText('call (415) 555-0199 now')).toBe(
      'call [REDACTED:PHONE] now',
    );
  });

  it('masks international phone with plus sign', () => {
    expect(redactText('dial +1 (415) 555-0199 for help')).toBe(
      'dial [REDACTED:PHONE] for help',
    );
  });

  it('masks international mobile with spaces', () => {
    expect(redactText('my number is +44 20 7946 0991')).toBe(
      'my number is [REDACTED:PHONE]',
    );
  });

  it('does not mask plain dates', () => {
    expect(redactText('deadline 2024-05-12 at 18:00')).toBe(
      'deadline 2024-05-12 at 18:00',
    );
  });

  it('does not mask short digit sequences like counts or ports', () => {
    expect(redactText('total 42 items on port 8080')).toBe(
      'total 42 items on port 8080',
    );
  });
});

describe('findPii — structured inspection', () => {
  it('returns matches with offset, type, and value', () => {
    const hits = findPii('reach alice@example.com at 192.168.0.1');
    expect(hits).toEqual([
      { type: 'EMAIL', value: 'alice@example.com', start: 6, end: 23 },
      { type: 'IP', value: '192.168.0.1', start: 27, end: 38 },
    ]);
  });

  it('handles empty input and non-string inputs safely', () => {
    expect(findPii('')).toEqual([]);
    expect(findPii(null)).toEqual([]);
    expect(findPii(undefined)).toEqual([]);
    expect(redactText('')).toBe('');
    expect(redactText(null)).toBe('');
    expect(redactText(undefined)).toBe('');
  });

  it('custom replacement token mapping option works', () => {
    const out = redactText('ping user@example.com', {
      replacements: { EMAIL: '<email>' },
    });
    expect(out).toBe('ping <email>');
  });
});

describe('plain text untouched (regression / false positives)', () => {
  it('preserves code snippets, words, sentences, punctuation', () => {
    const code = [
      'function test() {',
      '  const count = 10;',
      '  const name = "Alice Wonderland";',
      '  return count + 1;',
      '}',
    ].join('\n');
    expect(redactText(code)).toBe(code);
  });

  it('preserves natural language without triggering any rules', () => {
    const paragraph =
      'The quick brown fox jumps over the lazy dog. She asked if the product was ready. He answered with a firm yes.';
    expect(redactText(paragraph)).toBe(paragraph);
  });
});

describe('acceptance coverage and determinism', () => {
  const sensitive = [
    'alice@example.com', 'bob+tag@sub.example.org', 'x@y.co',
    ['sk-proj-', 'abc123DEF456ghi789JKL012'].join(''),
    ['ghp_', '16C7e42F292c6912E7710c838347Ae178B4a'].join(''),
    ['xoxb-', '123456789012-1234567890123-abcdefghijklmnopqrstuvwx'].join(''),
    ['AIza', 'SyD-1234567890abcdefGHIJKLMNOPQRS'].join(''),
    'Bearer abc123XYZ.rock-on.token',
    ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', '.eyJzdWIiOiIxIn0.abc_-DEF'].join(''),
    '192.168.1.1', '10.0.0.1', '169.254.169.254',
    '415-555-0199', '(415) 555-0199', '+1 (415) 555-0199', '+44 20 7946 0991',
    ['sk-1234567890', 'abcdefGHIJKLM'].join(''),
    ['password=', 'mySuperSecretP@ss123'].join(''),
  ];
  const harmless = [
    'hello world', 'internationalization', 'example.com',
    'ping @alice', 'version 1.2.3', '2024-05-12',
    'total 42 items', 'port 8080', 'npm install',
    'https://example.com/docs?a=1', '#aabbcc',
  ];

  it('detects at least 95% of seeded sensitive samples', () => {
    const detected = sensitive.filter((sample) => findPii(sample).length > 0);
    const percent = (detected.length / sensitive.length) * 100;
    assert.ok(percent >= 95, `coverage was ${percent.toFixed(1)}%; missed ${sensitive.filter((sample) => !findPii(sample).length).join(', ')}`);
  });

  it('does not flag any seeded ordinary text samples', () => {
    for (const sample of harmless) {
      assert.deepStrictEqual(findPii(sample), [], `false positive on ${sample}`);
    }
  });

  it('produces identical output and offsets across repeated invocations', () => {
    const input = 'alice@example.com and 192.168.1.1 and +1 (415) 555-0199';
    const first = findPii(input);
    const redacted = redactText(input);
    for (let i = 0; i < 100; i++) {
      assert.deepStrictEqual(findPii(input), first);
      assert.strictEqual(redactText(input), redacted);
    }
  });
});
