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

export interface PngOptions {
  width: number;
  height: number;
  /** 2 = RGB, 6 = RGBA. Default 2. */
  colorType?: 2 | 6;
  /** RGBA only: make pixel (0,0) fully transparent. */
  transparentPixel?: boolean;
  /** Fill byte for the colour channels; vary it to get different bytes for the same size. */
  shade?: number;
}

/** A real, non-interlaced 8-bit PNG (filter 0 on every row). */
export function png({ width, height, colorType = 2, transparentPixel = false, shade = 0x80 }: PngOptions): Buffer {
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const raw = Buffer.alloc(height * (stride + 1), shade & 0xff);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    if (colorType === 6) {
      for (let x = 0; x < width; x++) raw[rowStart + 1 + x * 4 + 3] = 0xff;
    }
  }
  if (colorType === 6 && transparentPixel) raw[1 + 3] = 0;

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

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
