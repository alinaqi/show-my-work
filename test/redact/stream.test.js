import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { once } from 'node:events';

import {
  DEFAULT_MAX_TAIL,
  DEFAULT_PATTERNS,
  redactStream,
  redactText,
} from '../../src/redact/stream.js';

const EMAIL_MASK = '[REDACTED:EMAIL]';

function utf8(text) {
  return Buffer.from(text, 'utf8');
}

/** Push chunks through a redactStream and collect the concatenated output. */
async function runRedact(chunks, options) {
  const stream = redactStream(options);
  const collected = [];
  const finished = new Promise((resolve, reject) => {
    stream.on('data', (chunk) => collected.push(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(Buffer.concat(collected)));
  });
  for (const chunk of chunks) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : utf8(chunk);
    if (!stream.write(buffer)) await once(stream, 'drain');
  }
  stream.end();
  return finished;
}

/** Every way to split a buffer into two non-empty chunks. */
function splitAtEveryOffset(buffer) {
  const splits = [];
  for (let offset = 1; offset < buffer.length; offset += 1) {
    splits.push([buffer.subarray(0, offset), buffer.subarray(offset)]);
  }
  return splits;
}

function sourceFrom(buffers) {
  let index = 0;
  return new Readable({
    read() {
      while (index < buffers.length) {
        if (!this.push(buffers[index])) return;
        index += 1;
      }
      this.push(null);
    },
  });
}

function sinkCollector() {
  const chunks = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk);
      callback();
    },
  });
  return { stream, buffer: () => Buffer.concat(chunks) };
}

describe('redactStream interface', () => {
  test('exports the expected module surface', () => {
    assert.equal(typeof redactStream, 'function');
    assert.equal(typeof redactText, 'function');
    assert.ok(Array.isArray(DEFAULT_PATTERNS));
    assert.equal(typeof DEFAULT_MAX_TAIL, 'number');
    assert.ok(DEFAULT_MAX_TAIL > 0);
  });

  test('returns a Transform that can be piped through', () => {
    const stream = redactStream();
    assert.ok(stream instanceof Transform);
    assert.equal(typeof stream.pipe, 'function');
    assert.equal(stream.writable, true);
    assert.equal(stream.readable, true);
  });

  test('default patterns are named regexes with replacements', () => {
    assert.ok(DEFAULT_PATTERNS.length > 0);
    for (const entry of DEFAULT_PATTERNS) {
      assert.ok(entry.pattern instanceof RegExp, 'pattern must be a RegExp');
      assert.equal(typeof entry.name, 'string');
      assert.ok(
        typeof entry.replacement === 'string' || typeof entry.replacement === 'function',
      );
    }
  });

  test('emits redacted chunks incrementally while the stream is open', async () => {
    const stream = redactStream({ maxTail: 4 });
    const received = [];
    stream.on('data', (chunk) => received.push(chunk));

    const payload = utf8('x'.repeat(64) + '\n');
    stream.write(payload);
    await new Promise((resolve) => setImmediate(resolve));

    assert.ok(received.length > 0, 'expected output before end() is called');
    assert.ok(received.every((chunk) => Buffer.isBuffer(chunk)));
    assert.ok(
      Buffer.concat(received).length < payload.length,
      'the tail should still be held back',
    );

    stream.end();
    await once(stream, 'end');
    assert.ok(Buffer.concat(received).equals(payload));
  });

  test('passes a clean stream through a real pipe byte-for-byte', async () => {
    const payload = utf8('clean log line one\nclean log line two — with unicode …\n');
    const source = sourceFrom([
      payload.subarray(0, 9),
      payload.subarray(9, 21),
      payload.subarray(21),
    ]);
    const sink = sinkCollector();
    await pipeline(source, redactStream(), sink.stream);
    assert.ok(sink.buffer().equals(payload));
  });

  test('masks an email piped from a source stream', async () => {
    const payload = utf8('stdout: alice@example.com exited\n');
    const source = sourceFrom([payload.subarray(0, 12), payload.subarray(12)]);
    const sink = sinkCollector();
    await pipeline(source, redactStream(), sink.stream);
    assert.equal(sink.buffer().toString('utf8'), `stdout: ${EMAIL_MASK} exited\n`);
  });

  test('empty input produces empty output', async () => {
    const out = await runRedact([]);
    assert.equal(out.length, 0);
  });
});

