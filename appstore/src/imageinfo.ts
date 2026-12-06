import { inflateSync } from 'node:zlib';

export interface ImageInfo {
  format: 'png' | 'jpeg';
  width: number;
  height: number;
  /** True when at least one pixel is not fully opaque (an all-opaque RGBA PNG is false). */
  hasAlpha: boolean;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * Decodes the image data of a non-interlaced 8/16-bit gray+alpha or RGBA PNG; true if any alpha < max.
 * Undefined when the image data is corrupt.
 */
function pngHasTransparentPixel(
  idat: Buffer,
  width: number,
  height: number,
  colorType: number,
  bitDepth: number,
): boolean | undefined {
  const channels = colorType === 6 ? 4 : 2;
  const bytesPerSample = bitDepth / 8;
  const bpp = channels * bytesPerSample;
  const stride = width * bpp;
  let raw: Buffer;
  try {
    raw = inflateSync(idat);
  } catch {
    return undefined;
  }
  if (raw.length < height * (stride + 1)) return undefined;
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    const filter = raw[start]!;
    const line = Buffer.from(raw.subarray(start + 1, start + 1 + stride));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp]! : 0;
      const b = prev[i]!;
      const c = i >= bpp ? prev[i - bpp]! : 0;
      const x = line[i]!;
      switch (filter) {
        case 0: break;
        case 1: line[i] = (x + a) & 0xff; break;
        case 2: line[i] = (x + b) & 0xff; break;
        case 3: line[i] = (x + ((a + b) >> 1)) & 0xff; break;
        case 4: line[i] = (x + paeth(a, b, c)) & 0xff; break;
        default: return undefined;
      }
    }
    for (let px = 0; px < width; px++) {
      const alphaOffset = px * bpp + (channels - 1) * bytesPerSample;
      for (let k = 0; k < bytesPerSample; k++) {
        if (line[alphaOffset + k] !== 0xff) return true;
      }
    }
    prev = line;
  }
  return false;
}

function inspectPng(buf: Buffer): ImageInfo | undefined {
  if (buf.length < 33 || buf.subarray(16 - 4, 16).toString('latin1') !== 'IHDR') return undefined;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const bitDepth = buf[24]!;
  const colorType = buf[25]!;
  const interlaced = buf[28] !== 0;
  let hasTrns = false;
  const idat: Buffer[] = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString('latin1');
    if (type === 'tRNS') hasTrns = true;
    if (type === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len));
    if (type === 'IEND') break;
    off += 12 + len;
  }
  let hasAlpha = hasTrns;
  if (!hasAlpha && (colorType === 4 || colorType === 6)) {
    // Interlaced or unexpected depth: assume transparency rather than decode Adam7.
    if (interlaced || (bitDepth !== 8 && bitDepth !== 16)) {
      hasAlpha = true;
    } else {
      const transparent = pngHasTransparentPixel(Buffer.concat(idat), width, height, colorType, bitDepth);
      if (transparent === undefined) return undefined;
      hasAlpha = transparent;
    }
  }
  return { format: 'png', width, height, hasAlpha };
}

function inspectJpeg(buf: Buffer): ImageInfo | undefined {
  let off = 2;
  while (off + 4 <= buf.length) {
    if (buf[off] !== 0xff) return undefined;
    const marker = buf[off + 1]!;
    if (marker === 0xff) {
      off += 1;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      off += 2;
      continue;
    }
    const len = buf.readUInt16BE(off + 2);
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (off + 9 > buf.length) return undefined;
      return { format: 'jpeg', height: buf.readUInt16BE(off + 5), width: buf.readUInt16BE(off + 7), hasAlpha: false };
    }
    off += 2 + len;
  }
  return undefined;
}

/** Reads format, size and alpha from a PNG or JPEG header; undefined for anything else or a truncated file. */
export function inspectImage(buf: Buffer): ImageInfo | undefined {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) return inspectPng(buf);
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) return inspectJpeg(buf);
  return undefined;
}
