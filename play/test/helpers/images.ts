import { deflateSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeAndData = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData));
  return Buffer.concat([len, typeAndData, crc]);
}

export type PngColorType = 0 | 2 | 3 | 4 | 6;

export interface PngOptions {
  width: number;
  height: number;
  /** 0 = gray, 2 = RGB, 3 = palette, 4 = gray+alpha, 6 = RGBA. Default 2. */
  colorType?: PngColorType;
  /** Bits per sample (palette: per index). Default 8. */
  bitDepth?: 1 | 2 | 4 | 8 | 16;
  /** Adam7-interlace the image data. */
  interlace?: boolean;
  /** Filter type applied to every row. Default 0. */
  filter?: 0 | 1 | 2 | 3 | 4;
  /** Alpha types only: make pixel (0,0) fully transparent. */
  transparentPixel?: boolean;
  /** Fill byte for the colour channels; vary it to get different bytes for the same size. */
  shade?: number;
  /** Vary the colour channels by position, so row filters have real work to do. */
  gradient?: boolean;
}

export const PNG_CHANNELS: Record<PngColorType, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

export const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Packs one row of samples big-endian (sub-byte depths MSB first), then prefixes the filtered row with its filter byte. */
function encodeRows(rows: number[][], bitDepth: number, bpp: number, filter: number): Buffer {
  const out: Buffer[] = [];
  let prev: Buffer | undefined;
  for (const samples of rows) {
    const line = Buffer.alloc(Math.ceil((samples.length * bitDepth) / 8));
    samples.forEach((v, i) => {
      if (bitDepth === 16) line.writeUInt16BE(v, i * 2);
      else if (bitDepth === 8) line[i] = v;
      else line[(i * bitDepth) >> 3]! |= v << (8 - bitDepth - ((i * bitDepth) & 7));
    });
    prev ??= Buffer.alloc(line.length);
    const filtered = Buffer.alloc(line.length + 1);
    filtered[0] = filter;
    for (let i = 0; i < line.length; i++) {
      const a = i >= bpp ? line[i - bpp]! : 0;
      const b = prev[i]!;
      const c = i >= bpp ? prev[i - bpp]! : 0;
      const pred = [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter]!;
      filtered[i + 1] = (line[i]! - pred) & 0xff;
    }
    out.push(filtered);
    prev = line;
  }
  return Buffer.concat(out);
}

/** A real PNG; defaults to non-interlaced 8-bit RGB with filter 0 on every row. */
export function png({
  width,
  height,
  colorType = 2,
  bitDepth = 8,
  interlace = false,
  filter = 0,
  transparentPixel = false,
  shade = 0x80,
  gradient = false,
}: PngOptions): Buffer {
  const channels = PNG_CHANNELS[colorType];
  const hasAlphaChannel = colorType === 4 || colorType === 6;
  const max = 2 ** bitDepth - 1;
  const fill = (v: number) => (bitDepth === 16 ? ((v & 0xff) << 8) | (v & 0xff) : v & max);
  const pixel = (x: number, y: number): number[] => {
    const colour = fill(gradient ? shade + x * 7 + y * 13 : shade);
    const s = Array<number>(channels).fill(colour);
    if (hasAlphaChannel) s[channels - 1] = transparentPixel && x === 0 && y === 0 ? 0 : max;
    return s;
  };
  const bpp = Math.max(1, Math.ceil((channels * bitDepth) / 8));
  const passes = interlace ? ADAM7 : ([[0, 0, 1, 1]] as const);
  const data = passes.map(([x0, y0, dx, dy]) => {
    const rows: number[][] = [];
    for (let y = y0; y < height; y += dy) {
      const row: number[] = [];
      for (let x = x0; x < width; x += dx) row.push(...pixel(x, y));
      if (row.length > 0) rows.push(row);
    }
    return encodeRows(rows, bitDepth, bpp, filter);
  });

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = interlace ? 1 : 0;
  const plte = Buffer.alloc(3 * 2 ** Math.min(bitDepth, 8), 0x40);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    ...(colorType === 3 ? [chunk('PLTE', plte)] : []),
    chunk('IDAT', deflateSync(Buffer.concat(data))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Replaces the payload of a PNG's (single) IDAT chunk, fixing up its length and CRC. */
export function withIdat(buf: Buffer, payload: Buffer): Buffer {
  const at = buf.indexOf('IDAT') - 4;
  const len = buf.readUInt32BE(at);
  return Buffer.concat([buf.subarray(0, at), chunk('IDAT', payload), buf.subarray(at + 12 + len)]);
}

/** Drops a PNG's first chunk of `type`. */
export function withoutChunk(buf: Buffer, type: string): Buffer {
  const at = buf.indexOf(type) - 4;
  return Buffer.concat([buf.subarray(0, at), buf.subarray(at + 12 + buf.readUInt32BE(at))]);
}

export const withoutIdat = (buf: Buffer): Buffer => withoutChunk(buf, 'IDAT');

export interface JpegOptions {
  width: number;
  height: number;
  /** Bytes appended after EOI so equal-sized images differ. */
  tag?: string;
  /** Pad the file to at least this many bytes. */
  minBytes?: number;
}

/** SOI, SOF0 with the given size, EOI: enough for a header-only reader. */
export function jpeg({ width, height, tag = '', minBytes = 0 }: JpegOptions): Buffer {
  const sof = Buffer.alloc(19);
  sof[0] = 0xff;
  sof[1] = 0xc0;
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = 3;
  for (let i = 0; i < 3; i++) {
    sof[10 + i * 3] = i + 1;
    sof[11 + i * 3] = 0x11;
    sof[12 + i * 3] = 0;
  }
  const body = Buffer.concat([Buffer.from([0xff, 0xd8]), sof, Buffer.from([0xff, 0xd9]), Buffer.from(tag)]);
  return body.length >= minBytes ? body : Buffer.concat([body, Buffer.alloc(minBytes - body.length)]);
}

/** A valid phone screenshot (1080x1920 JPEG header), distinguished by tag. */
export const shot = (tag: string) => jpeg({ width: 1080, height: 1920, tag });
