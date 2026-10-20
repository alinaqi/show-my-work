// Full workflow pipeline for show-my-work (P-010).
//
//   capture (browser screenshot / video)
//     → redact (OCR PII regions + opaque pixel overlay, metadata stripped)
//     → render (self-contained HTML report)
//     → publish (local server / GitHub comment with auto-posted links)
//
// Privacy model, enforced here:
//   * The REDACTED artifact is the only one the report and publishers ever
//     see. Raw captures stay in a private staging dir.
//   * No network access happens unless the caller explicitly passes a
//     publish target; AI features are entirely out of scope for this path
//     (see src/ai/client.js for the consent-gated AI client).
//   * Every stage returns a manifest entry so the user can audit what was
//     captured, what was redacted and what was published.

import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

import { captureScreenshot, captureVideo } from './capture/browser.js';
import { redactImage } from './redact/image.js';
import { createOcrEngine, findPiiInWords } from './redact/ocr.js';
import { renderReport } from './render/html.js';
import { buildProofCommentBody } from './publish/github.js';

export const STAGING_DIR = '.raw';

export class PipelineError extends Error {
  constructor(message, { code = 'PIPELINE_ERROR', stage, cause } = {}) {
    super(message, { cause });
    this.name = 'PipelineError';
    this.code = code;
    this.stage = stage;
  }
}

/**
 * Capture + redact one screenshot.
 *
 * @param {object} options
 * @param {string} options.url
 * @param {string} options.outDir        Directory for sanitized artifacts.
 * @param {string} [options.name]        Base file name (default 'screenshot').
 * @param {string} [options.selector]    Optional CSS selector.
 * @param {{width:number,height:number}} [options.viewport]
 * @param {boolean} [options.ocr=true]   Run local OCR PII detection when available.
 * @param {Array} [options.extraRegions] Manual regions to redact on top.
 * @param {boolean} [options.keepRaw=false] Keep the unredacted capture on disk.
 * @returns {Promise<{artifactPath:string, rawPath:string|null, redactions:Array, reportEntry:object}>}
 */
export async function runScreenshotWorkflow({
  url,
  outDir,
  name = 'screenshot',
  selector,
  viewport,
  ocr = true,
  extraRegions = [],
  keepRaw = false,
} = {}) {
  if (typeof url !== 'string' || !url.trim()) {
    throw new PipelineError('A non-empty "url" is required.', { code: 'INVALID_URL', stage: 'capture' });
  }
  if (typeof outDir !== 'string' || !outDir.trim()) {
    throw new PipelineError('A non-empty "outDir" is required.', { code: 'INVALID_OUT_DIR', stage: 'capture' });
  }

  const outRoot = resolve(outDir);
  const rawDir = join(outRoot, STAGING_DIR);
  await mkdir(rawDir, { recursive: true });

  const rawPath = join(rawDir, `${name}.png`);
  await captureScreenshot({ url, path: rawPath, selector, viewport });

  // --- redaction -----------------------------------------------------------
  let regions = [...extraRegions];
  let ocrAvailable = false;
  if (ocr) {
    const engine = await createOcrEngine();
    if (engine.available) {
      ocrAvailable = true;
      const png = await readFile(rawPath);
      const { words } = await engine.recognize(png);
      const hits = findPiiInWords(words);
      regions = [...regions, ...hits.map((h) => ({ ...h.bbox, type: h.type }))];
    }
  }

  const artifactPath = join(outRoot, `${name}.sanitized.png`);
  const { manifest } = await redactImage({
    inputPath: rawPath,
    outputPath: artifactPath,
    regions,
  });

  if (!keepRaw) {
    await rm(rawPath, { force: true }).catch(() => {});
    // Remove the staging dir when it is empty.
    const left = await readdir(rawDir).catch(() => []);
    if (left.length === 0) await rm(rawDir, { recursive: true, force: true }).catch(() => {});
  }

  const rel = (p) => p.slice(outRoot.length + 1).split('\\').join('/');
  return {
    artifactPath,
    rawPath: keepRaw ? rawPath : null,
    redactions: manifest,
    ocrAvailable,
    reportEntry: {
      path: rel(artifactPath),
      kind: 'image',
      label: name,
      caption: manifest.length > 0 ? `${manifest.length} region${manifest.length === 1 ? '' : 's'} redacted` : 'No PII regions detected',
    },
  };
}

