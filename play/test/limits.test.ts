import { describe, expect, it } from 'vitest';
import type { ImageType, Listing } from '../src/api';
import { charCount, checkImages, checkListing, checkReleaseNotes } from '../src/limits';
import { sha256, type LocalImage } from '../src/metadata';
import { jpeg, png, shot } from './helpers/images';

const EMOJI = '\u{1F600}';

const listing = (over: Partial<Listing>): Listing => ({
  language: 'en-US',
  title: 'Title',
  shortDescription: 'Short',
  fullDescription: 'Full',
  ...over,
});

const local = (data: Buffer, name = 'img.jpg'): LocalImage => ({
  path: `/m/en-US/images/${name}`,
  data,
  sha256: sha256(data),
  mimeType: name.endsWith('.png') ? 'image/png' : 'image/jpeg',
});

const check = (type: ImageType, ...data: Buffer[]) => checkImages('en-US', type, data.map((d) => local(d)));
const screenshot = (width: number, height: number, minBytes = 0) => jpeg({ width, height, minBytes });

describe('charCount', () => {
  it('counts an emoji as one code point', () => {
    expect(EMOJI.length).toBe(2);
    expect(charCount(`ab${EMOJI}`)).toBe(3);
  });
});

describe('checkListing', () => {
  it.each([
    ['title', 30],
    ['shortDescription', 80],
    ['fullDescription', 4000],
  ] as const)('%s of %i chars is accepted', (field, max) => {
    expect(checkListing(listing({ [field]: 'x'.repeat(max) }))).toEqual([]);
  });

  it.each([
    ['title', 31, 30],
    ['shortDescription', 81, 80],
    ['fullDescription', 4001, 4000],
  ] as const)('%s of %i chars is rejected', (field, len, max) => {
    expect(checkListing(listing({ [field]: 'x'.repeat(len) }))).toEqual([`en-US: ${field} is ${len} chars (max ${max})`]);
  });

  it('a 30-code-point title ending in an emoji (31 UTF-16 units) is accepted', () => {
    expect(checkListing(listing({ title: `${'x'.repeat(29)}${EMOJI}` }))).toEqual([]);
  });

  it('a 31-code-point title ending in an emoji is rejected', () => {
    expect(checkListing(listing({ title: `${'x'.repeat(30)}${EMOJI}` }))).toHaveLength(1);
  });

  it('a whitespace-only field is rejected as empty', () => {
    expect(checkListing(listing({ shortDescription: '  ' }))).toEqual(['en-US: shortDescription is empty']);
  });
});

describe('checkReleaseNotes', () => {
  it('500 chars is accepted', () => {
    expect(checkReleaseNotes('en-US', 'x'.repeat(500), 'f')).toEqual([]);
  });

  it('501 chars is rejected', () => {
    expect(checkReleaseNotes('en-US', 'x'.repeat(501), 'f')).toEqual(['en-US: release notes are 501 chars (max 500) (f)']);
  });

  it('500 code points including an emoji is accepted', () => {
    expect(checkReleaseNotes('en-US', `${'x'.repeat(499)}${EMOJI}`, 'f')).toEqual([]);
  });

  it('empty notes are rejected', () => {
    expect(checkReleaseNotes('en-US', ' \n', 'f')).toEqual(['en-US: release notes are empty (f)']);
  });
});

describe('checkImages: screenshot counts', () => {
  const n = (count: number) => Array.from({ length: count }, (_, i) => shot(String(i)));

  it.each([1, 9])('%i phone screenshots are rejected', (count) => {
    expect(check('phoneScreenshots', ...n(count))).toEqual([`en-US/phoneScreenshots: ${count} screenshots (need 2-8)`]);
  });

  it.each([2, 8])('%i phone screenshots are accepted', (count) => {
    expect(check('phoneScreenshots', ...n(count))).toEqual([]);
  });

  it('one tablet screenshot is accepted', () => {
    expect(check('sevenInchScreenshots', ...n(1))).toEqual([]);
  });
});

describe('checkImages: screenshot size', () => {
  it('a 319px side is rejected', () => {
    expect(check('sevenInchScreenshots', screenshot(319, 700))).toEqual([
      '/m/en-US/images/img.jpg: 319x700 (sides must be 320-3840px)',
    ]);
  });

  it('a 3841px side is rejected', () => {
    expect(check('sevenInchScreenshots', screenshot(1700, 3841))).toEqual([
      '/m/en-US/images/img.jpg: 1700x3841 (sides must be 320-3840px)',
    ]);
  });

  it('320px and 3840px sides are accepted', () => {
    expect(check('sevenInchScreenshots', screenshot(320, 700), screenshot(1700, 3840))).toEqual([]);
  });

  it('a long side more than 2.3x the short side is rejected', () => {
    expect(check('sevenInchScreenshots', screenshot(320, 737))).toEqual([
      '/m/en-US/images/img.jpg: 320x737 (long side may be at most 2.3x the short side)',
    ]);
  });

  it('a ratio of exactly 2.3 is accepted', () => {
    expect(check('sevenInchScreenshots', screenshot(320, 736))).toEqual([]);
  });

  it('a file over 8MB is rejected', () => {
    expect(check('sevenInchScreenshots', screenshot(1080, 1920, 8 * 1024 * 1024 + 1))).toEqual([
      `/m/en-US/images/img.jpg: ${8 * 1024 * 1024 + 1} bytes (max 8MB)`,
    ]);
  });

  it('a file of exactly 8MB is accepted', () => {
    expect(check('sevenInchScreenshots', screenshot(1080, 1920, 8 * 1024 * 1024))).toEqual([]);
  });

  it('a file that is not a PNG or JPEG is rejected', () => {
    expect(check('sevenInchScreenshots', Buffer.from('GIF89a....'))).toEqual(['/m/en-US/images/img.jpg: not a readable PNG or JPEG']);
  });
});

describe('checkImages: feature graphic', () => {
  it('a 1024x500 RGB PNG is accepted', () => {
    expect(check('featureGraphic', png({ width: 1024, height: 500 }))).toEqual([]);
  });

  it('a size other than 1024x500 is rejected', () => {
    expect(check('featureGraphic', jpeg({ width: 1024, height: 501 }))).toEqual([
      '/m/en-US/images/img.jpg: 1024x501 (must be 1024x500)',
    ]);
  });

  it('an all-opaque RGBA PNG is accepted', () => {
    expect(check('featureGraphic', png({ width: 1024, height: 500, colorType: 6 }))).toEqual([]);
  });

  it('an RGBA PNG with one transparent pixel is rejected', () => {
    expect(check('featureGraphic', png({ width: 1024, height: 500, colorType: 6, transparentPixel: true }))).toEqual([
      '/m/en-US/images/img.jpg: has transparent pixels (feature graphic must be opaque)',
    ]);
  });
});

describe('checkImages: icon', () => {
  it('512x512 is accepted', () => {
    expect(check('icon', png({ width: 512, height: 512 }))).toEqual([]);
  });

  it('anything other than 512x512 is rejected', () => {
    expect(check('icon', png({ width: 512, height: 511 }))).toEqual(['/m/en-US/images/img.jpg: 512x511 (must be 512x512)']);
  });
});
