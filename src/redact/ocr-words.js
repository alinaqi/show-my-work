// OCR word → PII region mapping for show-my-work (P-020).
//
// Takes OCR words ({ text, bbox }) and maps deterministic text-PII hits onto
// their bounding boxes, joining neighbouring words when a PII match only
// appears across a word window (OCR often splits "john.doe@example.com" or
// "+1 555 123 4567" into fragments).

import { findPii } from './text-pii.js';

/**
 * @param {Array<{text: string, bbox: {x0,y0,x1,y1}}>} words
 * @param {number} [scale] Multiply bboxes when OCR ran on a resized image.
 * @returns {Array<{type: string, text: string, bbox: {x0,y0,x1,y1}}>}
 */
export function findPiiInWords(words, scale = 1) {
  if (!Array.isArray(words) || words.length === 0) return [];
  // Accept both bbox forms: {bbox:{x0,y0,x1,y1}} (explicit) and the
  // tesseract word shape {x,y,width,height}.
  const toBbox = (w) => {
    if (w.bbox && Number.isFinite(w.bbox.x0)) return w.bbox;
    if (Number.isFinite(w.x) && Number.isFinite(w.y) && Number.isFinite(w.width) && Number.isFinite(w.height)) {
      return { x0: w.x, y0: w.y, x1: w.x + w.width, y1: w.y + w.height };
    }
    return null;
  };
  const usable = words
    .map((w) => (w && typeof w.text === 'string' && w.text.length > 0 ? { text: w.text, bbox: toBbox(w) } : null))
    .filter((w) => w && w.bbox);
  if (usable.length === 0) return [];

  const claimed = new Set();
  const hits = [];

  for (let i = 0; i < usable.length; i++) {
    if (claimed.has(i)) continue;

    // Try windows starting at word i: the single word first, then growing
    // joins with following words. A join only counts when the PII match ends
    // at the window's end (so trailing filler never stretches the box); the
    // claimed span starts at the word containing the match's start offset.
    let matched = null;
    let span = 1;
    let startWord = i;
    for (let j = i; j < usable.length && j - i < 12; j++) {
      const parts = usable.slice(i, j + 1).map((w) => w.text);
      const joined = parts.join(' ');
      const found = findPii(joined);
      if (found.length > 0 && found[found.length - 1].end === joined.length) {
        const hit = found[found.length - 1];
        matched = hit;
        // Walk from the window start to find the first word the match covers.
        let offset = 0;
        for (let k = i; k <= j; k++) {
          const part = usable[k].text;
          const partEnd = offset + part.length;
          if (partEnd > hit.start) { startWord = k; break; }
          offset = partEnd + 1; // account for the joining space
        }
        // Claim from startWord through j.
        for (let k = i; k < startWord; k++) claimed.add(k);
        span = j - startWord + 1;
        break;
      }
    }

    if (!matched) continue;

    const first = usable[startWord];
    const last = usable[startWord + span - 1];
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
    for (let k = startWord; k < startWord + span; k++) claimed.add(k);
    i = startWord + span - 1; // continue scanning after the claim
  }

  return hits;
}

export default findPiiInWords;
