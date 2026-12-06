import { mkdirSync, readdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  listLocales,
  readChangelog,
  readListing,
  readLocalImages,
  readText,
  writeImages,
  writeListing,
  writeText,
} from '../src/metadata';
import { chmodForTest, metadataDir, permissionsIgnored, tempDir } from './helpers/fixtures';
import { jpeg, png, shot } from './helpers/images';

describe('readText / writeText', () => {
  it.each([
    ['abc\n', 'abc'],
    ['abc\n\n', 'abc\n'],
    ['abc\r\n', 'abc'],
    ['abc', 'abc'],
    ['\n', ''],
  ])('readText of %j is %j (strips exactly one trailing newline)', (content, expected) => {
    const root = metadataDir({ 'f.txt': content });
    expect(readText(join(root, 'f.txt'))).toBe(expected);
  });

  it('readText of a missing file is undefined', () => {
    expect(readText(join(tempDir(), 'nope.txt'))).toBeUndefined();
  });

  it('round-trips text that itself ends in a newline', () => {
    const file = join(tempDir(), 'f.txt');
    writeText(file, 'line one\nline two\n');
    expect(readText(file)).toBe('line one\nline two\n');
  });

  it('round-trips a listing through writeListing / readListing', () => {
    const root = tempDir();
    const listing = { language: 'en-US', title: 'T', shortDescription: 'S', fullDescription: 'F\n', video: '' };
    writeListing(root, listing);
    expect(readListing(root, 'en-US')).toEqual(listing);
  });
});

describe('readListing', () => {
  it('a locale with only title.txt is rejected', () => {
    const root = metadataDir({ 'en-US/title.txt': 'T\n' });
    expect(() => readListing(root, 'en-US')).toThrow('incomplete listing');
  });

  it('a locale with no listing files is undefined', () => {
    const root = metadataDir({ 'en-US/changelogs/default.txt': 'x\n' });
    expect(readListing(root, 'en-US')).toBeUndefined();
  });

  it('video is undefined when video.txt is absent', () => {
    const root = metadataDir({ 'en-US/title.txt': 'T', 'en-US/short_description.txt': 'S', 'en-US/full_description.txt': 'F' });
    expect(readListing(root, 'en-US')?.video).toBeUndefined();
  });
});

