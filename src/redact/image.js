// Image redaction pipeline for show-my-work (P-020).
//
// Flow: read PNG -> (optional OCR text layer) -> deterministic regex
// classification of PII words -> opaque solid-box overlay -> write a NEW file.
//
// Safety rules enforced here:
//   * the original file is never modified (output must be a different path)
//   * pixels inside a redaction box are REPLACED, not blurred: the original
//     content is unrecoverable
//   * the manifest records types and boxes only — never the PII text itself

import { readFile, writeFile } from 'node:fs/promises';
import { resolve as resolvePath } from 'node:path';

import { decodePng, encodePng } from './image-codec.js';

/** Solid, high-contrast box color used for overlays (opaque near-black). */
export const DEFAULT_BOX_COLOR = [0, 0, 0];

export class ImageRedactionError extends Error {
  constructor(message, { code = 'IMAGE_REDACTION_ERROR', cause } = {}) {
    super(message, { cause });
    this.name = 'ImageRedactionError';
    this.code = code;
  }
}

/**
 * Normalize caller-supplied regions ({x0,y0,x1,y1,type}) into in-bounds boxes.
 * Malformed entries are dropped, not fatal.
 */
function normalizeBoxes(regions, width, height) {
  if (!Array.isArray(regions)) return [];
  const out = [];
  for (const region of regions) {
    if (region === null || typeof region !== 'object') continue;
    const { x0, y0, x1, y1 } = region;
    if (![x0, y0, x1, y1].every(Number.isFinite)) continue;
    const bx = Math.max(0, Math.min(Math.round(x0), width));
    const by = Math.max(0, Math.min(Math.round(y0), height));
    const bx1 = Math.max(0, Math.min(Math.round(x1), width));
    const by1 = Math.max(0, Math.min(Math.round(y1), height));
    if (bx1 - bx <= 0 || by1 - by <= 0) continue;
    out.push({
      x: bx,
      y: by,
      width: bx1 - bx,
      height: by1 - by,
      type: typeof region.type === 'string' && region.type ? region.type : 'PII',
    });
  }
  return out;
}

/**
 * Redact PII regions from a PNG file.
 *
 * @param {object} options
 * @param {string} options.inputPath  Source PNG (never modified).
 * @param {string} options.outputPath Destination PNG (must differ from input).
 * @param {Array}  [options.regions]  [{x0,y0,x1,y1,type}] boxes to cover.
 *
 * @returns {Promise<{redacted: number, manifest: Array<{type, box}>, bytes: number}>}
 */
export async function redactImage({ inputPath, outputPath, regions = [] } = {}) {
  if (typeof inputPath !== 'string' || inputPath.trim() === '') {
    throw new ImageRedactionError('redactImage requires an inputPath', { code: 'INVALID_INPUT' });
  }
  if (typeof outputPath !== 'string' || outputPath.trim() === '') {
    throw new ImageRedactionError('redactImage requires an outputPath', { code: 'INVALID_OUTPUT' });
  }
  if (resolvePath(inputPath) === resolvePath(outputPath)) {
    throw new ImageRedactionError(
      'outputPath must differ from inputPath: redaction never overwrites the original',
      { code: 'SAME_PATH' },
    );
  }

  let png;
  try {
    png = await readFile(inputPath);
  } catch (err) {
    throw new ImageRedactionError(`cannot read input image: ${err.message}`, { code: 'BAD_IMAGE', cause: err });
  }

  let decoded;
  try {
    decoded = decodePng(png);
  } catch (err) {
    throw new ImageRedactionError(`input is not a decodable PNG: ${err.message}`, { code: 'BAD_IMAGE', cause: err });
  }

  const { width, height, pixels } = decoded;
  const boxes = normalizeBoxes(regions, width, height);

  // Replace (not blur) pixels inside every box.
  const [br, bg, bb] = DEFAULT_BOX_COLOR;
  for (const box of boxes) {
    for (let y = box.y; y < box.y + box.height; y++) {
      for (let x = box.x; x < box.x + box.width; x++) {
        const i = (y * width + x) * 4;
        pixels[i] = br;
        pixels[i + 1] = bg;
        pixels[i + 2] = bb;
        pixels[i + 3] = 255;
      }
    }
  }

  const output = encodePng(pixels, width, height);
  await writeFile(outputPath, output);

  // The manifest describes WHAT was covered and WHERE — never the text.
  return {
    redacted: boxes.length,
    manifest: boxes.map(({ type, x, y, width: w, height: h }) => ({ type, box: { x, y, width: w, height: h } })),
    bytes: output.length,
  };
}

export { decodePng, encodePng } from './image-codec.js';
export default redactImage;
