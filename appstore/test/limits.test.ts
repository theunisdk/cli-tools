import { describe, expect, it } from 'vitest';
import type { ScreenshotGroup } from '../src/api';
import { AscCliError } from '../src/errors';
import { assertNoProblems, charCount, checkLocale, checkReleaseNotes, checkScreenshotSet, checkUrl, LIMITS } from '../src/limits';
import { type LocalImage, sha256 } from '../src/metadata';
import { IPAD_GROUP, IPHONE_GROUP } from './helpers/fakeAsc';
import { jpeg, png } from './helpers/images';

const EMOJI = '\u{1F600}';

function img(name: string, data: Buffer): LocalImage {
  return { path: `screenshots/en-US/G/${name}`, name, data, sha256: sha256(data), pulledFrom: [] };
}
const iphoneJpeg = (name = '01.jpg', minBytes = 0) => img(name, jpeg({ width: 1290, height: 2796, tag: name, minBytes }));

describe('charCount', () => {
  it('counts code points, so an emoji is 1', () => {
    expect(EMOJI.length).toBe(2);
    expect(charCount(EMOJI)).toBe(1);
    expect(charCount(`a${EMOJI}é`)).toBe(3);
  });
});

describe('checkLocale lengths', () => {
  const appInfoFields = ['name', 'subtitle'] as const;
  const versionFields = ['keywords', 'description', 'promotionalText', 'whatsNew'] as const;

  it.each(appInfoFields)('%s: max passes, max+1 fails (emoji counts 1)', (field) => {
    const max = LIMITS[field];
    expect(checkLocale({ locale: 'en-US', appInfo: { [field]: EMOJI.repeat(max) }, version: {} })).toEqual([]);
    expect(checkLocale({ locale: 'en-US', appInfo: { [field]: EMOJI.repeat(max + 1) }, version: {} })).toEqual([
      `en-US: ${field} is ${max + 1} chars (max ${max})`,
    ]);
  });

  it.each(versionFields)('%s: max passes, max+1 fails (emoji counts 1)', (field) => {
    const max = LIMITS[field];
    expect(checkLocale({ locale: 'de-DE', appInfo: {}, version: { [field]: EMOJI.repeat(max) } })).toEqual([]);
    expect(checkLocale({ locale: 'de-DE', appInfo: {}, version: { [field]: `${'x'.repeat(max)}${EMOJI}` } })).toEqual([
      `de-DE: ${field} is ${max + 1} chars (max ${max})`,
    ]);
  });

  it('the limits are the App Store ones', () => {
    expect(LIMITS).toEqual({ name: 30, subtitle: 30, keywords: 100, description: 4000, promotionalText: 170, whatsNew: 4000 });
  });

  it('unmanaged (undefined) and cleared ("") fields pass', () => {
    expect(checkLocale({ locale: 'en-US', appInfo: { subtitle: '', privacyPolicyUrl: '' }, version: { keywords: '', marketingUrl: '' } })).toEqual([]);
    expect(checkLocale({ locale: 'en-US', appInfo: {}, version: {} })).toEqual([]);
  });

  it('a name that is present but blank is a problem (a name cannot be cleared)', () => {
    expect(checkLocale({ locale: 'en-US', appInfo: { name: '' }, version: {} })).toEqual(['en-US: name is empty']);
    expect(checkLocale({ locale: 'en-US', appInfo: { name: '   ' }, version: {} })).toEqual(['en-US: name is empty']);
  });

  it('reports every problem at once', () => {
    expect(checkLocale({ locale: 'en-US', appInfo: { name: 'x'.repeat(31) }, version: { keywords: 'k'.repeat(101), supportUrl: 'nope' } })).toEqual([
      'en-US: name is 31 chars (max 30)',
      'en-US: keywords is 101 chars (max 100)',
      'en-US: supportUrl "nope" is not a URL',
    ]);
  });
});