describe('listLocales', () => {
  it('lists locale directories sorted, ignoring top-level files and dot entries', () => {
    const root = metadataDir({
      'play.config.json': '{}',
      'fr-FR/title.txt': 'x',
      'en-US/title.txt': 'x',
      '.git/x': 'x',
    });
    expect(listLocales(root)).toEqual(['en-US', 'fr-FR']);
  });

  it('rejects a top-level folder that is not a locale (e.g. en_US)', () => {
    const root = metadataDir({ 'en-US/title.txt': 'x', 'en_US/title.txt': 'x' });
    expect(() => listLocales(root)).toThrow('unrecognised entries');
    expect(() => listLocales(root)).toThrow('en_US');
  });

  it('rejects a top-level file other than play.config.json, naming it', () => {
    const root = metadataDir({ 'play.config.json': '{}', 'en-US/title.txt': 'x', 'title.txt': 'misplaced' });
    expect(() => listLocales(root)).toThrow(/unrecognised entries in .*: title\.txt$/);
  });

  it.each(['defualt.txt', '123.tx', '12a.txt', 'default.md', 'notes/', '01005.txt', '0.txt'])(
    'rejects changelogs/%s instead of falling back to default.txt',
    (name) => {
      const files = name.endsWith('/')
        ? { 'en-US/changelogs/default.txt': 'x', [`en-US/changelogs/${name}x.txt`]: 'x' }
        : { 'en-US/changelogs/default.txt': 'x', [`en-US/changelogs/${name}`]: 'x' };
      const root = metadataDir(files);
      expect(() => listLocales(root)).toThrow(`en-US/changelogs/${name.replace(/\/$/, '')}`);
    },
  );

  it('accepts changelogs named <versionCode>.txt and default.txt, and dot files', () => {
    const root = metadataDir({
      'en-US/changelogs/default.txt': 'x',
      'en-US/changelogs/1005.txt': 'x',
      'en-US/changelogs/.DS_Store': 'x',
    });
    expect(listLocales(root)).toEqual(['en-US']);
  });

  it('rejects changelogs or images that is a file, not a folder', () => {
    const root = metadataDir({ 'en-US/changelogs': 'x', 'en-US/images': 'x' });
    expect(() => listLocales(root)).toThrow('en-US/changelogs (expected a folder)');
    expect(() => listLocales(root)).toThrow('en-US/images (expected a folder)');
  });

  it('rejects an unknown entry inside a locale folder', () => {
    const root = metadataDir({ 'en-US/titel.txt': 'x' });
    expect(() => listLocales(root)).toThrow('en-US/titel.txt');
  });

  it('rejects a text entry that is a folder', () => {
    const root = metadataDir({ 'en-US/title.txt/x': 'x' });
    expect(() => listLocales(root)).toThrow('en-US/title.txt (expected a file)');
  });

  it('rejects a changelog with a valid name that is a folder', () => {
    const root = metadataDir({ 'en-US/changelogs/default.txt': 'x', 'en-US/changelogs/1005.txt/x': 'x' });
    expect(() => listLocales(root)).toThrow('en-US/changelogs/1005.txt (expected a file)');
  });

  it('rejects a changelog that is a broken symlink instead of falling back to default.txt', () => {
    const root = metadataDir({ 'en-US/changelogs/default.txt': 'x' });
    symlinkSync(join(root, 'missing.txt'), join(root, 'en-US/changelogs/1005.txt'));
    expect(() => listLocales(root)).toThrow('en-US/changelogs/1005.txt: broken symlink');
    expect(() => readChangelog(root, 'en-US', '1005')).toThrow('broken symlink');
  });

  it('accepts a changelog that is a symlink to a file', () => {
    const root = metadataDir({ 'en-US/changelogs/default.txt': 'x', 'shared.txt': 'notes\n' });
    symlinkSync(join(root, 'shared.txt'), join(root, 'en-US/changelogs/1005.txt'));
    expect(readChangelog(root, 'en-US', '1005')?.text).toBe('notes');
  });

  it.skipIf(permissionsIgnored)('a locale folder whose entries cannot be checked is an error, not an empty locale', () => {
    const root = metadataDir({ 'en-US/title.txt': 'T', 'en-US/short_description.txt': 'S', 'en-US/full_description.txt': 'F' });
    chmodForTest(join(root, 'en-US'), 0o444);
    expect(() => listLocales(root)).toThrow(/en-US\/\w+\.txt: cannot read \(EACCES\)/);
  });
});

describe('readText: absent vs failed', () => {
  it('a folder is an error, not text', () => {
    const root = tempDir();
    mkdirSync(join(root, 'title.txt'));
    expect(() => readText(join(root, 'title.txt'))).toThrow('title.txt: expected a file');
  });

  it('a broken symlink is an error, not absent', () => {
    const root = tempDir();
    symlinkSync(join(root, 'missing.txt'), join(root, 'title.txt'));
    expect(() => readText(join(root, 'title.txt'))).toThrow('broken symlink');
  });

  it.skipIf(permissionsIgnored)('a file in a folder that cannot be searched is an error, not absent', () => {
    const root = metadataDir({ 'en-US/title.txt': 'T' });
    chmodForTest(join(root, 'en-US'), 0o444);
    expect(() => readText(join(root, 'en-US', 'title.txt'))).toThrow(/cannot read \(EACCES\)/);
  });

  it.skipIf(permissionsIgnored)('an images folder that cannot be checked is an error, not "not managed"', () => {
    const root = metadataDir({ 'en-US/images/icon.png': png({ width: 512, height: 512 }) });
    chmodForTest(join(root, 'en-US'), 0o444);
    expect(() => readLocalImages(root, 'en-US')).toThrow(/images: cannot read \(EACCES\)/);
  });
});

describe('readChangelog', () => {
  it('prefers <vc>.txt and falls back to default.txt', () => {
    const root = metadataDir({ 'en-US/changelogs/7.txt': 'seven\n', 'en-US/changelogs/default.txt': 'default\n' });
    expect(readChangelog(root, 'en-US', '7')?.text).toBe('seven');
    expect(readChangelog(root, 'en-US', '8')?.text).toBe('default');
  });
});

