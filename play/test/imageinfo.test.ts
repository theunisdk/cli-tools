import { describe, expect, it } from 'vitest';
import { inspectImage } from '../src/imageinfo';
import { deflateSync, inflateSync } from 'node:zlib';
import { crc32, jpeg, png, PNG_CHANNELS, withIdat, withoutChunk, withoutIdat, type PngColorType, type PngOptions } from './helpers/images';

describe('test PNG encoder', () => {
  it('computes the standard CRC-32 check value', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
  });
});

describe('inspectImage', () => {
  it('reads PNG size and reports an RGB PNG as opaque', () => {
    expect(inspectImage(png({ width: 7, height: 3 }))).toEqual({ format: 'png', width: 7, height: 3, hasAlpha: false });
  });

  it('reports an all-opaque RGBA PNG as opaque', () => {
    expect(inspectImage(png({ width: 4, height: 4, colorType: 6 }))?.hasAlpha).toBe(false);
  });

  it('reports an RGBA PNG with one transparent pixel as having alpha', () => {
    expect(inspectImage(png({ width: 4, height: 4, colorType: 6, transparentPixel: true }))?.hasAlpha).toBe(true);
  });

  it('reads JPEG size from the SOF0 header', () => {
    expect(inspectImage(jpeg({ width: 1080, height: 1920 }))).toEqual({
      format: 'jpeg',
      width: 1080,
      height: 1920,
      hasAlpha: false,
    });
  });

  it('returns undefined for non-image bytes', () => {
    expect(inspectImage(Buffer.from('not an image at all'))).toBeUndefined();
  });

  it('returns undefined for a JPEG with no SOF marker', () => {
    expect(inspectImage(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))).toBeUndefined();
  });
});

const VALID: [PngColorType, (1 | 2 | 4 | 8 | 16)[]][] = [
  [0, [1, 2, 4, 8, 16]],
  [2, [8, 16]],
  [3, [1, 2, 4, 8]],
  [4, [8, 16]],
  [6, [8, 16]],
];
const COMBOS = VALID.flatMap(([colorType, depths]) => depths.map((bitDepth) => ({ colorType, bitDepth })));
const SIZES = [
  { width: 5, height: 3 },
  { width: 1, height: 1 },
  { width: 3, height: 6 },
  { width: 13, height: 9 },
];

describe('inspectImage reads every PNG colour type and bit depth', () => {
  for (const { colorType, bitDepth } of COMBOS) {
    for (const interlace of [false, true]) {
      const label = `colorType ${colorType}, ${bitDepth}-bit${interlace ? ', interlaced' : ''}`;
      it(`${label}: reads size and reports opaque`, () => {
        for (const size of SIZES) {
          const opts = { ...size, colorType, bitDepth, interlace, gradient: true };
          expect(inspectImage(png(opts)), JSON.stringify(size)).toEqual({ format: 'png', ...size, hasAlpha: false });
        }
      });
    }
  }

  for (const colorType of [4, 6] as const) {
    for (const bitDepth of [8, 16] as const) {
      for (const interlace of [false, true]) {
        it(`colorType ${colorType}, ${bitDepth}-bit${interlace ? ', interlaced' : ''}: one transparent pixel is alpha`, () => {
          for (const size of SIZES) {
            const opts = { ...size, colorType, bitDepth, interlace, transparentPixel: true };
            expect(inspectImage(png(opts))?.hasAlpha, JSON.stringify(size)).toBe(true);
          }
        });
      }
    }
  }
});

describe('inspectImage unfilters every row filter', () => {
  for (const filter of [1, 2, 3, 4] as const) {
    for (const { colorType, bitDepth } of COMBOS) {
      for (const interlace of [false, true]) {
        it(`filter ${filter}, colorType ${colorType}, ${bitDepth}-bit${interlace ? ', interlaced' : ''}`, () => {
          const base = { width: 11, height: 7, colorType, bitDepth, interlace, filter, gradient: true };
          const alpha = colorType === 4 || colorType === 6;
          expect(inspectImage(png(base))).toEqual({ format: 'png', width: 11, height: 7, hasAlpha: false });
          if (alpha) expect(inspectImage(png({ ...base, transparentPixel: true }))?.hasAlpha).toBe(true);
        });
      }
    }
  }
});