describe('URL checks', () => {
  it('checkUrl accepts http and https', () => {
    expect(checkUrl('https://example.com/privacy')).toBeUndefined();
    expect(checkUrl('http://example.com')).toBeUndefined();
  });

  it('checkUrl rejects a non-URL, another scheme and surrounding whitespace', () => {
    expect(checkUrl('example.com')).toBe('is not a URL');
    expect(checkUrl('ftp://example.com')).toBe('must be an http(s) URL');
    expect(checkUrl('mailto:a@example.com')).toBe('must be an http(s) URL');
    expect(checkUrl(' https://example.com')).toBe('has leading or trailing whitespace');
    expect(checkUrl('https://example.com\t')).toBe('has leading or trailing whitespace');
  });

  it.each([
    ['privacyPolicyUrl', 'appInfo'],
    ['marketingUrl', 'version'],
    ['supportUrl', 'version'],
  ] as const)('checkLocale checks %s', (field, part) => {
    const meta = { locale: 'en-US', appInfo: {}, version: {}, [part]: { [field]: 'ftp://x' } };
    expect(checkLocale(meta)).toEqual([`en-US: ${field} "ftp://x" must be an http(s) URL`]);
  });
});

describe('checkReleaseNotes', () => {
  it('max passes, max+1 fails, counting code points', () => {
    expect(checkReleaseNotes('en-US', EMOJI.repeat(4000), 'notes.txt')).toEqual([]);
    expect(checkReleaseNotes('en-US', EMOJI.repeat(4001), 'notes.txt')).toEqual(['en-US: release notes are 4001 chars (max 4000) (notes.txt)']);
  });

  it('empty or blank notes are a problem', () => {
    expect(checkReleaseNotes('en-US', '', 'n.txt')).toEqual(['en-US: release notes are empty (n.txt)']);
    expect(checkReleaseNotes('en-US', ' \n ', 'n.txt')).toEqual(['en-US: release notes are empty (n.txt)']);
  });
});

