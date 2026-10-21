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
 * Each word: { text, bbox: { x0, y0, x1, y1 } }. Words are grouped by their
 * OCR line first; a PII window never joins words from different lines. Within
 * a line every `findPii` hit is mapped (not just the longest per window),
 * and split-token tails are included in the redaction box. Two conservative
 * fallbacks catch secrets the strict rules miss: high-entropy mixed-class
 * tokens, and env-style labels (`API_KEY=…`, `DATABASE_URL=…`) whose values
 * are too short or too unusual for the deterministic rules.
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

/** Words without line info are treated as one shared line (legacy callers). */
function wordLine(word) {
  const v = word.line ?? word.line_num;
  return v === undefined || v === null || v === '' ? null : String(v);
}

function normalizeWords(words) {
  const usable = [];
  for (const w of words) {
    if (!w || typeof w.text !== 'string' || w.text.length === 0) continue;
    const bbox = wordBbox(w);
    if (!bbox) continue;
    usable.push({ text: w.text, bbox, line: wordLine(w) });
  }
  return usable;
}

function groupByLine(words) {
  const lines = [];
  for (const w of words) {
    const current = lines[lines.length - 1];
    if (!current || current.key !== w.line) lines.push({ key: w.line, words: [] });
    lines[lines.length - 1].words.push(w);
  }
  return lines;
}

function spacedStarts(words) {
  const starts = [];
  let pos = 0;
  for (const w of words) {
    starts.push(pos);
    pos += w.text.length + 1; // one joining space
  }
  return starts;
}

function wordRangeAt(starts, words, start, end) {
  let first = -1;
  let last = -1;
  for (let i = 0; i < words.length; i++) {
    const wordStart = starts[i];
    const wordEnd = wordStart + words[i].text.length;
    if (wordEnd > start && wordStart < end) {
      if (first === -1) first = i;
      last = i;
    }
  }
  return first === -1 ? null : { first, last };
}

function bboxForRange(words, first, last, scale) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let k = first; k <= last; k++) {
    const b = words[k].bbox;
    x0 = Math.min(x0, b.x0);
    y0 = Math.min(y0, b.y0);
    x1 = Math.max(x1, b.x1);
    y1 = Math.max(y1, b.y1);
  }
  const bbox = { x0, y0, x1, y1 };
  if (scale !== 1) {
    for (const key of Object.keys(bbox)) bbox[key] = Math.round(bbox[key] * scale);
  }
  return bbox;
}

/** Merge candidates that describe the same occurrence; longer texts win. */
function mergeCandidates(candidates) {
  const sorted = [...candidates].sort(
    (a, b) => a.first - b.first || b.text.length - a.text.length,
  );
  const accepted = [];
  for (const c of sorted) {
    let merged = false;
    for (const a of accepted) {
      const overlaps = a.first <= c.last && c.first <= a.last;
      if (!overlaps) continue;
      const oneExtendsOther =
        a.first === c.first && (a.text.startsWith(c.text) || c.text.startsWith(a.text));
      if (a.type === c.type || oneExtendsOther) {
        if (c.text.length > a.text.length) {
          a.text = c.text;
          a.type = c.type;
        }
        a.first = Math.min(a.first, c.first);
        a.last = Math.max(a.last, c.last);
        merged = true;
        break;
      }
    }
    if (!merged) accepted.push({ ...c });
  }
  return accepted.sort((a, b) => a.first - b.first || a.last - b.last);
}

function spacedCandidates(words) {
  if (words.length === 0) return [];
  const starts = spacedStarts(words);
  const lineText = words.map((w) => w.text).join(' ');
  return findPii(lineText)
    .map((hit) => {
      const range = wordRangeAt(starts, words, hit.start, hit.end);
      if (!range) return null;
      return { type: hit.type, text: hit.value, first: range.first, last: range.last };
    })
    .filter(Boolean);
}

/**
 * A compact-joinable OCR window starts with token-ish text (digits or
 * symbols present) and may continue with plain alphanumeric fragments so a
 * split key tail ("AKIAIOSFODNN7" + "EXAMPLE") is fully covered. A trailing
 * punctuation mark on any fragment ("67890.") is tolerated.
 */
function tokenCore(text) {
  return text.replace(/[^A-Za-z0-9_=:-]+$/u, '');
}

