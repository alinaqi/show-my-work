// OCR text layer for show-my-work (P-020): maps PII text hits onto OCR word
// bounding boxes and runs the local tesseract binary. Pure local processing —
// no network, no pixels ever leave the machine.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { findPii } from './text-pii.js';

const execFileAsync = promisify(execFile);

/**
 * Map deterministic text-PII hits onto OCR word bounding boxes.
 *
 * Each word: { text, bbox: { x0, y0, x1, y1 } }. Words are joined with their
 * neighbours when a PII match only appears across a word window (OCR often
 * splits "john.doe@example.com" or "+1 555 123 4567" into fragments).
 *
 * @param {Array<{text: string, bbox: {x0,y0,x1,y1}}>} words
 * @param {number} [scale] Multiply bboxes when OCR ran on a resized image.
 * @returns {Array<{type: string, text: string, bbox: {x0,y0,x1,y1}}>}
 */
/**
 * Normalize any word shape ({bbox:{x0..y1}} or tesseract's {x,y,width,height})
 * to a bbox object. Returns null for unusable entries.
 */
function wordBbox(word) {
  const b = word.bbox;
  if (b && [b.x0, b.y0, b.x1, b.y1].every(Number.isFinite)) {
    return { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 };
  }
  if ([word.x, word.y, word.width, word.height].every(Number.isFinite)) {
    return { x0: word.x, y0: word.y, x1: word.x + word.width, y1: word.y + word.height };
  }
  return null;
}

export function findPiiInWords(words, scale = 1) {
  if (!Array.isArray(words) || words.length === 0) return [];
  const usable = [];
  for (const w of words) {
    if (!w || typeof w.text !== 'string' || w.text.length === 0) continue;
    const bbox = wordBbox(w);
    if (bbox) usable.push({ text: w.text, bbox });
  }
  if (usable.length === 0) return [];

  /**
   * Match a candidate window; returns the best hit or null.
   * Space-free (compact) joins are only tried for windows that look like a
   * SPLIT TOKEN: every piece is alnum/underscore/hyphen AND contains at
   * least one digit or symbol piece (emails, URLs and ordinary prose are
   * never joined compactly).
   */
  const looksLikeTokenPiece = (s) => /^[A-Za-z0-9_=:-]+$/.test(s) && /[0-9_=:-]/.test(s);
  const tryMatch = (parts) => {
    const spaced = parts.join(' ');
    const found = findPii(spaced);
    if (found.length > 0) {
      return found.reduce((best, h) => (h.value.length > best.value.length ? h : best), found[0]);
    }
    if (parts.length > 1 && parts.every(looksLikeTokenPiece)) {
      const compactHit = findPii(parts.join(''));
      if (compactHit.length > 0) return compactHit[0];
    }
    return null;
  };

  const claimed = new Set();
  const hits = [];

  for (let i = 0; i < usable.length; i++) {
    if (claimed.has(i)) continue;

    // Try windows starting at word i: single word first, then growing joins.
    // Both space-joined AND space-free variants are tried: OCR frequently
    // splits long tokens ("ghp_" + "AbCd…", "sk-" + "proj-…", "4111" x4),
    // and the space-free join catches what the spaced text cannot.
    let matched = null;
    let span = 1;
    let startWord = i;
    // Grow the window word by word. A short-window hit does NOT stop the
    // search if the same words joined compactly (or with one more word)
    // could yield a longer, more specific hit (e.g. "4111 1111" PHONE vs
    // "4111111111111111" CARD). We track the best hit per window and only
    // accept a growing-prefix hit when a longer window does not improve it.
    let best = null;
    for (let j = i; j < usable.length && j - i < 12; j++) {
      const hit = tryMatch(usable.slice(i, j + 1).map((w) => w.text));
      if (!hit) continue;
      if (!best || hit.value.length > best.matched.value.length) {
        best = { matched: hit, endJ: j };
      } else if (best) {
        break; // a longer window did not improve; stop growing
      }
    }
    if (best) {
      const { matched: m, endJ: j } = best;
      matched = m;
      span = j - i + 1;
      const windowText = usable.slice(i, j + 1).map((w) => w.text).join(' ');
      const offset = windowText.indexOf(matched.value);
      // Walk from the window start to the word containing the offset.
      let consumed = 0;
      startWord = i;
      for (let k = i; k <= j; k++) {
        const w = usable[k].text;
        if (consumed + w.length > offset) {
          startWord = k;
          break;
        }
        consumed += w.length + 1; // joining space
      }
    }

    if (!matched) continue;

    const first = usable[startWord];
    const last = usable[i + span - 1];
    const bbox = {
      x0: Math.min(first.bbox.x0, last.bbox.x0),
      y0: Math.min(first.bbox.y0, last.bbox.y0),
      x1: Math.max(first.bbox.x1, last.bbox.x1),
      y1: Math.max(first.bbox.y1, last.bbox.y1),
    };
    if (scale !== 1) {
      for (const key of Object.keys(bbox)) bbox[key] = Math.round(bbox[key] * scale);
    }

    hits.push({ type: matched.type, text: matched.value, bbox });
    // Claim through the end of the matched window so later iterations cannot
    // re-report the same PII from an overlapping window.
    for (let k = i; k < i + span; k++) claimed.add(k);
  }

  return hits;
}/**
 * Create an OCR engine bound to the local tesseract binary.
 * available is false when tesseract is not installed; recognize then rejects
 * with OCR_UNAVAILABLE instead of crashing the pipeline.
 */