describe('checkScreenshotSet', () => {
  const where = 'en-US/IPHONE';

  it('passes images that exactly match a spec, in either orientation', () => {
    const landscape = img('02.jpg', jpeg({ width: 2796, height: 1290 }));
    const opaquePng = img('03.png', png({ width: 1290, height: 2796 }));
    expect(checkScreenshotSet(where, IPHONE_GROUP, [iphoneJpeg(), landscape, opaquePng])).toEqual([]);
  });

  it('passes an RGBA PNG whose pixels are all opaque', () => {
    expect(checkScreenshotSet(where, IPHONE_GROUP, [img('01.png', png({ width: 1290, height: 2796, colorType: 6 }))])).toEqual([]);
  });

  it('a wrong size lists the allowed sizes', () => {
    const wrong = img('01.jpg', jpeg({ width: 1080, height: 1920 }));
    expect(checkScreenshotSet(where, IPHONE_GROUP, [wrong])).toEqual([
      'screenshots/en-US/G/01.jpg: 1080x1920 .jpg fits no IPHONE_DYNAMIC_ISLAND_LARGE_PROFILE spec (allowed: 1290x2796, 2796x1290)',
    ]);
  });

  it('a size one pixel off fails', () => {
    expect(checkScreenshotSet(where, IPHONE_GROUP, [img('01.jpg', jpeg({ width: 1291, height: 2796 }))])).toHaveLength(1);
  });

  it('rejects transparency when no fitting spec allows alpha', () => {
    const alpha = img('01.png', png({ width: 1290, height: 2796, colorType: 6, transparentPixel: true }));
    expect(checkScreenshotSet(where, IPHONE_GROUP, [alpha])).toEqual([
      'screenshots/en-US/G/01.png: has transparent pixels (IPHONE_DYNAMIC_ISLAND_LARGE_PROFILE screenshots must be opaque)',
    ]);
  });

  it('allows transparency when a fitting spec allows alpha, and reports ranges and extensions', () => {
    const group: ScreenshotGroup = {
      id: 'WATCH',
      maxCount: 2,
      specs: [
        { specId: 'a', shortName: 'a', minWidth: 10, maxWidth: 20, minHeight: 30, maxHeight: 30, alphaAllowed: true, fileExtensions: ['.png'] },
        { specId: 'b', shortName: 'b', minWidth: 10, maxWidth: 20, minHeight: 30, maxHeight: 30, alphaAllowed: false, fileExtensions: ['.png'] },
      ],
    };
    expect(checkScreenshotSet('w', group, [img('01.png', png({ width: 15, height: 30, colorType: 6, transparentPixel: true }))])).toEqual([]);
    expect(checkScreenshotSet('w', group, [img('01.jpg', jpeg({ width: 15, height: 30 }))])).toEqual([
      'screenshots/en-US/G/01.jpg: .jpg is not allowed for WATCH (allowed: png)',
    ]);
  });

  it('compares extensions without the dot, whichever form the spec uses', () => {
    const group: ScreenshotGroup = {
      id: 'WATCH',
      maxCount: 2,
      specs: [{ specId: 'a', shortName: 'a', minWidth: 10, maxWidth: 20, minHeight: 30, maxHeight: 30, alphaAllowed: false, fileExtensions: ['png'] }],
    };
    expect(checkScreenshotSet('w', group, [img('01.png', png({ width: 15, height: 30 }))])).toEqual([]);
    expect(checkScreenshotSet('w', group, [img('01.jpg', jpeg({ width: 15, height: 30 }))])).toEqual([
      'screenshots/en-US/G/01.jpg: .jpg is not allowed for WATCH (allowed: png)',
    ]);
  });

  it('too many images vs maxCount', () => {
    const four = ['1', '2', '3', '4'].map((n) => img(`${n}.jpg`, jpeg({ width: 2048, height: 2732, tag: n })));
    expect(checkScreenshotSet('en-US/IPAD', IPAD_GROUP, four)).toEqual(['en-US/IPAD: 4 screenshots (max 3 for IPAD_13_PROFILE)']);
    expect(checkScreenshotSet('en-US/IPAD', IPAD_GROUP, four.slice(0, 3))).toEqual([]);
  });

  it('an unreadable or truncated file is a problem, not a pass', () => {
    const garbage = img('01.png', Buffer.from('not an image'));
    const truncatedPng = img('02.png', png({ width: 1290, height: 2796 }).subarray(0, 20));
    const truncatedJpeg = img('03.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00]));
    expect(checkScreenshotSet(where, IPHONE_GROUP, [garbage, truncatedPng, truncatedJpeg])).toEqual([
      'screenshots/en-US/G/01.png: not a readable PNG or JPEG',
      'screenshots/en-US/G/02.png: not a readable PNG or JPEG',
      'screenshots/en-US/G/03.jpg: not a readable PNG or JPEG',
    ]);
  });

  it('maxFileSize: at the limit passes, one byte over fails', () => {
    expect(checkScreenshotSet(where, IPHONE_GROUP, [iphoneJpeg('01.jpg', 1_000_000)])).toEqual([]);
    expect(checkScreenshotSet(where, IPHONE_GROUP, [iphoneJpeg('01.jpg', 1_000_001)])).toEqual(['screenshots/en-US/G/01.jpg: 1000001 bytes (max 1000000)']);
  });

  it('reports every problem in one pass', () => {
    const four = ['1', '2', '3', '4'].map((n) => img(`${n}.jpg`, jpeg({ width: 2048, height: 2732, tag: n })));
    four[1] = img('2.jpg', Buffer.from('x'));
    expect(checkScreenshotSet('s', IPAD_GROUP, four)).toEqual(['s: 4 screenshots (max 3 for IPAD_13_PROFILE)', 'screenshots/en-US/G/2.jpg: not a readable PNG or JPEG']);
  });
});

describe('assertNoProblems', () => {
  it('is a no-op without problems and throws all of them otherwise', () => {
    expect(() => assertNoProblems([], 'push-listing')).not.toThrow();
    expect(() => assertNoProblems(['a', 'b'], 'push-listing')).toThrow(new AscCliError('push-listing failed local checks:\n  - a\n  - b'));
  });
});
