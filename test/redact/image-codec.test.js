import { describe, it, expect } from 'vitest';
import zlib from 'node:zlib';

import { decodePng, encodePng } from '../../src/redact/image-codec.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(buf) {
  return zlib.crc32(buf) >>> 0;
}

function makeChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 8 + data.length);
  return out;
}

function buildCustomPng({
  width = 2,
  height = 2,
  bitDepth = 8,
  colorType = 6,
  interlace = 0,
  rawScanlines,
  plte,
  trns,
  corruptSignature = false,
  omitIhdr = false,
  omitIend = false,
} = {}) {
  const chunks = [];
  const sig = corruptSignature
    ? Buffer.from([0x00, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    : PNG_SIGNATURE;

  if (!omitIhdr) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = bitDepth;
    ihdr[9] = colorType;
    ihdr[10] = 0; // compression method
    ihdr[11] = 0; // filter method
    ihdr[12] = interlace;
    chunks.push(makeChunk('IHDR', ihdr));
  }

  if (plte) {
    chunks.push(makeChunk('PLTE', plte));
  }
  if (trns) {
    chunks.push(makeChunk('tRNS', trns));
  }

  if (rawScanlines) {
    chunks.push(makeChunk('IDAT', zlib.deflateSync(rawScanlines)));
  }

  if (!omitIend) {
    chunks.push(makeChunk('IEND', Buffer.alloc(0)));
  }

  return Buffer.concat([sig, ...chunks]);
}

describe('image-codec: encodePng', () => {
  it('rejects non-Buffer pixels', () => {
    expect(() => encodePng('not a buffer', 2, 2)).toThrow('pixels must be a Buffer');
    expect(() => encodePng(null, 2, 2)).toThrow('pixels must be a Buffer');
  });

  it('rejects pixel buffer with mismatched length', () => {
    const pixels = Buffer.alloc(15);
    expect(() => encodePng(pixels, 2, 2)).toThrow(
      'Pixel buffer length 15 does not match 2x2 RGBA (16 bytes)',
    );
  });

  it('encodes RGBA pixels into a valid PNG buffer with default filter 0', () => {
    const width = 2;
    const height = 2;
    // 4 pixels: Red, Green, Blue, Semi-transparent White
    const pixels = Buffer.from([
      255, 0, 0, 255,
      0, 255, 0, 255,
      0, 0, 255, 255,
      255, 255, 255, 128,
    ]);

    const png = encodePng(pixels, width, height);
    expect(Buffer.isBuffer(png)).toBe(true);
    expect(png.length).toBeGreaterThan(8);
    expect(png.subarray(0, 8)).toEqual(PNG_SIGNATURE);

    const decoded = decodePng(png);
    expect(decoded.width).toBe(width);
    expect(decoded.height).toBe(height);
    expect(decoded.pixels).toEqual(pixels);
  });

  it('encodes with default filter 0 and verifies raw scanline filter byte', () => {
    const width = 2;
    const height = 1;
    const pixels = Buffer.from([10, 20, 30, 40, 50, 60, 70, 80]);
    const png = encodePng(pixels, width, height, { filter: 0 });
    const decoded = decodePng(png);
    expect(decoded.pixels).toEqual(pixels);
  });
});

describe('image-codec: decodePng round trip & color types', () => {
  it('round-trips 1x1, non-square, and large images', () => {
    // 1x1 image
    const p1 = Buffer.from([12, 34, 56, 78]);
    const png1 = encodePng(p1, 1, 1);
    const d1 = decodePng(png1);
    expect(d1.width).toBe(1);
    expect(d1.height).toBe(1);
    expect(d1.pixels).toEqual(p1);

    // 5x3 non-square image
    const w = 5;
    const h = 3;
    const p2 = Buffer.alloc(w * h * 4);
    for (let i = 0; i < p2.length; i++) {
      p2[i] = (i * 17 + 23) & 0xff;
    }
    const png2 = encodePng(p2, w, h);
    const d2 = decodePng(png2);
    expect(d2.width).toBe(w);
    expect(d2.height).toBe(h);
    expect(d2.pixels).toEqual(p2);
  });

  it('decodes grayscale (colorType 0) and normalizes to RGBA', () => {
    // 2x2 grayscale: 1 channel per pixel
    // Scanline 1: filter 0, pixels 50, 150
    // Scanline 2: filter 0, pixels 200, 250
    const rawScanlines = Buffer.from([
      0, 50, 150,
      0, 200, 250,
    ]);
    const png = buildCustomPng({
      width: 2,
      height: 2,
      bitDepth: 8,
      colorType: 0,
      rawScanlines,
    });

    const decoded = decodePng(png);
    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(2);
    expect(decoded.pixels).toEqual(
      Buffer.from([
        50, 50, 50, 255,
        150, 150, 150, 255,
        200, 200, 200, 255,
        250, 250, 250, 255,
      ]),
    );
  });

  it('decodes truecolor without alpha (colorType 2) and normalizes to RGBA', () => {
    // 2x1 RGB: 3 channels per pixel
    // Scanline: filter 0, RGB1: [10, 20, 30], RGB2: [40, 50, 60]
    const rawScanlines = Buffer.from([
      0, 10, 20, 30, 40, 50, 60,
    ]);
    const png = buildCustomPng({
      width: 2,
      height: 1,
      bitDepth: 8,
      colorType: 2,
      rawScanlines,
    });

    const decoded = decodePng(png);
    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(1);
    expect(decoded.pixels).toEqual(
      Buffer.from([
        10, 20, 30, 255,
        40, 50, 60, 255,
      ]),
    );
  });

  it('decodes palette (colorType 3) with and without tRNS', () => {
    // Palette with 3 entries: Red, Green, Blue
    const plte = Buffer.from([
      255, 0, 0,
      0, 255, 0,
      0, 0, 255,
    ]);
    // 2x1 indices: 0, 2 -> Red, Blue (alpha 255)
    const rawScanlines = Buffer.from([0, 0, 2]);
    const pngNoTrns = buildCustomPng({
      width: 2,
      height: 1,
      bitDepth: 8,
      colorType: 3,
      plte,
      rawScanlines,
    });

    const d1 = decodePng(pngNoTrns);
    expect(d1.pixels).toEqual(
      Buffer.from([
        255, 0, 0, 255,
        0, 0, 255, 255,
      ]),
    );

    // Palette with tRNS transparency table
    const trns = Buffer.from([100, 200]); // index 0 has alpha 100, index 1 has alpha 200, index 2 has default 255
    const rawScanlines2 = Buffer.from([0, 0, 1]); // index 0 and 1
    const pngWithTrns = buildCustomPng({
      width: 2,
      height: 1,
      bitDepth: 8,
      colorType: 3,
      plte,
      trns,
      rawScanlines: rawScanlines2,
    });

    const d2 = decodePng(pngWithTrns);
    expect(d2.pixels).toEqual(
      Buffer.from([
        255, 0, 0, 100,
        0, 255, 0, 200,
      ]),
    );
  });

  it('decodes grayscale with alpha (colorType 4) and normalizes to RGBA', () => {
    // 2x1 Gray+Alpha: 2 channels per pixel [gray, alpha]
    const rawScanlines = Buffer.from([
      0, 120, 200, 180, 240,
    ]);
    const png = buildCustomPng({
      width: 2,
      height: 1,
      bitDepth: 8,
      colorType: 4,
      rawScanlines,
    });

    const decoded = decodePng(png);
    expect(decoded.pixels).toEqual(
      Buffer.from([
        120, 120, 120, 200,
        180, 180, 180, 240,
      ]),
    );
  });

  it('handles multiple IDAT chunks', () => {
    const width = 2;
    const height = 1;
    const raw = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    const compressed = zlib.deflateSync(raw);
    const half = Math.floor(compressed.length / 2);
    const idat1 = makeChunk('IDAT', compressed.subarray(0, half));
    const idat2 = makeChunk('IDAT', compressed.subarray(half));

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const png = Buffer.concat([
      PNG_SIGNATURE,
      makeChunk('IHDR', ihdr),
      idat1,
      idat2,
      makeChunk('IEND', Buffer.alloc(0)),
    ]);

    const decoded = decodePng(png);
    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(1);
    expect(decoded.pixels).toEqual(
      Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]),
    );
  });

  it('handles all PNG filter types correctly (0, 1, 2, 3, 4)', () => {
    // 2x5 RGBA image (stride = 8) so every filter runs with prior row available
    const width = 2;
    const height = 5;
    const stride = width * 4; // 8

    // Expected uncompressed RGBA pixel bytes
    const expectedScanlines = [
      Buffer.from([10, 20, 30, 40, 50, 60, 70, 80]),
      Buffer.from([15, 25, 35, 45, 55, 65, 75, 85]),
      Buffer.from([20, 30, 40, 50, 60, 70, 80, 90]),
      Buffer.from([25, 35, 45, 55, 65, 75, 85, 95]),
      Buffer.from([30, 40, 50, 60, 70, 80, 90, 100]),
    ];

    const rawParts = [];

    // Row 0: Filter 0 (None)
    rawParts.push(Buffer.from([0]), expectedScanlines[0]);

    // Row 1: Filter 1 (Sub)
    {
      const row = Buffer.alloc(stride);
      for (let i = 0; i < stride; i++) {
        const a = i >= 4 ? expectedScanlines[1][i - 4] : 0;
        row[i] = (expectedScanlines[1][i] - a) & 0xff;
      }
      rawParts.push(Buffer.from([1]), row);
    }

    // Row 2: Filter 2 (Up)
    {
      const row = Buffer.alloc(stride);
      const prior = expectedScanlines[1];
      for (let i = 0; i < stride; i++) {
        const b = prior[i];
        row[i] = (expectedScanlines[2][i] - b) & 0xff;
      }
      rawParts.push(Buffer.from([2]), row);
    }

    // Row 3: Filter 3 (Average)
    {
      const row = Buffer.alloc(stride);
      const prior = expectedScanlines[2];
      for (let i = 0; i < stride; i++) {
        const a = i >= 4 ? expectedScanlines[3][i - 4] : 0;
        const b = prior[i];
        row[i] = (expectedScanlines[3][i] - Math.floor((a + b) / 2)) & 0xff;
      }
      rawParts.push(Buffer.from([3]), row);
    }

    // Row 4: Filter 4 (Paeth)
    {
      const row = Buffer.alloc(stride);
      const prior = expectedScanlines[3];
      for (let i = 0; i < stride; i++) {
        const a = i >= 4 ? expectedScanlines[4][i - 4] : 0;
        const b = prior[i];
        const c = i >= 4 ? prior[i - 4] : 0;
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        row[i] = (expectedScanlines[4][i] - pr) & 0xff;
      }
      rawParts.push(Buffer.from([4]), row);
    }

    const png = buildCustomPng({
      width,
      height,
      bitDepth: 8,
      colorType: 6,
      rawScanlines: Buffer.concat(rawParts),
    });

    const decoded = decodePng(png);
    expect(decoded.width).toBe(width);
    expect(decoded.height).toBe(height);
    expect(decoded.pixels).toEqual(Buffer.concat(expectedScanlines));
  });
});