export async function createOcrEngine({ tesseractPath = 'tesseract' } = {}) {
  let available = false;
  try {
    await execFileAsync(tesseractPath, ['--version'], { timeout: 10_000 });
    available = true;
  } catch {
    available = false;
  }

  return {
    available,
    /** Recognize words in a PNG buffer; rejects with OCR_UNAVAILABLE if missing. */
    async recognize(png, { timeoutMs = 30_000 } = {}) {
      if (!available) {
        const err = new Error('tesseract is not installed on this machine');
        err.code = 'OCR_UNAVAILABLE';
        throw err;
      }
      return ocrImage(png, { tesseractPath, timeoutMs });
    },
  };
}

/**
 * Run tesseract on a PNG buffer and return its text layer as words with
 * x/y/width/height plus joined text.
 */
export async function ocrImage(png, { tesseractPath = 'tesseract', timeoutMs = 30_000 } = {}) {
  const base = process.env.SMW_SCRATCH_DIR || tmpdir();
  const dir = await mkdtemp(join(base, 'smw-ocr-'));
  const pngPath = join(dir, 'input.png');
  const outBase = join(dir, 'out');

  try {
    await writeFile(pngPath, png);
    let stdout;
    try {
      ({ stdout } = await execFileAsync(
        tesseractPath,
        [pngPath, outBase, 'tsv'],
        { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 },
      ));
    } catch (err) {
      if (err.code === 'ENOENT') {
        const e = new Error(`tesseract binary not found at "${tesseractPath}"`);
        e.code = 'OCR_UNAVAILABLE';
        throw e;
      }
      throw new Error(`tesseract failed: ${err.message}`);
    }

    const tsv = await readFile(`${outBase}.tsv`, 'utf8');
    return parseTsv(tsv);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Parse a tesseract TSV dump into { width, height, words, text }. */
export function parseTsv(tsv) {
  const lines = String(tsv).split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length === 0) return { width: 0, height: 0, words: [], text: '' };

  const header = lines[0].split('\t');
  const idx = (name) => header.indexOf(name);

  let width = 0;
  let height = 0;
  const words = [];
  const textParts = [];

  for (const line of lines.slice(1)) {
    const fields = line.split('\t');
    const level = Number(fields[idx('level')]);
    if (level === 1) {
      width = Number(fields[idx('width')]) || width;
      height = Number(fields[idx('height')]) || height;
      continue;
    }
    if (level !== 5) continue;

    const text = (fields[idx('text')] ?? '').trim();
    if (!text) continue;

    words.push({
      text,
      x: Number(fields[idx('left')]),
      y: Number(fields[idx('top')]),
      width: Number(fields[idx('width')]),
      height: Number(fields[idx('height')]),
      confidence: Number(fields[idx('conf')]),
      block: Number(fields[idx('block_num')]),
      par: Number(fields[idx('par_num')]),
      line: Number(fields[idx('line_num')]),
    });
    textParts.push(text);
  }

  return { width, height, words, text: textParts.join(' ') };
}

export default { findPiiInWords, createOcrEngine, ocrImage, parseTsv };
