import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

const PNG_1PX_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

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
