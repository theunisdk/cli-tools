import { describe, expect, it } from 'vitest';
import { inspectImage } from '../src/imageinfo';
import { crc32, jpeg, png } from './helpers/images';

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