describe('readLocalImages', () => {
  it('rejects a typo in the images folder instead of treating it as not managed', () => {
    const root = metadataDir({
      'en-US/images/phoneScreenshot/01.png': png({ width: 1080, height: 1920 }),
      'en-US/images/featuregraphic.png': png({ width: 1024, height: 500 }),
    });
    expect(() => readLocalImages(root, 'en-US')).toThrow('phoneScreenshot, featuregraphic.png'.split(', ')[0]!);
    expect(() => readLocalImages(root, 'en-US')).toThrow('featuregraphic.png');
  });

  it('takes the upload MIME type from the bytes, not the extension', () => {
    const root = metadataDir({
      'en-US/images/phoneScreenshots/01.png': jpeg({ width: 1080, height: 1920 }),
      'en-US/images/phoneScreenshots/02.jpg': png({ width: 1080, height: 1920 }),
    });
    const images = readLocalImages(root, 'en-US').get('phoneScreenshots') ?? [];
    expect(images.map((i) => i.mimeType)).toEqual(['image/jpeg', 'image/png']);
  });

  it('orders screenshots by filename byte order', () => {
    const names = ['b.jpg', 'B.jpg', '10.jpg', '9.jpg', '_x.jpg', 'a.jpg'];
    const root = metadataDir(Object.fromEntries(names.map((n) => [`en-US/images/phoneScreenshots/${n}`, shot(n)])));
    const images = readLocalImages(root, 'en-US').get('phoneScreenshots') ?? [];
    expect(images.map((i) => i.path.split('/').pop())).toEqual(['10.jpg', '9.jpg', 'B.jpg', '_x.jpg', 'a.jpg', 'b.jpg']);
  });

  it('ignores dotfiles in a screenshot folder', () => {
    const root = metadataDir({ 'en-US/images/phoneScreenshots/01.jpg': shot('1'), 'en-US/images/phoneScreenshots/.DS_Store': 'x' });
    expect(readLocalImages(root, 'en-US').get('phoneScreenshots')).toHaveLength(1);
  });

  it('rejects a non-image file in a screenshot folder', () => {
    const root = metadataDir({ 'en-US/images/phoneScreenshots/notes.txt': 'x' });
    expect(() => readLocalImages(root, 'en-US')).toThrow('not a PNG/JPEG: notes.txt');
  });

  it('rejects two icon files', () => {
    const root = metadataDir({ 'en-US/images/icon.png': png({ width: 1, height: 1 }), 'en-US/images/icon.jpg': shot('i') });
    expect(() => readLocalImages(root, 'en-US')).toThrow('more than one icon file');
  });

  it('leaves types without files out of the map', () => {
    const root = metadataDir({ 'en-US/images/icon.png': png({ width: 1, height: 1 }) });
    expect([...readLocalImages(root, 'en-US').keys()]).toEqual(['icon']);
  });
});

describe('writeImages (pull mirroring)', () => {
  it('replaces stale screenshots of the type with the pulled ones', () => {
    const root = metadataDir({
      'en-US/images/phoneScreenshots/01.jpg': shot('stale'),
      'en-US/images/phoneScreenshots/zz-extra.png': png({ width: 1, height: 1 }),
    });
    writeImages(root, 'en-US', 'phoneScreenshots', [shot('new')]);
    const dir = join(root, 'en-US', 'images', 'phoneScreenshots');
    expect(readdirSync(dir)).toEqual(['01.jpg']);
    expect(readFileSync(join(dir, '01.jpg'))).toEqual(shot('new'));
  });

  it('leaves screenshots of other types alone', () => {
    const root = metadataDir({ 'en-US/images/tenInchScreenshots/01.jpg': shot('tablet') });
    writeImages(root, 'en-US', 'phoneScreenshots', [shot('new')]);
    expect(readdirSync(join(root, 'en-US', 'images', 'tenInchScreenshots'))).toEqual(['01.jpg']);
  });

  it('replaces an icon of a different extension', () => {
    const root = metadataDir({ 'en-US/images/icon.jpg': shot('old icon') });
    writeImages(root, 'en-US', 'icon', [png({ width: 2, height: 2 })]);
    expect(readdirSync(join(root, 'en-US', 'images'))).toEqual(['icon.png']);
  });
});
