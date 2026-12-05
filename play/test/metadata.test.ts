import { readdirSync, readFileSync } from 'node:fs';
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
import { metadataDir, tempDir } from './helpers/fixtures';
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
  it('lists only locale-named directories, sorted', () => {
    const root = metadataDir({
      'play.config.json': '{}',
      'fr-FR/title.txt': 'x',
      'en-US/title.txt': 'x',
      'images/x.png': 'x',
      'README/x': 'x',
    });
    expect(listLocales(root)).toEqual(['en-US', 'fr-FR']);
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
