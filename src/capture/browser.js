// Browser capture engine for show-my-work (P-005).
//
// Thin, dependency-light wrapper around playwright-core that drives a real
// Chrome/Chromium to produce:
//   * PNG screenshots of a page (full page or a CSS selector region)
//   * WebM screen recordings (context recordVideo + explicit duration)
//
// Design rules:
//   * Only http(s) URLs and existing local files (served as file: URLs) are
//     accepted — no about:, chrome: or javascript: targets.
//   * The browser profile lives under $SMW_SCRATCH_DIR / $PALGU_SCRATCH_DIR
//     (or the OS tmpdir) and is always cleaned up after the capture.
//   * Nothing is uploaded anywhere: artifacts are written to local disk only.
//
// Acceptance criteria (test/capture.test.js):
//   * a real browser screenshot of a fixture page is a valid PNG
//   * a real recording produces a non-empty WebM file
//   * both fail fast with typed CaptureError on bad input

import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, mkdir, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Resolve playwright-core relative to THIS package, not the caller's CWD.
 *
 * A bare specifier resolves against the importing module's own location —
 * but when the bin is npm-linked and run from an unrelated directory, the
 * module graph is entered through src/index.js and Node still walks up from
 * the real file location, which can miss a worktree-local node_modules.
 * createRequire anchored here always lands in the package that declares the
 * dependency.
 */
const requireFromHere = createRequire(import.meta.url);
const loadPlaywright = () => requireFromHere('playwright-core');

export class CaptureError extends Error {
  constructor(message, { code = 'CAPTURE_ERROR', cause } = {}) {
    super(message, { cause });
    this.name = 'CaptureError';
    this.code = code;
  }
}