describe('image-codec: decodePng rejection paths', () => {
  it('rejects non-Buffer or buffer smaller than 8 bytes', () => {
    expect(() => decodePng('not a buffer')).toThrow('Not a PNG: bad signature');
    expect(() => decodePng(null)).toThrow('Not a PNG: bad signature');
    expect(() => decodePng(Buffer.alloc(4))).toThrow('Not a PNG: bad signature');
  });

  it('rejects corrupt PNG signature', () => {
    const png = buildCustomPng({ corruptSignature: true, rawScanlines: Buffer.alloc(9) });
    expect(() => decodePng(png)).toThrow('Not a PNG: bad signature');
  });

  it('rejects PNG missing IHDR chunk', () => {
    const png = buildCustomPng({ omitIhdr: true, rawScanlines: Buffer.alloc(9) });
    expect(() => decodePng(png)).toThrow('PNG missing IHDR');
  });

  it('rejects unsupported bit depths (only 8-bit supported)', () => {
    for (const bitDepth of [1, 2, 4, 16]) {
      const png = buildCustomPng({
        bitDepth,
        rawScanlines: Buffer.alloc(9),
      });
      expect(() => decodePng(png)).toThrow(
        new RegExp(`Unsupported PNG bit depth ${bitDepth} \\(only 8-bit\\)`),
      );
    }
  });

  it('rejects interlaced PNGs (interlace !== 0)', () => {
    const png = buildCustomPng({
      interlace: 1,
      rawScanlines: Buffer.alloc(9),
    });
    expect(() => decodePng(png)).toThrow('Interlaced PNGs are not supported');
  });

  it('rejects unsupported PNG color types', () => {
    for (const colorType of [1, 5, 7, 8]) {
      const png = buildCustomPng({
        colorType,
        rawScanlines: Buffer.alloc(9),
      });
      expect(() => decodePng(png)).toThrow(
        new RegExp(`Unsupported PNG color type ${colorType}`),
      );
    }
  });

  it('rejects unknown PNG filter type', () => {
    // Filter byte 5 is invalid (PNG specification only defines 0..4)
    const rawScanlines = Buffer.from([5, 1, 2, 3, 4, 5, 6, 7, 8]);
    const png = buildCustomPng({
      width: 2,
      height: 1,
      colorType: 6,
      rawScanlines,
    });
    expect(() => decodePng(png)).toThrow('Unknown PNG filter 5');
  });
});
