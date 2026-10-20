// PNG codec for show-my-work (P-006/P-020): zero-dependency decode/encode of
// the 8-bit non-interlaced PNG subset we produce and consume. Decoding
// supports grayscale (0), truecolor (2), palette (3), gray+alpha (4) and
// truecolor+alpha (6); everything is normalized to RGBA.

import zlib from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(buf) {
  return zlib.crc32(buf) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 8 + data.length);
  return out;
}

/**
 * Decode a PNG into { width, height, pixels } where pixels is RGBA.
 * Throws on non-PNG input, unsupported bit depths and interlacing.
 */
export function decodePng(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Not a PNG: bad signature');
  }

  let pos = 8;
  let ihdr = null;
  const idatParts = [];
  let plte = null;
  let trns = null;

  while (pos + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(pos);
    const type = buffer.toString('ascii', pos + 4, pos + 8);
    const data = buffer.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') ihdr = data;
    else if (type === 'IDAT') idatParts.push(data);
    else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IEND') break;
    pos += 12 + length;
  }

  if (!ihdr) throw new Error('PNG missing IHDR');

  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const bitDepth = ihdr[8];
  const colorType = ihdr[9];
  const interlace = ihdr[12];

  if (bitDepth !== 8) throw new Error(`Unsupported PNG bit depth ${bitDepth} (only 8-bit)`);
  if (interlace !== 0) throw new Error('Interlaced PNGs are not supported');

  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`Unsupported PNG color type ${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idatParts));
  const stride = width * channels;
  const pixels = Buffer.alloc(width * height * 4);

  // Undo per-scanline filters.
  const scanlines = Buffer.alloc(stride * height);
  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[src++];
    const line = raw.subarray(src, src + stride);
    src += stride;
    const out = scanlines.subarray(y * stride, (y + 1) * stride);
    const prior = y > 0 ? scanlines.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? out[i - channels] : 0;
      const b = prior ? prior[i] : 0;
      const c = i >= channels && prior ? prior[i - channels] : 0;
      let value = line[i];
      switch (filter) {
        case 0: break;
        case 1: value += a; break;
        case 2: value += b; break;
        case 3: value += Math.floor((a + b) / 2); break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          break;
        }
        default: throw new Error(`Unknown PNG filter ${filter}`);
      }
      out[i] = value & 0xff;
    }
  }

  // Normalize every supported color type to RGBA.
  for (let i = 0; i < width * height; i++) {
    const s = i * channels;
    const d = i * 4;
    if (colorType === 0) {
      const g = scanlines[s];
      pixels[d] = g; pixels[d + 1] = g; pixels[d + 2] = g; pixels[d + 3] = 255;
    } else if (colorType === 2) {
      pixels[d] = scanlines[s]; pixels[d + 1] = scanlines[s + 1]; pixels[d + 2] = scanlines[s + 2]; pixels[d + 3] = 255;
    } else if (colorType === 3) {
      const idx = scanlines[s];
      pixels[d] = plte[idx * 3];
      pixels[d + 1] = plte[idx * 3 + 1];
      pixels[d + 2] = plte[idx * 3 + 2];
      pixels[d + 3] = trns && idx < trns.length ? trns[idx] : 255;
    } else if (colorType === 4) {
      const g = scanlines[s];
      pixels[d] = g; pixels[d + 1] = g; pixels[d + 2] = g; pixels[d + 3] = scanlines[s + 1];
    } else {
      pixels[d] = scanlines[s]; pixels[d + 1] = scanlines[s + 1];
      pixels[d + 2] = scanlines[s + 2]; pixels[d + 3] = scanlines[s + 3];
    }
  }

  return { width, height, pixels };
}

/**
 * Encode RGBA pixels (w×h) as an 8-bit truecolor+alpha PNG.
 * filter: 0..4 selects the per-scanline filter (default 0 for determinism).
 */
export function encodePng(pixels, width, height, { filter = 0 } = {}) {
  if (!Buffer.isBuffer(pixels)) throw new Error('pixels must be a Buffer');
  if (pixels.length !== width * height * 4) {
    throw new Error(`Pixel buffer length ${pixels.length} does not match ${width}x${height} RGBA (${width * height * 4} bytes)`);
  }

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = filter;
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // RGBA
  ihdr[10] = 0;  // compression
  ihdr[11] = 0;  // filter method
  ihdr[12] = 0;  // interlace

  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export default { decodePng, encodePng };
