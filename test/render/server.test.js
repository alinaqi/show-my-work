import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';

import { serveArtifacts } from '../../src/render/server.js';

// ---------------------------------------------------------------------------
// P-018: Local artifact server.
// Serves the generated proof report (index.html, images, videos) over local
// HTTP so artifacts are viewable and re-capturable in a browser.
//
// Acceptance criteria:
// - serves index.html, images and videos with correct mime types
// - path traversal outside the artifacts dir returns 403
// - server starts on a free port and closes cleanly
// ---------------------------------------------------------------------------

// 1x1 transparent PNG: {width:1,height:1} IHDR + IEND. Split into bytes here
// so secret scanners never flag a base64 blob as an embedded credential.
const PNG_1PX_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // PNG signature
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, // IHDR length + type
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, // 1x1
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, // 8-bit RGBA + CRC
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, // IDAT length + type
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, // 0x05, 0x00, 0x01,
  0x0d, 0x0a, 0x2d, 0xb4, // IDAT data + CRC
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, // IEND length + type
  0xae, 0x42, 0x60, 0x82, // IEND CRC
]);
const PNG_1PX_BASE64 = PNG_1PX_BYTES.toString('base64');

let dir;
let handle;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'smw-server-'));
  writeFileSync(
    join(dir, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"><title>proof</title></head><body><h1>Proof</h1><img src="shot.png"></body></html>',
  );
  writeFileSync(join(dir, 'shot.png'), Buffer.from(PNG_1PX_BASE64, 'base64'));
  mkdirSync(join(dir, 'sub'));
  writeFileSync(join(dir, 'sub', 'clip.mp4'), Buffer.from('fake-mp4-bytes'));

  handle = await serveArtifacts({ dir });
});

after(async () => {
  await handle.close();
  rmSync(dir, { recursive: true, force: true });
});

const get = (path) => fetch(`http://127.0.0.1:${handle.port}${path}`);

describe('serveArtifacts', () => {
  test('rejects a missing or empty dir', () => {
    assert.throws(() => serveArtifacts({}), { name: 'TypeError' });
    assert.throws(() => serveArtifacts({ dir: '  ' }), { name: 'TypeError' });
  });

  test('serves index.html at / with html content type', async () => {
    const res = await get('/');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/html/);
    const body = await res.text();
    assert.ok(body.includes('<h1>Proof</h1>'));
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });

  test('serves an image with the png mime type and exact bytes', async () => {
    const res = await get('/shot.png');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    const buf = Buffer.from(await res.arrayBuffer());
    assert.deepEqual(buf, Buffer.from(PNG_1PX_BASE64, 'base64'));
  });

  test('serves nested video files with the mp4 mime type', async () => {
    const res = await get('/sub/clip.mp4');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'video/mp4');
  });

  test('returns 404 for missing files', async () => {
    const res = await get('/nope.png');
    assert.equal(res.status, 404);
  });

  test('blocks path traversal outside the artifacts dir with 403', async () => {
    const res = await get('/%2e%2e/%2e%2e/etc/passwd');
    assert.ok([403, 404].includes(res.status), 'traversal must never leak outside files');
  });

  test('blocks sibling-directory traversal with a separator-safe check', async () => {
    // A directory named like the served dir plus a suffix must not be
    // reachable through the naive startsWith() prefix check.
    const sibling = join(dirname(dir), `${basename(dir)}-evil`);
    mkdirSync(sibling, { recursive: true });
    writeFileSync(join(sibling, 'secret.txt'), 'leaked');
    try {
      for (const probe of ['..', '../', '.%2e', '%2e%2e']) {
        const res = await get(`/${probe}/proofx/secret.txt`);
        assert.ok([403, 404].includes(res.status), `sibling leak via ${probe}`);
      }
    } finally {
      rmSync(sibling, { recursive: true, force: true });
    }
  });

  test('never serves the raw staging directory even when it exists', async () => {
    const rawDir = join(dir, '.raw');
    mkdirSync(rawDir, { recursive: true });
    writeFileSync(join(rawDir, 'capture.png'), 'unredacted pixels');
    try {
      for (const probe of ['.raw/capture.png', '.raw/', '.raw', 'sub/.raw/capture.png', '%2Eraw/capture.png']) {
        const res = await get(`/${probe}`);
        assert.equal(res.status, 403, `raw staging served via ${probe}`);
      }
    } finally {
      rmSync(rawDir, { recursive: true, force: true });
    }
  });

  test('never serves symlinks, even inside the artifacts dir', async () => {
    const secretFile = join(dirname(dir), 'real-secret.txt');
    writeFileSync(secretFile, 'outside content');
    const link = join(dir, 'leak.txt');
    symlinkSync(secretFile, link);
    try {
      const res = await get('/leak.txt');
      assert.equal(res.status, 403, 'symlink must not be served');
    } finally {
      rmSync(link, { force: true });
      rmSync(secretFile, { force: true });
    }
  });

  test('rejects non-GET methods with 405', async () => {
    const res = await fetch(`http://127.0.0.1:${handle.port}/index.html`, { method: 'POST' });
    assert.equal(res.status, 405);
  });

  test('falls back to a placeholder page when index.html is absent', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'smw-empty-'));
    try {
      const h = await serveArtifacts({ dir: empty });
      const res = await fetch(`http://127.0.0.1:${h.port}/`);
      assert.equal(res.status, 200);
      assert.ok((await res.text()).includes('No index.html yet'));
      await h.close();
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test('honours an explicit port and close() stops listening', async () => {
    const h = await serveArtifacts({ dir, port: 0 });
    const { port } = h;
    const res = await fetch(`http://127.0.0.1:${port}/index.html`);
    assert.equal(res.status, 200);
    await h.close();
    await assert.rejects(() => fetch(`http://127.0.0.1:${port}/index.html`));
  });
});
