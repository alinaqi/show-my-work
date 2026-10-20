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
/**
 * Draw the type label inside a redaction box in white pixels. The label is
 * drawn into the pixel buffer directly (no font engine): a compact 5x7
 * bitmap font keeps it dependency-free. Boxes too small for even the shortest
 * label stay plain — the surrounding context still shows they were covered.
 */
const FONT_5X7 = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
};

function drawLabel(pixels, width, box, text) {
  const label = `REDACTED:${text}`.toUpperCase().split('');
  const glyphW = 5;
  const glyphH = 7;
  const spacing = 1;
  const textW = label.reduce((n, ch) => n + (FONT_5X7[ch] ? glyphW + spacing : spacing), -spacing);
  if (textW <= 0 || textW > box.width || glyphH > box.height) return false;

  const startX = box.x + Math.floor((box.width - textW) / 2);
  const startY = box.y + Math.floor((box.height - glyphH) / 2);

  let cursor = startX;
  for (const ch of label) {
    const glyph = FONT_5X7[ch];
    if (glyph) {
      for (let gy = 0; gy < glyphH; gy++) {
        const row = glyph[gy];
        for (let gx = 0; gx < glyphW; gx++) {
          if (row[gx] !== '1') continue;
          const px = cursor + gx;
          const py = startY + gy;
          if (px < box.x || px >= box.x + box.width || py < box.y || py >= box.y + box.height) continue;
          const i = (py * width + px) * 4;
          pixels[i] = 255;
          pixels[i + 1] = 255;
          pixels[i + 2] = 255;
          pixels[i + 3] = 255;
        }
      }
      cursor += glyphW + spacing;
    } else {
      cursor += spacing;
    }
  }
  return true;
}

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

  // Replace (not blur) pixels inside every box, then label each box so the
  // sanitized artifact clearly shows intentional privacy processing.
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
    drawLabel(pixels, width, box, box.type);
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