describe('email masking in stdout streams', () => {
  test('masks an email in a single stdout chunk', async () => {
    const out = await runRedact(['user alice@example.com logged in\n']);
    assert.equal(out.toString('utf8'), `user ${EMAIL_MASK} logged in\n`);
  });

  test('masks an email that ends exactly at the end of the stream', async () => {
    const out = await runRedact(['contact bob@corp.io']);
    assert.equal(out.toString('utf8'), `contact ${EMAIL_MASK}`);
  });

  test('masks an email split across chunk boundaries at every offset', async () => {
    const buffer = utf8('ping alice@example.com now');
    const expected = `ping ${EMAIL_MASK} now`;
    for (const chunks of splitAtEveryOffset(buffer)) {
      const out = await runRedact(chunks);
      assert.equal(
        out.toString('utf8'),
        expected,
        `wrong output when split after byte ${chunks[0].length}`,
      );
    }
  });

  test('masks a long email that crosses the hold-back boundary', async () => {
    const email = `${'a'.repeat(DEFAULT_MAX_TAIL + 30)}@example.com`;
    const input = `prefix ${email} suffix\n`;
    const split = utf8(input);
    const chunks = [split.subarray(0, DEFAULT_MAX_TAIL + 16), split.subarray(DEFAULT_MAX_TAIL + 16)];
    const out = await runRedact(chunks);
    assert.equal(out.toString('utf8'), `prefix ${EMAIL_MASK} suffix\n`);
  });

  test('holds a completed long email until a following delimiter arrives', async () => {
    const email = `${'a'.repeat(DEFAULT_MAX_TAIL + 30)}@example.com`;
    const out = await runRedact([`prefix ${email}`, ' more text\n']);
    assert.equal(out.toString('utf8'), `prefix ${EMAIL_MASK} more text\n`);
  });

  test('masks every email in a stream containing several', async () => {
    const out = await runRedact(['carol@a.io and dave@b.co and erin@c.dev\n']);
    assert.equal(
      out.toString('utf8'),
      `${EMAIL_MASK} and ${EMAIL_MASK} and ${EMAIL_MASK}\n`,
    );
  });

  test('the default mask is a visible marker, not silent deletion', async () => {
    const out = await runRedact(['secret identity: alice@example.com']);
    const text = out.toString('utf8');
    assert.match(text, /REDACTED/);
    assert.ok(!text.includes('alice@example.com'));
  });
});

describe('clean stream passthrough', () => {
  test('clean ascii text passes through unchanged', async () => {
    const text = 'capturing terminal output\nstep 2 of 3 done\nexit code 0\n';
    const out = await runRedact([text]);
    assert.equal(out.toString('utf8'), text);
  });

  test('clean multibyte text is byte-for-byte identical at every split offset', async () => {
    const buffer = utf8('héllo wörld — 日本語 😀 traceroute ok\n');
    for (const chunks of splitAtEveryOffset(buffer)) {
      const out = await runRedact(chunks);
      assert.ok(out.equals(buffer), `byte drift when split after byte ${chunks[0].length}`);
    }
  });

  test('a long clean stream with tiny chunks round-trips exactly', async () => {
    const payload = utf8('the quick brown fox jumps over the lazy dog\n'.repeat(2000));
    const chunks = [];
    for (let i = 0; i < payload.length; i += 7) {
      chunks.push(payload.subarray(i, i + 7));
    }
    const out = await runRedact(chunks);
    assert.ok(out.equals(payload));
  });

  test('whitespace-only stream is unchanged', async () => {
    const text = '\n\n \t\r\n';
    const out = await runRedact([text]);
    assert.equal(out.toString('utf8'), text);
  });
});

describe('leaves non-PII lookalikes alone', () => {
  const cases = [
    'tokenizer=bert-base-uncased',
    'author=Jane Doe',
    'the bearer of good news arrived',
    'see https://example.com/docs for details',
    'version 1.2.3 build 456',
  ];
  for (const text of cases) {
    test(`keeps ${JSON.stringify(text)} unchanged`, async () => {
      const out = await runRedact([text]);
      assert.equal(out.toString('utf8'), text);
    });
  }
});

describe('other default PII patterns', () => {
  test('masks a password value but keeps the key name', async () => {
    const out = await runRedact(['login password=hunter2 ok\n']);
    assert.equal(out.toString('utf8'), 'login password=[REDACTED] ok\n');
  });

  test('masks secrets inside json log lines', async () => {
    const input = '{"user":"alice@example.com","password":"hunter2"}';
    const text = (await runRedact([input])).toString('utf8');
    assert.ok(!text.includes('alice@example.com'));
    assert.ok(!text.includes('hunter2'));
    assert.ok(text.includes('"user"'));
    assert.ok(text.includes('"password"'));
    assert.ok(text.includes('[REDACTED'));
  });

  test('masks bearer tokens', async () => {
    const jwt = ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
      '.eyJzdWIiOiIxMjM0NTY3ODkwIn0',
      '.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'].join('');
    const text = (await runRedact([`Bearer ${jwt} accepted\n`])).toString('utf8');
    assert.ok(!text.includes(jwt));
    assert.ok(!text.includes('eyJhbGci'));
    assert.ok(text.includes('[REDACTED:TOKEN]'));
  });

  test('masks authorization headers including the credentials', async () => {
    const text = (await runRedact(['Authorization: Basic dXNlcjpwYXNzd29yZA==\n'])).toString('utf8');
    assert.ok(!text.includes('dXNlcjpwYXNzd29yZA'));
    assert.ok(text.startsWith('Authorization'));
    assert.ok(text.includes('REDACTED'));
  });

  test('masks aws access key ids without touching the region', async () => {
    const text = (await runRedact(['using key AKIAIOSFODNN7EXAMPLE in region us-east-1\n'])).toString('utf8');
    assert.ok(!text.includes('AKIAIOSFODNN7EXAMPLE'));
    assert.ok(text.includes('us-east-1'));
    assert.ok(text.includes('REDACTED'));
  });

  test('masks github tokens', async () => {
    const token = `ghp_${'a'.repeat(36)}`;
    const text = (await runRedact([`found ${token} in logs\n`])).toString('utf8');
    assert.ok(!text.includes(token));
    assert.ok(text.includes('REDACTED'));
  });
});

