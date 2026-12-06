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

/** Samples per pixel, and the bit depths the PNG spec allows, per colour type. */
const PNG_CHANNELS: Partial<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const PNG_DEPTHS: Partial<Record<number, number[]>> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };

/** Adam7 passes as [x0, y0, xStep, yStep]. */
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const;
const NO_INTERLACE = [[0, 0, 1, 1]] as const;

/** Trailing bytes after the image data that are tolerated; anything past this is a corrupt or hostile file. */
const INFLATE_SLACK = 64 * 1024;

interface PngLayout {
  /** Width and height of each sub-image: one, or the 7 Adam7 passes (empty ones have no bytes). */
  passes: { w: number; h: number }[];
  channels: number;
  bitDepth: number;
  /** Inflated bytes the image data must hold: every row's filter byte plus its pixels. */
  needed: number;
}

function pngLayout(width: number, height: number, channels: number, bitDepth: number, interlaced: boolean): PngLayout {
  const passes = (interlaced ? ADAM7 : NO_INTERLACE).map(([x0, y0, dx, dy]) => ({
    w: width > x0 ? Math.ceil((width - x0) / dx) : 0,
    h: height > y0 ? Math.ceil((height - y0) / dy) : 0,
  }));
  const needed = passes.reduce((n, { w, h }) => (w && h ? n + h * (strideOf(w, channels * bitDepth) + 1) : n), 0);
  return { passes, channels, bitDepth, needed };
}

function strideOf(w: number, bitsPerPixel: number): number {
  return Math.ceil((w * bitsPerPixel) / 8);
}

/**
 * Walks every row of inflated PNG image data; undefined when the data is short or a filter byte is invalid.
 * With `alpha` (gray+alpha / RGBA) rows are unfiltered until an alpha sample below max turns up, and the
 * result says whether one did. Without `alpha` the result is false. Either way, every filter byte is checked.
 */
function walkPngRows(raw: Buffer, { passes, channels, bitDepth, needed }: PngLayout, alpha: boolean): boolean | undefined {
  if (raw.length < needed) return undefined;
  const bitsPerPixel = channels * bitDepth;
  const bpp = Math.ceil(bitsPerPixel / 8);
  const bytesPerSample = bitDepth / 8;
  let transparent = false;
  let start = 0;
  for (const { w, h } of passes) {
    if (w === 0 || h === 0) continue;
    const stride = strideOf(w, bitsPerPixel);
    let prev = Buffer.alloc(alpha ? stride : 0);
    for (let y = 0; y < h; y++, start += stride + 1) {
      const filter = raw[start]!;
      if (filter > 4) return undefined;
      if (!alpha || transparent) continue;
      const line = Buffer.from(raw.subarray(start + 1, start + 1 + stride));
      for (let i = 0; i < stride && filter !== 0; i++) {
        const a = i >= bpp ? line[i - bpp]! : 0;
        const b = prev[i]!;
        const c = i >= bpp ? prev[i - bpp]! : 0;
        const x = line[i]!;
        switch (filter) {
          case 1: line[i] = (x + a) & 0xff; break;
          case 2: line[i] = (x + b) & 0xff; break;
          case 3: line[i] = (x + ((a + b) >> 1)) & 0xff; break;
          case 4: line[i] = (x + paeth(a, b, c)) & 0xff; break;
        }
      }
      for (let px = 0; !transparent && px < w; px++) {
        const alphaOffset = px * bpp + (channels - 1) * bytesPerSample;
        for (let k = 0; k < bytesPerSample; k++) {
          if (line[alphaOffset + k] !== 0xff) transparent = true;
        }
      }
      prev = line;
    }
  }
  return transparent;
}

function inspectPng(buf: Buffer): ImageInfo | undefined {
  if (buf.length < 33 || buf.subarray(16 - 4, 16).toString('latin1') !== 'IHDR') return undefined;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const bitDepth = buf[24]!;
  const colorType = buf[25]!;
  const interlace = buf[28]!;
  const channels = PNG_CHANNELS[colorType];
  if (width === 0 || height === 0 || !channels || !PNG_DEPTHS[colorType]!.includes(bitDepth)) return undefined;
  if (buf[26] !== 0 || buf[27] !== 0 || interlace > 1) return undefined;
  let hasTrns = false;
  let hasPlte = false;
  const idat: Buffer[] = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString('latin1');
    if (type === 'tRNS') hasTrns = true;
    if (type === 'PLTE') hasPlte = true;
    if (type === 'IDAT') idat.push(buf.subarray(off + 8, off + 8 + len));
    if (type === 'IEND') break;
    off += 12 + len;
  }
  if (idat.length === 0 || (colorType === 3 && !hasPlte)) return undefined;
  const layout = pngLayout(width, height, channels, bitDepth, interlace === 1);
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idat), { maxOutputLength: layout.needed + INFLATE_SLACK });
  } catch {
    return undefined;
  }
  const transparent = walkPngRows(raw, layout, colorType === 4 || colorType === 6);
  if (transparent === undefined) return undefined;
  return { format: 'png', width, height, hasAlpha: hasTrns || transparent };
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

/**
 * Reads format, size and alpha from a PNG or JPEG; undefined for anything else, a truncated file, or a PNG
 * whose image data does not fully decode.
 */
export function inspectImage(buf: Buffer): ImageInfo | undefined {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) return inspectPng(buf);
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) return inspectJpeg(buf);
  return undefined;
}
