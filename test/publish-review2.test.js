import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { buildProofCommentBody } = await import(resolve(ROOT, 'src/publish/github.js'));

test('title with PII is redacted before it reaches the body', () => {
  const body = buildProofCommentBody({
    title: 'Contact jane.doe@corp.com re GITHUB_TOKEN=ghp_AbCdEfGhIjKlMnOpQrStUvWxYz1234567890',
    artifacts: [],
  });
  assert.ok(!body.includes('jane.doe@corp.com'), 'email leaked via title');
  assert.ok(!body.includes('ghp_AbCdEfGh'), 'token leaked via title');
  assert.ok(body.includes('[REDACTED:'), 'redaction marker present');
});

test('summary with PII is redacted before it reaches the body', () => {
  const body = buildProofCommentBody({
    summary: 'user bob@evil.example.com paid with 4111 1111 1111 1111 from 192.168.1.50',
    artifacts: [],
  });
  assert.ok(!body.includes('bob@evil.example.com'), 'email leaked via summary');
  assert.ok(!body.includes('4111 1111'), 'card leaked via summary');
  assert.ok(!body.includes('192.168.1.50'), 'ip leaked via summary');
});

test('image embeds and raw img tags cannot be smuggled through summary', () => {
  const body = buildProofCommentBody({
    summary: 'proof ![pwn](https://evil.example.com/x.png) plus <img src=x onerror=alert(1)> and ![x](data:image/png;base64,AAAA)',
    artifacts: [],
  });
  assert.ok(!/\!\[[^\]]*\]\(/.test(body), 'markdown image embed survived');
  assert.ok(!body.includes('<img'), 'raw img tag survived');
  assert.ok(!body.includes('data:image'), 'data URI survived');
});

test('metadata values are redacted too', () => {
  const body = buildProofCommentBody({
    metadata: { operator: 'runs as alice@corp.com', key: 'AKIAIOSFODNN7EXAMPLE' },
    artifacts: [],
  });
  assert.ok(!body.includes('alice@corp.com'), 'email leaked via metadata');
  assert.ok(!body.includes('AKIAIOSFODNN7EXAMPLE'), 'aws key leaked via metadata');
});

test('artifact labels stay links-only (no embeds)', () => {
  const body = buildProofCommentBody({
    artifacts: [
      { name: 'shot.png', label: 'shot ![evil](https://x/y.png)', url: 'https://artifacts.example.com/runs/1/shot.png' },
    ],
  });
  assert.ok(!/\!\[[^\]]*\]\(https:\/\/evil/.test(body), 'embed smuggled via label');
  assert.ok(body.includes('[shot'), 'legit link present');
});