describe('chunking independence', () => {
  const composite = 'user alice@example.com logged in, password=hunter2, bearer eyJhbGciOiJIUzI1NiJ9.sig done\n';
  const expected = `user ${EMAIL_MASK} logged in, password=[REDACTED], bearer [REDACTED:TOKEN] done\n`;

  test('a single chunk produces the expected redaction', async () => {
    const out = await runRedact([composite]);
    assert.equal(out.toString('utf8'), expected);
  });

  test('every possible two-chunk split produces identical output', async () => {
    const buffer = utf8(composite);
    for (const chunks of splitAtEveryOffset(buffer)) {
      const out = await runRedact(chunks);
      assert.equal(
        out.toString('utf8'),
        expected,
        `mismatch when split after byte ${chunks[0].length}`,
      );
    }
  });

  test('many tiny chunks produce identical output', async () => {
    const buffer = utf8(composite);
    const chunks = [];
    for (let i = 0; i < buffer.length; i += 3) {
      chunks.push(buffer.subarray(i, i + 3));
    }
    const out = await runRedact(chunks);
    assert.equal(out.toString('utf8'), expected);
  });

  test('a match longer than maxTail is still redacted, never split', async () => {
    const out = await runRedact([`a${'K'.repeat(20)}b`], {
      patterns: [{ name: 'longRun', pattern: /K{10,}/, replacement: '[LONG]' }],
      maxTail: 4,
    });
    assert.equal(out.toString('utf8'), 'a[LONG]b');
  });
});

describe('custom patterns and options', () => {
  test('accepts custom patterns via the options object', async () => {
    const out = await runRedact(['acct-99123 billed'], {
      patterns: [{ name: 'account', pattern: /acct-\d+/, replacement: '[ACCT]' }],
    });
    assert.equal(out.toString('utf8'), '[ACCT] billed');
  });

  test('accepts a bare array of pattern objects', async () => {
    const out = await runRedact(['ref ABC-123 here'], [{ pattern: /ABC-\d+/, replacement: 'X' }]);
    assert.equal(out.toString('utf8'), 'ref X here');
  });

  test('accepts a bare RegExp entry and uses the default replacement', async () => {
    const out = await runRedact(['ref ABC-123 here'], [/ABC-\d+/]);
    assert.equal(out.toString('utf8'), 'ref [REDACTED] here');
  });

  test('supports replacement functions that receive the matched text', async () => {
    const out = await runRedact(['ids: ABC-12 ABC-1234'], {
      patterns: [{ pattern: /ABC-\d+/g, replacement: (match) => `<${match.length}>` }],
    });
    assert.equal(out.toString('utf8'), 'ids: <6> <8>');
  });

  test('non-global patterns are supported', async () => {
    const out = await runRedact(['twice ABC-1 and ABC-2'], {
      patterns: [{ pattern: /ABC-\d+/, replacement: 'Y' }],
    });
    assert.equal(out.toString('utf8'), 'twice Y and Y');
  });

  test('an empty pattern list disables redaction entirely', async () => {
    const text = 'alice@example.com password=hunter2';
    const out = await runRedact([text], { patterns: [] });
    assert.equal(out.toString('utf8'), text);
  });

  test('rejects invalid pattern entries', () => {
    assert.throws(() => redactStream({ patterns: [{ pattern: 'not-a-regex' }] }), TypeError);
    assert.throws(() => redactStream({ patterns: 'nope' }), TypeError);
  });
});

describe('redactText', () => {
  test('redacts a complete string', () => {
    assert.equal(redactText('mail me at alice@example.com'), `mail me at ${EMAIL_MASK}`);
  });

  test('returns the empty string for empty input', () => {
    assert.equal(redactText(''), '');
  });

  test('returns clean text unchanged', () => {
    assert.equal(redactText('nothing to see here'), 'nothing to see here');
  });

  test('accepts custom patterns', () => {
    assert.equal(
      redactText('job-77 ready', [{ pattern: /job-\d+/, replacement: '[JOB]' }]),
      '[JOB] ready',
    );
  });
});