function startsTokenWindow(text) {
  const core = tokenCore(text);
  return core.length > 0 && /^[A-Za-z0-9_=:-]+$/.test(core) && /[0-9_=:-]/.test(core);
}

function continuesTokenWindow(text) {
  const core = tokenCore(text);
  return core.length > 0 && /^[A-Za-z0-9]+$/.test(core);
}

function wordRangeForCompact(words, i, j, start, end) {
  let first = -1;
  let last = -1;
  let pos = 0;
  for (let k = i; k <= j; k++) {
    const wordStart = pos;
    const wordEnd = pos + words[k].text.length;
    if (wordEnd > start && wordStart < end) {
      if (first === -1) first = k;
      last = k;
    }
    pos += words[k].text.length;
  }
  return first === -1 ? null : { first, last };
}

function compactCandidates(words) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    for (let j = i; j < words.length && j - i < 12; j++) {
      const text = words[j].text;
      if (j === i) {
        if (!startsTokenWindow(text)) break;
        continue; // single words are handled by the spaced pass
      }
      if (!startsTokenWindow(text) && !continuesTokenWindow(text)) break;
      const compact = words
        .slice(i, j + 1)
        .map((w) => w.text)
        .join('');
      for (const hit of findPii(compact)) {
        const range = wordRangeForCompact(words, i, j, hit.start, hit.end);
        if (!range) continue;
        out.push({ type: hit.type, text: hit.value, first: range.first, last: range.last });
      }
    }
  }
  return out;
}

const LABEL_FALLBACK_RE =
  /\b(api[_-]?key|secret|password|passwd|token|authorization|access[_-]?key|private[_-]?key|aws_secret_access_key|client[_-]?secret|[A-Z][A-Z0-9_]*_[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|DSN|URL|URI)[A-Z0-9_]*)\b\s*[:=]\s*["']?([^\s"']{6,})/gi;

function labelFallbackCandidates(words, existing) {
  if (words.length === 0) return [];
  const starts = spacedStarts(words);
  const lineText = words.map((w) => w.text).join(' ');
  const out = [];
  for (const match of lineText.matchAll(LABEL_FALLBACK_RE)) {
    const label = match[1];
    const value = match[2];
    const valueStart = match.index + match[0].lastIndexOf(value);
    const range = wordRangeAt(starts, words, valueStart, valueStart + value.length);
    if (!range) continue;
    if (existing.some((e) => e.first <= range.last && range.first <= e.last)) continue;
    out.push({
      type: /token|authorization|bearer/i.test(label) ? 'TOKEN' : 'KEY',
      text: value,
      first: range.first,
      last: range.last,
    });
  }
  return out;
}

function shannonEntropy(text) {
  const counts = new Map();
  for (const ch of text) counts.set(ch, (counts.get(ch) || 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / text.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function entropyFallbackCandidates(words, existing) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const text = words[i].text;
    if (!/^\S{16,}$/.test(text)) continue;
    if (/^REDACTED/i.test(text)) continue;
    if (shannonEntropy(text) < 3.8) continue;
    const classCount = [
      /[A-Z]/.test(text),
      /[a-z]/.test(text),
      /[0-9]/.test(text),
      /[^A-Za-z0-9]/.test(text),
    ].filter(Boolean).length;
    if (classCount < 2) continue;
    const range = { first: i, last: i };
    if (existing.some((e) => e.first <= range.last && range.first <= e.last)) continue;
    out.push({ type: 'TOKEN', text, first: i, last: i });
  }
  return out;
}

export function findPiiInWords(words, scale = 1) {
  if (!Array.isArray(words) || words.length === 0) return [];
  const normalized = normalizeWords(words);
  if (normalized.length === 0) return [];

  const hits = [];
  for (const line of groupByLine(normalized)) {
    const lw = line.words;
    let candidates = [...spacedCandidates(lw), ...compactCandidates(lw)];
    candidates = mergeCandidates(candidates);
    candidates.push(...labelFallbackCandidates(lw, candidates));
    candidates.push(...entropyFallbackCandidates(lw, candidates));
    candidates = mergeCandidates(candidates);

    for (const candidate of candidates) {
      hits.push({
        type: candidate.type,
        text: candidate.text,
        bbox: bboxForRange(lw, candidate.first, candidate.last, scale),
      });
    }
  }
  return hits;
}

/**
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
