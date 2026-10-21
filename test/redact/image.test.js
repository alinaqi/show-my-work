import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';

import { redactImage, ImageRedactionError } from '../../src/redact/image.js';
import { findPiiInWords, ocrImage } from '../../src/redact/ocr.js';
import { findPii } from '../../src/redact/text-pii.js';

// ---------------------------------------------------------------------------
// P-006: image OCR + pixel redaction.
// Acceptance criteria:
//   * PII in a screenshot is covered by opaque pixels before publishing
//   * the original file is never modified; output is a separate file
//   * OCR-less environments fail safe (empty detection, not a crash)
//   * the redaction manifest exposes types/boxes but never the PII text
// ---------------------------------------------------------------------------

let dir;

const svgWithPii = (text) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="120">` +
      `<rect width="100%" height="100%" fill="#ffffff"/>` +
      `<text x="24" y="72" font-size="36" font-family="DejaVu Sans, sans-serif" fill="#111">${text}</text>` +
      `</svg>`,
  );

const PII_EMAIL = 'john.doe@example.com';
const PII_TOKEN = 'ghp_AbCdEfGhIjKlMnOpQrStUvWxYz1234567890';

let emailPng;
let tokenPng;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'smw-image-'));
  emailPng = join(dir, 'email.png');
  tokenPng = join(dir, 'token.png');
  await sharp(svgWithPii(PII_EMAIL)).png().toFile(emailPng);
  await sharp(svgWithPii(PII_TOKEN)).png().toFile(tokenPng);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('findPiiInWords (OCR word mapping)', () => {
  it('maps a PII hit on a single OCR word to its bbox', () => {
    const words = [
      { text: 'contact', bbox: { x0: 0, y0: 10, x1: 60, y1: 30 } },
      { text: PII_EMAIL, bbox: { x0: 70, y0: 10, x1: 300, y1: 30 } },
    ];
    const hits = findPiiInWords(words);
    expect(hits).toHaveLength(1);
    expect(hits[0].type).toBe('EMAIL');
    expect(hits[0].bbox).toEqual({ x0: 70, y0: 10, x1: 300, y1: 30 });
  });

  it('joins neighbouring words when PII spans several (phone)', () => {
    const words = [
      { text: 'call', bbox: { x0: 0, y0: 0, x1: 40, y1: 20 } },
      { text: '+1', bbox: { x0: 50, y0: 0, x1: 70, y1: 20 } },
      { text: '555', bbox: { x0: 75, y0: 0, x1: 100, y1: 20 } },
      { text: '123', bbox: { x0: 105, y0: 0, x1: 130, y1: 20 } },
      { text: '4567', bbox: { x0: 135, y0: 0, x1: 170, y1: 20 } },
    ];
    const hits = findPiiInWords(words);
    expect(hits).toHaveLength(1);
    expect(hits[0].type).toBe('PHONE');
    expect(hits[0].bbox.x0).toBe(50);
    expect(hits[0].bbox.x1).toBe(170);
  });

  it('scales boxes when OCR ran on a resized image', () => {
    const words = [{ text: PII_EMAIL, bbox: { x0: 10, y0: 10, x1: 20, y1: 20 } }];
    const [hit] = findPiiInWords(words, 2);
    expect(hit.bbox).toEqual({ x0: 20, y0: 20, x1: 40, y1: 40 });
  });

  it('ignores ordinary words and garbage input', () => {
    expect(findPiiInWords([{ text: 'hello world', bbox: { x0: 0, y0: 0, x1: 10, y1: 10 } }])).toEqual([]);
    expect(findPiiInWords(null)).toEqual([]);
    expect(findPiiInWords([{ text: '', bbox: {} }])).toEqual([]);
  });

  it('does not double-claim words already covered by a hit', () => {
    const words = [
      { text: PII_EMAIL, bbox: { x0: 0, y0: 0, x1: 100, y1: 20 } },
      { text: PII_EMAIL, bbox: { x0: 120, y0: 0, x1: 220, y1: 20 } },
    ];
    expect(findPiiInWords(words)).toHaveLength(2);
  });
});

describe('redactImage', () => {
  it('refuses to overwrite the original file', async () => {
    await expect(redactImage({ inputPath: emailPng, outputPath: emailPng, regions: [] })).rejects.toMatchObject({
      name: 'ImageRedactionError',
      code: 'SAME_PATH',
    });
  });

  it('requires paths', async () => {
    await expect(redactImage({ inputPath: '', outputPath: 'x.png' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(redactImage({ inputPath: emailPng, outputPath: '' })).rejects.toMatchObject({ code: 'INVALID_OUTPUT' });
  });

  it('re-encodes with zero regions and reports redacted: 0', async () => {
    const out = join(dir, 'copy.png');
    const res = await redactImage({ inputPath: emailPng, outputPath: out, regions: [] });
    expect(res.redacted).toBe(0);
    expect(res.manifest).toEqual([]);
    expect(res.bytes).toBeGreaterThan(0);
  });

  it('covers a region with opaque pixels — original PII is unrecoverable', async () => {
    // Ground truth: the text sits around y 40..80 in the 640x120 fixture.
    const regions = [{ x0: 10, y0: 40, x1: 630, y1: 85, type: 'EMAIL' }];
    const out = join(dir, 'redacted.png');
    const res = await redactImage({ inputPath: emailPng, outputPath: out, regions });
    expect(res.redacted).toBe(1);
    expect(res.manifest).toEqual([
      { type: 'EMAIL', box: { x: 10, y: 40, width: 620, height: 45 } },
    ]);

    // Every pixel inside the region must now be near-black or label-white
    // (SVG text antialiasing produces a few near-boundary greys, so allow a
    // small tolerance): no original dark-on-white text pixels may remain.
    const { data, info } = await sharp(out)
      .extract({ left: 12, top: 42, width: 616, height: 41 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    let foreign = 0;
    for (let i = 0; i < data.length; i += info.channels) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const darkest = Math.min(r, g, b);
      const lightest = Math.max(r, g, b);
      const spread = lightest - darkest;
      // Original text is #111 on #fff: mid-to-high luminance with low chroma.
      // Redaction pixels are pure black (luma < 24) or pure white (luma > 232).
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const isBlack = luma < 24 && spread < 24;
      const isWhite = luma > 232 && spread < 24;
      if (!isBlack && !isWhite) foreign++;
    }
    expect(foreign).toBe(0);
  });

  it('keeps the original file untouched', async () => {
    const before = readFileSync(emailPng);
    await redactImage({
      inputPath: emailPng,
      outputPath: join(dir, 'again.png'),
      regions: [{ x0: 0, y0: 0, x1: 640, y1: 120, type: 'ALL' }],
    });
    expect(readFileSync(emailPng).equals(before)).toBe(true);
  });

  it('ignores malformed regions instead of failing', async () => {
    const out = join(dir, 'ignore.png');
    const res = await redactImage({
      inputPath: emailPng,
      outputPath: out,
      regions: [null, { x0: 'a' }, { x0: 0, y0: 0, x1: 100, y1: 40 }],
    });
    expect(res.redacted).toBe(1); // only the well-formed region applies
  });

  it('rejects a missing/corrupt image with a typed error', async () => {
    const missing = join(dir, 'missing.png');
    await expect(redactImage({ inputPath: missing, outputPath: join(dir, 'o.png') })).rejects.toMatchObject({
      name: 'ImageRedactionError',
      code: 'BAD_IMAGE',
    });
    const corrupt = join(dir, 'corrupt.png');
    writeFileSync(corrupt, 'not an image at all');
    await expect(redactImage({ inputPath: corrupt, outputPath: join(dir, 'o2.png') })).rejects.toMatchObject({
      code: 'BAD_IMAGE',
    });
  });
});

describe('full OCR-less pipeline (findPii on joined words)', () => {
  it('detects token PII via word windows and redacts it', async () => {
    const words = [
      { text: 'deploy', bbox: { x0: 24, y0: 40, x1: 150, y1: 80 } },
      { text: 'key', bbox: { x0: 160, y0: 40, x1: 210, y1: 80 } },
      { text: PII_TOKEN, bbox: { x0: 220, y0: 40, x1: 600, y1: 80 } },
    ];
    const hits = findPiiInWords(words);
    expect(hits.length).toBeGreaterThanOrEqual(1);
    const keyHits = hits.filter((h) => h.type === 'KEY');
    expect(keyHits).toHaveLength(1);

    const out = join(dir, 'token-redacted.png');
    const res = await redactImage({
      inputPath: tokenPng,
      outputPath: out,
      regions: hits.map((h) => ({ ...h.bbox, type: h.type })),
    });
    expect(res.redacted).toBe(hits.length);
    expect(res.manifest.some((m) => m.type === 'KEY')).toBe(true);
    // Manifest never contains the token text itself.
    expect(JSON.stringify(res.manifest)).not.toContain(PII_TOKEN);
  });
});

describe('local OCR (tesseract) integration', () => {
  const tesseractAvailable = (() => {
    try {
      execFileSync('tesseract', ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();

  it.skipIf(!tesseractAvailable)('reads PII words from a rendered PNG', async () => {
    const png = await sharp(svgWithPii(PII_EMAIL)).png().toBuffer();
    const { words, text } = await ocrImage(png);
    expect(text).toContain('john.doe@example.com');

    const hits = findPiiInWords(words);
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0].type).toBe('EMAIL');
  }, 60_000);

  it.skipIf(!tesseractAvailable)('end-to-end: OCR finds the email and it is redacted opaquely', async () => {
    const png = await sharp(svgWithPii(PII_EMAIL)).png().toBuffer();
    const { words, width, height } = await ocrImage(png);
    const hits = findPiiInWords(words);
    expect(hits.length).toBeGreaterThanOrEqual(1);

    const src = join(dir, 'ocr-src.png');
    await sharp(png).toFile(src);
    const out = join(dir, 'ocr-redacted.png');
    const res = await redactImage({
      inputPath: src,
      outputPath: out,
      regions: hits.map((h) => ({ ...h.bbox, type: h.type })),
    });
    expect(res.redacted).toBeGreaterThanOrEqual(1);

    // The redacted pixels under the hit must be black/white only.
    const b = hits[0].bbox;
    const { data, info } = await sharp(out)
      .extract({
        left: Math.max(0, b.x0),
        top: Math.max(0, b.y0),
        width: Math.max(2, Math.min(b.x1 - b.x0, width - b.x0)),
        height: Math.max(2, Math.min(b.y1 - b.y0, height - b.y0)),
      })
      .raw()
      .toBuffer({ resolveWithObject: true });
    let foreign = 0;
    for (let i = 0; i < data.length; i += info.channels) {
      const r = data[i];
      const g = data[i + 1];
      const bb = data[i + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * bb;
      const spread = Math.max(r, g, bb) - Math.min(r, g, bb);
      if (!((luma < 24 && spread < 24) || (luma > 232 && spread < 24))) foreign++;
    }
    expect(foreign).toBe(0);
  }, 60_000);
});

describe('text detector ground truth used by the image pipeline', () => {
  it('flags the fixture strings', () => {
    expect(findPii(PII_EMAIL)[0].type).toBe('EMAIL');
    expect(findPii(`key ${PII_TOKEN}`)[0].type).toBe('KEY');
  });
});

describe('P-039 hardening: line-aware windows, complete mapping, fallbacks', () => {
  it('keeps OCR windows within a single line', () => {
    const words = [
      { text: '4111', bbox: { x0: 0, y0: 0, x1: 40, y1: 20 }, line: 1 },
      { text: '1111', bbox: { x0: 0, y0: 30, x1: 40, y1: 50 }, line: 2 },
      { text: '1111', bbox: { x0: 0, y0: 60, x1: 40, y1: 80 }, line: 3 },
      { text: '1111', bbox: { x0: 0, y0: 90, x1: 40, y1: 110 }, line: 4 },
    ];
    // Joining these across lines would look like a card number; line-aware
    // windows must not manufacture that false positive.
    expect(findPiiInWords(words)).toEqual([]);
  });

  it('still joins a PII window that stays on one OCR line', () => {
    const words = [
      { text: '+1', bbox: { x0: 0, y0: 0, x1: 30, y1: 20 }, line: 1 },
      { text: '555', bbox: { x0: 40, y0: 0, x1: 80, y1: 20 }, line: 1 },
      { text: '123', bbox: { x0: 90, y0: 0, x1: 130, y1: 20 }, line: 1 },
      { text: '4567', bbox: { x0: 140, y0: 0, x1: 190, y1: 20 }, line: 1 },
    ];
    const hits = findPiiInWords(words);
    expect(hits).toHaveLength(1);
    expect(hits[0].type).toBe('PHONE');
    expect(hits[0].bbox.x0).toBe(0);
    expect(hits[0].bbox.x1).toBe(190);
  });

  it('maps every PII hit in a line, even when a longer hit follows a shorter one', () => {
    const words = [
      { text: 'password:', bbox: { x0: 0, y0: 0, x1: 90, y1: 20 }, line: 1 },
      { text: 'abcd1234', bbox: { x0: 100, y0: 0, x1: 180, y1: 20 }, line: 1 },
      { text: PII_EMAIL, bbox: { x0: 190, y0: 0, x1: 360, y1: 20 }, line: 1 },
    ];
    const hits = findPiiInWords(words);
    const types = hits.map((h) => h.type).sort();
    expect(types).toEqual(['EMAIL', 'TOKEN']);
    expect(hits.find((h) => h.type === 'TOKEN').bbox.x0).toBe(100);
    expect(hits.find((h) => h.type === 'TOKEN').bbox.x1).toBe(180);
  });

  it('extends the token box over a split tail word', () => {
    const words = [
      { text: 'ghp_AbCdEfGhIjKlMnOpQrStUvWxYz12345', bbox: { x0: 0, y0: 0, x1: 280, y1: 20 }, line: 1 },
      { text: '67890.', bbox: { x0: 285, y0: 0, x1: 340, y1: 20 }, line: 1 },
    ];
    const hits = findPiiInWords(words);
    expect(hits).toHaveLength(1);
    expect(hits[0].type).toBe('KEY');
    expect(hits[0].text).toBe('ghp_AbCdEfGhIjKlMnOpQrStUvWxYz1234567890');
    expect(hits[0].bbox.x1).toBe(340);
  });

  it('extends a split key box over a letter-only tail', () => {
    const words = [
      { text: 'AKIAIOSFODNN7', bbox: { x0: 0, y0: 0, x1: 130, y1: 20 }, line: 1 },
      { text: 'EXAMPLE', bbox: { x0: 140, y0: 0, x1: 210, y1: 20 }, line: 1 },
    ];
    const hits = findPiiInWords(words);
    expect(hits).toHaveLength(1);
    expect(hits[0].type).toBe('KEY');
    expect(hits[0].text).toBe('AKIAIOSFODNN7EXAMPLE');
    expect(hits[0].bbox.x1).toBe(210);
  });

  it('falls back to entropy for high-entropy mixed-class tokens', () => {
    const words = [{ text: 'AbCdEf1234567890AbCdEf', bbox: { x0: 0, y0: 0, x1: 220, y1: 20 }, line: 1 }];
    const hits = findPiiInWords(words);
    expect(hits).toHaveLength(1);
    expect(hits[0].type).toBe('TOKEN');
    expect(hits[0].text).toBe('AbCdEf1234567890AbCdEf');
  });

  it('does not entropy-flag prose or its own redaction labels', () => {
    expect(findPiiInWords([{ text: 'notasecretatalljustwords', bbox: { x0: 0, y0: 0, x1: 240, y1: 20 }, line: 1 }])).toEqual([]);
    expect(findPiiInWords([{ text: 'REDACTED:EMAIL', bbox: { x0: 0, y0: 0, x1: 140, y1: 20 }, line: 1 }])).toEqual([]);
  });

  it('falls back to env-style labels for values the strict rules miss', () => {
    const words = [{ text: 'API_KEY=abcd1234', bbox: { x0: 0, y0: 0, x1: 170, y1: 20 }, line: 1 }];
    const hits = findPiiInWords(words);
    expect(hits).toHaveLength(1);
    expect(hits[0].type).toBe('KEY');
    expect(hits[0].text).toBe('abcd1234');
  });

  it('does not label-fallback ordinary prose', () => {
    expect(findPiiInWords([{ text: 'token of appreciation', bbox: { x0: 0, y0: 0, x1: 170, y1: 20 }, line: 1 }])).toEqual([]);
  });
});