describe('inspectImage returns undefined for a corrupt PNG of any colour type', () => {
  /** A PNG whose raw (pre-deflate) image data is replaced by the given bytes. */
  const idatOf = (buf: Buffer, raw: Buffer) => withIdat(buf, deflateSync(raw));
  const rawOf = (opts: PngOptions) => {
    const buf = png(opts);
    const at = buf.indexOf('IDAT');
    return inflateSync(buf.subarray(at + 4, at + 4 + buf.readUInt32BE(at - 4)));
  };

  for (const { colorType, bitDepth } of COMBOS) {
    for (const interlace of [false, true]) {
      const label = `colorType ${colorType}, ${bitDepth}-bit${interlace ? ', interlaced' : ''}`;
      const opts = { width: 13, height: 9, colorType, bitDepth, interlace };

      it(`${label}: truncated IDAT (inflate fails)`, () => {
        const good = png(opts);
        const at = good.indexOf('IDAT');
        const payload = good.subarray(at + 4, at + 4 + good.readUInt32BE(at - 4));
        expect(inspectImage(withIdat(good, payload.subarray(0, payload.length - 6)))).toBeUndefined();
      });

      it(`${label}: image data one byte short`, () => {
        const raw = rawOf(opts);
        expect(inspectImage(idatOf(png(opts), raw.subarray(0, raw.length - 1)))).toBeUndefined();
      });

      it(`${label}: bad filter byte on the last row`, () => {
        const variants: PngOptions[] = colorType === 4 || colorType === 6 ? [opts, { ...opts, transparentPixel: true }] : [opts];
        for (const v of variants) {
          // The last row of the image (or of Adam7 pass 7) spans the full width.
          const raw = Buffer.from(rawOf(v));
          raw[raw.length - 1 - Math.ceil((13 * PNG_CHANNELS[colorType] * bitDepth) / 8)] = 5;
          expect(inspectImage(idatOf(png(v), raw)), JSON.stringify(v)).toBeUndefined();
        }
      });
    }
  }

  it('after a transparent pixel, later rows still need valid filter bytes but are not otherwise read', () => {
    for (const interlace of [false, true]) {
      const opts = { width: 13, height: 9, colorType: 6 as const, bitDepth: 8 as const, interlace, transparentPixel: true };
      const stride = 13 * 4;
      const raw = Buffer.from(rawOf(opts));
      // The last row's pixels become noise under filter 4; still alpha, still readable.
      raw[raw.length - 1 - stride] = 4;
      raw.fill(0x5a, raw.length - stride);
      expect(inspectImage(idatOf(png(opts), raw))?.hasAlpha, `interlace ${interlace}`).toBe(true);
    }
  });

  it('an opaque RGBA PNG is read to its last pixel: transparency there alone is found', () => {
    for (const interlace of [false, true]) {
      const opts = { width: 13, height: 9, colorType: 6 as const, bitDepth: 8 as const, interlace };
      const raw = Buffer.from(rawOf(opts));
      raw[raw.length - 1] = 0;
      expect(inspectImage(idatOf(png(opts), raw))?.hasAlpha, `interlace ${interlace}`).toBe(true);
    }
  });

  it('a palette PNG with no PLTE chunk is unreadable', () => {
    const good = png({ width: 4, height: 4, colorType: 3, bitDepth: 8 });
    expect(inspectImage(good)).toBeDefined();
    expect(inspectImage(withoutChunk(good, 'PLTE'))).toBeUndefined();
  });

  it('image data that inflates far past what the header needs is unreadable, without inflating it all', () => {
    const header = png({ width: 4, height: 4 });
    const needed = 4 * (4 * 3 + 1);
    expect(inspectImage(withIdat(header, deflateSync(Buffer.alloc(needed + 1024))))).toBeDefined();
    expect(inspectImage(withIdat(header, deflateSync(Buffer.alloc(needed + 16 * 1024 * 1024))))).toBeUndefined();
  });

  it('a PNG with no IDAT chunk is unreadable, not opaque', () => {
    expect(inspectImage(withoutIdat(png({ width: 4, height: 4 })))).toBeUndefined();
    expect(inspectImage(withoutIdat(png({ width: 4, height: 4, colorType: 6 })))).toBeUndefined();
  });

  it('an invalid colour type / bit depth combination is unreadable', () => {
    const withHeader = (buf: Buffer, bitDepth: number, colorType: number) => {
      const out = Buffer.from(buf);
      out[24] = bitDepth;
      out[25] = colorType;
      return out;
    };
    const good = png({ width: 4, height: 4 });
    for (const [bitDepth, colorType] of [[4, 2], [16, 3], [2, 4], [4, 6], [8, 1], [8, 5], [8, 7], [3, 0], [32, 0]]) {
      expect(inspectImage(withHeader(good, bitDepth!, colorType!)), `${bitDepth}/${colorType}`).toBeUndefined();
    }
  });

  it('a zero width or height, or an unknown interlace method, is unreadable', () => {
    const good = png({ width: 4, height: 4 });
    const patch = (at: number, value: number) => {
      const out = Buffer.from(good);
      out.writeUInt32BE(value, at);
      return out;
    };
    expect(inspectImage(patch(16, 0))).toBeUndefined();
    expect(inspectImage(patch(20, 0))).toBeUndefined();
    const interlace2 = Buffer.from(good);
    interlace2[28] = 2;
    expect(inspectImage(interlace2)).toBeUndefined();
  });
});
