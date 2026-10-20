import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { captureScreenshot, captureVideo, findChrome, CaptureError } from '../src/capture/browser.js';
import { capture } from '../src/capture/screenshot.js';
import { recordVideo } from '../src/capture/video.js';

// ---------------------------------------------------------------------------
// P-005: capture engine (screenshot + video) over playwright-core + a real
// Chrome/Chromium.
// Acceptance criteria:
//   * a real screenshot of a fixture page is produced and is a valid PNG
//   * a real recording produces a non-empty WebM file
//   * invalid URLs / paths / durations fail fast with typed CaptureError
// ---------------------------------------------------------------------------

const isBrowserAvailable = await findChrome()
  .then(() => true)
  .catch(() => false);

let dir;
let htmlPath;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'smw-capture-'));
  htmlPath = join(dir, 'fixture.html');
  writeFileSync(
    htmlPath,
    `<!doctype html>
<html><head><meta charset="utf-8"><title>fixture</title>
<style>body{font-family:sans-serif;padding:24px} .box{width:120px;height:80px;background:#3366cc;color:#fff}</style>
</head>
<body>
  <h1>Capture fixture</h1>
  <div class="box" id="box">target</div>
</body></html>`,
  );
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('input validation (no browser needed)', () => {
  it('rejects a missing url', async () => {
    await expect(captureScreenshot({ url: '', path: join(dir, 'x.png') })).rejects.toMatchObject({
      name: 'CaptureError',
      code: 'INVALID_URL',
    });
  });

  it('rejects non-http schemes', async () => {
    await expect(
      captureScreenshot({ url: 'javascript:alert(1)', path: join(dir, 'x.png') }),
    ).rejects.toMatchObject({ code: 'INVALID_URL' });
    await expect(captureScreenshot({ url: 'about:blank', path: join(dir, 'x.png') })).rejects.toMatchObject({
      code: 'INVALID_URL',
    });
  });

  it('rejects a missing local file', async () => {
    await expect(
      captureScreenshot({ url: join(dir, 'nope.html'), path: join(dir, 'x.png') }),
    ).rejects.toMatchObject({ code: 'INVALID_URL' });
  });

  it('rejects a wrong output extension', async () => {
    await expect(captureScreenshot({ url: htmlPath, path: join(dir, 'x.jpg') })).rejects.toMatchObject({
      code: 'INVALID_PATH',
    });
    await expect(captureVideo({ url: htmlPath, path: join(dir, 'x.mp4') })).rejects.toMatchObject({
      code: 'INVALID_PATH',
    });
  });

  it('rejects out-of-range durations before launching a browser', async () => {
    await expect(
      captureVideo({ url: htmlPath, path: join(dir, 'x.webm'), durationMs: 10 }),
    ).rejects.toMatchObject({ code: 'INVALID_DURATION' });
    await expect(
      captureVideo({ url: htmlPath, path: join(dir, 'x.webm'), durationMs: 100000 }),
    ).rejects.toMatchObject({ code: 'INVALID_DURATION' });
  });
});

describe.skipIf(!isBrowserAvailable)('real browser capture', () => {
  it('captures a screenshot of a local fixture as a valid PNG', async () => {
    const out = join(dir, 'shot.png');
    const { path, bytes } = await captureScreenshot({ url: htmlPath, path: out });
    expect(path).toBe(out);
    expect(bytes).toBeGreaterThan(100);
    const buf = readFileSync(out);
    // PNG magic number.
    expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
  });

  it('captures only the selected element', async () => {
    const out = join(dir, 'box.png');
    await captureScreenshot({ url: htmlPath, path: out, selector: '#box', fullPage: false });
    const buf = readFileSync(out);
    // PNG magic again; element shots are small but valid.
    expect(buf.subarray(0, 4).toString('hex')).toBe('89504e47');
  });

  it('fails with SELECTOR_NOT_FOUND for a missing element', async () => {
    await expect(
      captureScreenshot({ url: htmlPath, path: join(dir, 'none.png'), selector: '#missing' }),
    ).rejects.toMatchObject({ code: 'SELECTOR_NOT_FOUND' });
    expect(existsSync(join(dir, 'none.png'))).toBe(false);
  });

  it('records a real WebM video of the page', async () => {
    const out = join(dir, 'clip.webm');
    const { path, bytes, durationMs } = await captureVideo({ url: htmlPath, path: out, durationMs: 1200 });
    expect(path).toBe(out);
    expect(bytes).toBeGreaterThan(100);
    expect(durationMs).toBe(1200);
    const buf = readFileSync(out);
    // EBML magic (0x1A45DFA3) at the start of every WebM file.
    expect(buf.subarray(0, 4).toString('hex')).toBe('1a45dfa3');
  }, 60_000);

  it('exposes the aliases from screenshot.js / video.js', async () => {
    const out = join(dir, 'alias.png');
    await capture({ url: htmlPath, path: out });
    expect(existsSync(out)).toBe(true);
  });
});