/**
 * Capture + publish a video. Video redaction is not attempted frame-by-frame;
 * the pipeline therefore marks video artifacts as UNREDACTED and only allows
 * publishing them when the caller explicitly acknowledges that
 * (acknowledgeUnredactedVideo: true). This is deliberate: it is safer to
 * refuse than to silently share an unredacted screen recording.
 */
export async function runVideoWorkflow({
  url,
  outDir,
  name = 'recording',
  durationMs = 3000,
  viewport,
  acknowledgeUnredactedVideo = false,
} = {}) {
  if (typeof url !== 'string' || !url.trim()) {
    throw new PipelineError('A non-empty "url" is required.', { code: 'INVALID_URL', stage: 'capture' });
  }
  if (typeof outDir !== 'string' || !outDir.trim()) {
    throw new PipelineError('A non-empty "outDir" is required.', { code: 'INVALID_OUT_DIR', stage: 'capture' });
  }
  if (acknowledgeUnredactedVideo !== true) {
    throw new PipelineError(
      'Video artifacts cannot be automatically redacted frame-by-frame. Pass acknowledgeUnredactedVideo: true to publish an unredacted recording after manual review.',
      { code: 'UNREDACTED_VIDEO', stage: 'redact' },
    );
  }

  const outRoot = resolve(outDir);
  await mkdir(outRoot, { recursive: true });
  const artifactPath = join(outRoot, `${name}.webm`);
  await captureVideo({ url, path: artifactPath, durationMs, viewport });

  const rel = (p) => p.slice(outRoot.length + 1).split('\\').join('/');
  return {
    artifactPath,
    redactions: [],
    reportEntry: {
      path: rel(artifactPath),
      kind: 'video',
      label: name,
      caption: 'Screen recording — not auto-redacted; manually reviewed before publish',
    },
  };
}

/**
 * Render the report for a set of sanitized artifacts.
 *
 * @param {object} options
 * @param {string} options.outDir
 * @param {string} [options.title]
 * @param {string} [options.summary]
 * @param {Array} [options.entries]      reportEntry objects from the workflows.
 * @param {object} [options.metadata]
 */
export async function runRenderWorkflow({ outDir, title, summary, entries = [], metadata = {} } = {}) {
  const outRoot = resolve(outDir);
  const { outputPath, artifacts, dropped } = await renderReport({
    outputDir: outRoot,
    title,
    summary,
    artifacts: entries,
    metadata,
  });
  return { outputPath, artifacts, dropped };
}

/**
 * Build the markdown proof body (links only, never attachments) that the
 * GitHub publisher posts. `baseUrl` must be an https URL where the artifacts
 * are hosted; nothing is inferred automatically.
 */
export function buildProofMarkdown({ title, summary, entries = [], baseUrl, metadata = {} }) {
  if (typeof baseUrl !== 'string' || !/^https:\/\/\S+$/.test(baseUrl)) {
    throw new PipelineError(
      'A valid https:// baseUrl is required to build proof links (e.g. the URL of your artifact host).',
      { code: 'INVALID_BASE_URL', stage: 'publish' },
    );
  }
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const artifacts = entries.map((entry) => {
    if (!entry || typeof entry.path !== 'string') return null;
    const safePath = entry.path.split('/').map(encodeURIComponent).join('/');
    return {
      name: entry.label ?? entry.path,
      label: entry.label ?? entry.path,
      url: `${cleanBase}/${safePath}`,
    };
  });
  return buildProofCommentBody({ title, summary, artifacts: artifacts.filter(Boolean), metadata });
}

/**
 * Write the proof markdown next to the report so it can be pasted or posted.
 */
export async function writeProofMarkdown({ outDir, body, name = 'proof-comment.md' }) {
  if (typeof body !== 'string' || !body.trim()) {
    throw new PipelineError('A non-empty "body" is required.', { code: 'INVALID_BODY', stage: 'publish' });
  }
  const outRoot = resolve(outDir);
  await mkdir(outRoot, { recursive: true });
  const outputPath = join(outRoot, name);
  await writeFile(outputPath, body, 'utf8');
  const { size } = await stat(outputPath);
  return { outputPath, bytes: size };
}

export default {
  runScreenshotWorkflow,
  runVideoWorkflow,
  runRenderWorkflow,
  buildProofMarkdown,
  writeProofMarkdown,
  PipelineError,
  STAGING_DIR,
};