/** Browsers we know how to find on this machine, in preference order. */
const CHROME_CANDIDATES = [
  process.env.SHOW_MY_WORK_CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

/**
 * Locate a Chrome/Chromium executable. playwright-core ships no browser
 * download, so we look for a bundled registry install first, then a system
 * install.
 *
 * @returns {Promise<string>} path to a browser executable
 */
export async function findChrome() {
  const pw = loadPlaywright();
  try {
    const exe = pw.chromium.executablePath();
    if (exe && existsSync(exe)) return exe;
  } catch {
    // no bundled browser — fall through to system candidates
  }
  for (const candidate of CHROME_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  throw new CaptureError(
    'No Chrome/Chromium found. Install Google Chrome or set SHOW_MY_WORK_CHROME_PATH.',
    { code: 'NO_BROWSER' },
  );
}

/** Accept only http(s) URLs and existing local files (served as file: URLs). */
async function normalizeTarget(url) {
  if (typeof url !== 'string' || !url.trim()) {
    throw new CaptureError('A non-empty "url" (http(s) URL or local file path) is required.', {
      code: 'INVALID_URL',
    });
  }
  const raw = url.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(raw)?.[1]?.toLowerCase();
  if (scheme === 'http' || scheme === 'https') return raw;
  if (scheme) {
    throw new CaptureError(`Unsupported URL scheme "${scheme}:" — only http(s) or a local file path.`, {
      code: 'INVALID_URL',
    });
  }
  // Treat as a local file path.
  const abs = resolve(raw);
  try {
    await stat(abs);
  } catch {
    throw new CaptureError(`URL "${raw}" is not an http(s) URL and no local file exists at "${abs}".`, {
      code: 'INVALID_URL',
    });
  }
  return pathToFileURL(abs).href;
}

const DEFAULT_VIEWPORT = { width: 1280, height: 720 };
const NAV_TIMEOUT_MS = 30_000;

/**
 * Make playwright's bundled-tools registry usable inside the sandbox:
 * playwright needs its ffmpeg binary to render WebM video, and it refuses to
 * run unless the exact revision directory exists. When a system ffmpeg is
 * available (or one is already cached), we expose it to playwright through
 * PLAYWRIGHT_BROWSERS_PATH inside the project scratch dir — never a global
 * install, never the user's real browser profile.
 */
let ffmpegPrepared = false;
async function prepareFfmpeg() {
  if (ffmpegPrepared) return;
  ffmpegPrepared = true;
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return;

  const pw = loadPlaywright();
  let expected; // (kept simple: revision discovery happens in prepareFfmpeg)
  try {
    const probe = pw.chromium.executablePath(); // no-op probe for registry availability
    expected = probe;
  } catch {}
  // Registry revision comes from browsers.json; read it from the package.
  const { readFile } = await import('node:fs/promises');
  const { dirname, join: joinPath } = await import('node:path');
  const pkgRoot = dirname(requireFromHere.resolve('playwright-core/package.json'));
  let revision;
  try {
    const browsers = JSON.parse(await readFile(joinPath(pkgRoot, 'browsers.json'), 'utf8'));
    revision = browsers.browsers.find((b) => b.name === 'ffmpeg')?.revision;
  } catch {
    revision = undefined;
  }
  if (!revision) return; // cannot help; playwright will surface its own error

  const scratch = process.env.SMW_SCRATCH_DIR || process.env.PALGU_SCRATCH_DIR;
  if (!scratch) return;
  const registryDir = joinPath(scratch, 'pw-browsers');
  const ffmpegDir = joinPath(registryDir, `ffmpeg-${revision}`);
  const target = process.platform === 'darwin' ? 'ffmpeg-mac' : process.platform === 'win32' ? 'ffmpeg-win64.exe' : 'ffmpeg-linux';

  const already = joinPath(ffmpegDir, target);
  if (existsSync(already)) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = registryDir;
    return;
  }

  // Find a usable ffmpeg: system binary first.
  const systemCandidates = [process.env.SHOW_MY_WORK_FFMPEG_PATH, '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].filter(Boolean);
  for (const candidate of systemCandidates) {
    if (!existsSync(candidate)) continue;
    try {
      await mkdir(ffmpegDir, { recursive: true });
      await copyFile(candidate, already);
      await (await import('node:fs/promises')).chmod(already, 0o755);
      process.env.PLAYWRIGHT_BROWSERS_PATH = registryDir;
      return;
    } catch {
      // try next candidate
    }
  }
}

/**
 * Launch a persistent headless context whose profile lives under
 * $SMW_SCRATCH_DIR / $PALGU_SCRATCH_DIR (falling back to the OS tmpdir). The
 * profile dir is a throwaway: it is removed afterwards unless the caller
 * supplied it.
 */
async function launchContext({ viewport, timeoutMs, userDataDir, video } = {}) {
  const pw = loadPlaywright();
  if (video) await prepareFfmpeg();
  const executablePath = await findChrome();
  const base = process.env.SMW_SCRATCH_DIR || process.env.PALGU_SCRATCH_DIR || tmpdir();
  const dir = userDataDir ?? (await mkdtemp(join(base, 'chrome-smw-')));
  // Sandbox-safe flags: mock keychain avoids macOS keychain prompts.
  // --no-sandbox is opt-in ONLY: it weakens Chrome's isolation, so it is
  // added just for containerized CI, never by default.
  const chromeArgs = ['--use-mock-keychain', '--disable-dev-shm-usage'];
  if (process.env.SMW_CHROME_NO_SANDBOX === '1') chromeArgs.push('--no-sandbox');
  const context = await pw.chromium.launchPersistentContext(dir, {
    headless: true,
    executablePath,
    args: chromeArgs,
    viewport: { ...DEFAULT_VIEWPORT, ...(viewport || {}) },
    timeout: timeoutMs ?? NAV_TIMEOUT_MS,
    recordVideo: video ? { dir, size: { ...DEFAULT_VIEWPORT, ...(viewport || {}) } } : undefined,
  });
  return { context, profileDir: dir, ownsProfileDir: !userDataDir };
}

async function withContext(options, fn) {
  const { context, profileDir, ownsProfileDir } = await launchContext(options);
  try {
    const page = context.pages()[0] || (await context.newPage());
    return await fn(page, context);
  } finally {
    await context.close().catch(() => {});
    if (ownsProfileDir) await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function goto(page, url, timeoutMs) {
  try {
    await page.goto(url, { timeout: timeoutMs ?? NAV_TIMEOUT_MS, waitUntil: 'load' });
  } catch (err) {
    throw new CaptureError(`Failed to load ${url}: ${err.message}`, { code: 'NAVIGATION_FAILED', cause: err });
  }
}

async function ensureParent(path) {
  await mkdir(resolve(path, '..'), { recursive: true });
}

async function assertWritableOutput(path, ext) {
  if (typeof path !== 'string' || !path.trim()) {
    throw new CaptureError('A non-empty "path" output file is required.', { code: 'INVALID_PATH' });
  }
  if (!new RegExp(`\\${ext}$`, 'i').test(path)) {
    throw new CaptureError(`Output must end in ${ext} (got "${path}").`, { code: 'INVALID_PATH' });
  }
  await ensureParent(path);
}

/**
 * Capture a PNG screenshot of a page.
 *
 * @param {object} options
 * @param {string} options.url          http(s) URL or local HTML file path.
 * @param {string} options.path         Output PNG path.
 * @param {string} [options.selector]   Optional CSS selector to capture.
 * @param {{width:number,height:number}} [options.viewport]
 * @param {boolean} [options.fullPage]
 * @param {number}  [options.timeoutMs]
 * @param {string}  [options.userDataDir]
 * @returns {Promise<{path:string, bytes:number}>}
 */
export async function captureScreenshot({
  url,
  path,
  selector,
  viewport,
  fullPage = true,
  timeoutMs,
  userDataDir,
} = {}) {
  await assertWritableOutput(path, '.png');
  const target = await normalizeTarget(url);

  return withContext({ viewport, timeoutMs, userDataDir }, async (page) => {
    await goto(page, target, timeoutMs);
    if (selector !== undefined) {
      if (typeof selector !== 'string' || !selector.trim()) {
        throw new CaptureError('"selector" must be a non-empty CSS selector string.', { code: 'INVALID_SELECTOR' });
      }
      try {
        const el = await page.$(selector);
        if (!el) throw new Error('element not found');
        await el.screenshot({ path, timeout: timeoutMs ?? NAV_TIMEOUT_MS });
      } catch (err) {
        throw new CaptureError(`Selector "${selector}" not found or not capturable: ${err.message}`, {
          code: 'SELECTOR_NOT_FOUND',
          cause: err,
        });
      }
    } else {
      await page.screenshot({ path, fullPage, timeout: timeoutMs ?? NAV_TIMEOUT_MS });
    }
    const { size } = await stat(path);
    if (size === 0) throw new CaptureError('Screenshot file is empty.', { code: 'EMPTY_OUTPUT' });
    return { path, bytes: size };
  });
}

/**
 * Record a WebM video of a page for a fixed duration.
 *
 * @param {object} options
 * @param {string} options.url           http(s) URL or local HTML file path.
 * @param {string} options.path          Output .webm path.
 * @param {number} [options.durationMs]  Recording length (default 3000, 200..60000).
 * @param {{width:number,height:number}} [options.viewport]
 * @param {number}  [options.timeoutMs]
 * @param {string}  [options.userDataDir]
 * @returns {Promise<{path:string, bytes:number, durationMs:number}>}
 */
export async function captureVideo({ url, path, durationMs = 3000, viewport, timeoutMs, userDataDir } = {}) {
  if (!Number.isInteger(durationMs) || durationMs < 200 || durationMs > 60_000) {
    throw new CaptureError('durationMs must be an integer between 200 and 60000.', { code: 'INVALID_DURATION' });
  }
  await assertWritableOutput(path, '.webm');
  const target = await normalizeTarget(url);

  const { context, profileDir, ownsProfileDir } = await launchContext({
    viewport,
    timeoutMs,
    userDataDir,
    video: true,
  });
  try {
    const page = context.pages()[0] || (await context.newPage());
    await goto(page, target, timeoutMs);
    await page.waitForTimeout(durationMs);
    const video = page.video();
    if (!video) throw new CaptureError('Recording was not started by the browser.', { code: 'NO_VIDEO' });
    const tempFile = await video.path();
    await context.close().catch(() => {});
    await copyFile(tempFile, path);
    await rm(tempFile, { force: true }).catch(() => {});
    const { size } = await stat(path);
    if (size === 0) throw new CaptureError('Video file is empty.', { code: 'EMPTY_OUTPUT' });
    return { path, bytes: size, durationMs };
  } finally {
    await context.close().catch(() => {});
    if (ownsProfileDir) await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
}

export default { captureScreenshot, captureVideo, findChrome, CaptureError };
