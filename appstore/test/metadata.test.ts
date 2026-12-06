import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AscCliError } from '../src/errors';
import { type MetadataSnapshot, readLocalScreenshots, readMetadata, sha256, writeMetadata, writeScreenshotSet } from '../src/metadata';
import { metadataDir, tempDir } from './helpers/fixtures';
import { png, shot } from './helpers/images';

function errorOf(fn: () => unknown): Error {
  try {
    fn();
  } catch (err) {
    return err as Error;
  }
  throw new Error('expected a throw');
}

const everyFile = {
  'en-US/name.txt': 'Name\n',
  'en-US/subtitle.txt': 'Sub\n',
  'en-US/privacy_url.txt': 'https://example.com/privacy\n',
  'en-US/description.txt': 'Line 1\nLine 2\n',
  'en-US/keywords.txt': 'a,b\n',
  'en-US/promotional_text.txt': 'Promo\n',
  'en-US/marketing_url.txt': 'https://example.com\n',
  'en-US/support_url.txt': 'https://example.com/support\n',
  'en-US/release_notes.txt': 'Fixes\n',
  'copyright.txt': '2026 Example\n',
  'primary_category.txt': 'GAMES\n',
  'primary_first_sub_category.txt': 'GAMES_PUZZLE\n',
  'primary_second_sub_category.txt': 'GAMES_BOARD\n',
  'secondary_category.txt': '  UTILITIES  \n',
  'secondary_first_sub_category.txt': 'X1\n',
  'secondary_second_sub_category.txt': 'X2\n',
  'review_information/first_name.txt': 'Ada\n',
  'review_information/last_name.txt': 'Lovelace\n',
  'review_information/phone_number.txt': '+27 11\n',
  'review_information/email_address.txt': 'ada@example.com\n',
  'review_information/demo_user.txt': 'demo@example.com\n',
  'review_information/notes.txt': 'Note\n',
  'appstore.config.json': '{}',
};

describe('readMetadata', () => {
  it('reads every fastlane file into its field', () => {
    expect(readMetadata(metadataDir(everyFile))).toEqual({
      locales: [
        {
          locale: 'en-US',
          appInfo: { name: 'Name', subtitle: 'Sub', privacyPolicyUrl: 'https://example.com/privacy' },
          version: {
            description: 'Line 1\nLine 2',
            keywords: 'a,b',
            promotionalText: 'Promo',
            marketingUrl: 'https://example.com',
            supportUrl: 'https://example.com/support',
            whatsNew: 'Fixes',
          },
        },
      ],
      copyright: '2026 Example',
      categories: {
        primaryCategory: 'GAMES',
        primarySubcategoryOne: 'GAMES_PUZZLE',
        primarySubcategoryTwo: 'GAMES_BOARD',
        secondaryCategory: 'UTILITIES',
        secondarySubcategoryOne: 'X1',
        secondarySubcategoryTwo: 'X2',
      },
      review: {
        contactFirstName: 'Ada',
        contactLastName: 'Lovelace',
        contactPhone: '+27 11',
        contactEmail: 'ada@example.com',
        demoAccountName: 'demo@example.com',
        notes: 'Note',
      },
    });
  });

  it('an absent file is undefined (unmanaged); an empty file is "" (clear)', () => {
    const meta = readMetadata(metadataDir({ 'en-US/subtitle.txt': '', 'en-US/keywords.txt': '\n', 'secondary_category.txt': '', 'review_information/notes.txt': '' }));
    const [loc] = meta.locales;
    expect(loc!.appInfo).toEqual({ subtitle: '' });
    expect('name' in loc!.appInfo).toBe(false);
    expect(loc!.version).toEqual({ keywords: '' });
    expect(meta.copyright).toBeUndefined();
    expect(meta.categories).toEqual({ secondaryCategory: '' });
    expect(meta.review).toEqual({ notes: '' });
  });

  it('strips exactly one trailing newline', () => {
    const meta = readMetadata(metadataDir({ 'en-US/description.txt': 'a\n\n', 'en-US/keywords.txt': 'k\r\n' }));
    expect(meta.locales[0]!.version).toEqual({ description: 'a\n', keywords: 'k' });
  });

  it('no review_information/ is undefined; an empty one is {}', () => {
    expect(readMetadata(metadataDir({ 'en-US/name.txt': 'N' })).review).toBeUndefined();
    const root = metadataDir({ 'en-US/name.txt': 'N' });
    mkdirSync(join(root, 'review_information'));
    expect(readMetadata(root).review).toEqual({});
  });

  it('sorts locales and ignores dotfiles', () => {
    const meta = readMetadata(metadataDir({ 'fr-FR/name.txt': 'F', 'de-DE/name.txt': 'D', '.DS_Store': '', 'de-DE/.DS_Store': '', 'review_information/.keep': '' }));
    expect(meta.locales.map((l) => l.locale)).toEqual(['de-DE', 'fr-FR']);
  });

  it('a missing root is an error', () => {
    expect(() => readMetadata(join(tempDir(), 'nope'))).toThrow('does not exist');
  });

  it.each([
    ['en_US/', { 'en_US/name.txt': 'N' }],
    ['en-US/decription.txt', { 'en-US/decription.txt': 'D' }],
    ['primary_categroy.txt', { 'primary_categroy.txt': 'G' }],
    ['README.md', { 'README.md': 'x' }],
    ['screenshots', { screenshots: 'not a dir' }],
    ['review_information', { review_information: 'not a dir' }],
    ['de-DE', { 'de-DE': 'a file where a locale dir is expected' }],
    ['review_information/phone.txt', { 'review_information/phone.txt': '1' }],
  ])('rejects an unrecognised entry %s instead of reading it as unmanaged', (entry, files) => {
    const err = errorOf(() => readMetadata(metadataDir({ 'en-US/name.txt': 'N', ...files })));
    expect(err).toBeInstanceOf(AscCliError);
    expect(err.message).toMatch(/^unrecognised entries in .*: /);
    expect(err.message.endsWith(entry)).toBe(true);
  });

  it('lists every unrecognised entry in one error', () => {
    const err = errorOf(() => readMetadata(metadataDir({ 'en_US/x': '', 'en-US/decription.txt': '', 'stray.txt': '' })));
    expect(err.message).toContain('en_US/, stray.txt, en-US/decription.txt');
  });

  it('a directory where a locale file is expected still fails', () => {
    expect(() => readMetadata(metadataDir({ 'en-US/name.txt/inner': 'x' }))).toThrow();
  });

  // Bug: metadata.ts readText checks existsSync, not isFile, so a directory named name.txt crashes with raw EISDIR.
  it('reports a directory where a locale file is expected as an unrecognised entry', () => {
    expect(() => readMetadata(metadataDir({ 'en-US/name.txt/inner': 'x' }))).toThrow('unrecognised entries');
  });

  // Bug: same readText path for root files: a primary_category.txt/ directory crashes with raw EISDIR.
  it('reports a directory named like a category file as an unrecognised entry', () => {
    expect(() => readMetadata(metadataDir({ 'primary_category.txt/inner': 'x' }))).toThrow('unrecognised entries');
  });

  it('rejects review_information/demo_password.txt, naming demoPasswordKey and not echoing the password', () => {
    const SENTINEL = 'SENTINEL-PASSWORD-91be';
    const err = errorOf(() => readMetadata(metadataDir({ 'review_information/demo_password.txt': `${SENTINEL}\n` })));
    expect(err).toBeInstanceOf(AscCliError);
    expect(err.message).toContain('demo_password.txt: the demo password must not be stored in the repo');
    expect(err.message).toContain('"demoPasswordKey"');
    expect(err.message).not.toContain(SENTINEL);
  });

  it('rejects an empty demo_password.txt too', () => {
    expect(() => readMetadata(metadataDir({ 'review_information/demo_password.txt': '' }))).toThrow('demoPasswordKey');
  });
});

describe('writeMetadata', () => {
  const snap: MetadataSnapshot = {
    locales: [
      {
        locale: 'en-US',
        appInfo: { name: 'Name', subtitle: '', privacyPolicyUrl: 'https://p' },
        version: { description: 'Multi\nline\n', keywords: 'a', promotionalText: '', marketingUrl: '', supportUrl: 'https://s', whatsNew: 'Notes' },
      },
      { locale: 'de-DE', version: { description: 'D', keywords: '', promotionalText: '', marketingUrl: '', supportUrl: '', whatsNew: '' } },
    ],
    copyright: '2026 X',
    categories: { primaryCategory: 'GAMES', primarySubcategoryOne: '', primarySubcategoryTwo: '', secondaryCategory: '', secondarySubcategoryOne: '', secondarySubcategoryTwo: '' },
    review: { contactFirstName: 'Ada', contactLastName: '', contactPhone: '', contactEmail: 'a@x', demoAccountName: '', notes: '' },
  };

  it('round-trips through readMetadata', () => {
    const root = join(tempDir(), 'store');
    writeMetadata(root, snap);
    const meta = readMetadata(root);
    expect(meta.locales).toEqual([
      { locale: 'de-DE', appInfo: {}, version: { description: 'D', keywords: '', promotionalText: '', marketingUrl: '', supportUrl: '' } },
      { locale: 'en-US', appInfo: snap.locales[0]!.appInfo, version: snap.locales[0]!.version },
    ]);
    expect(meta.copyright).toBe('2026 X');
    expect(meta.categories).toEqual(snap.categories);
    expect(meta.review).toEqual(snap.review);
  });

  it('whatsNew "" writes no release_notes.txt and removes a stale one', () => {
    const root = metadataDir({ 'de-DE/release_notes.txt': 'old notes\n' });
    const written = writeMetadata(root, snap);
    expect(existsSync(join(root, 'de-DE', 'release_notes.txt'))).toBe(false);
    expect(written).not.toContain(join(root, 'de-DE', 'release_notes.txt'));
    expect(readFileSync(join(root, 'en-US', 'release_notes.txt'), 'utf8')).toBe('Notes\n');
  });

  it('writes an empty file for an empty field, and no review dir without review', () => {
    const root = join(tempDir(), 'store');
    writeMetadata(root, { ...snap, review: undefined });
    expect(readFileSync(join(root, 'en-US', 'subtitle.txt'), 'utf8')).toBe('\n');
    expect(existsSync(join(root, 'review_information'))).toBe(false);
    expect(existsSync(join(root, 'de-DE', 'name.txt'))).toBe(false);
  });
});

describe('readLocalScreenshots', () => {
  it('no screenshots/ is [] (leave everything alone)', () => {
    expect(readLocalScreenshots(metadataDir({ 'en-US/name.txt': 'N' }))).toEqual([]);
  });

  it('reads locales, groups and files in plain byte order', () => {
    const files = { '10.png': shot('10'), '2.png': shot('2'), 'B.jpg': shot('B'), 'a.jpeg': shot('a'), '01.PNG': png({ width: 2, height: 2 }), '.DS_Store': 'x' };
    const prefixed = (loc: string, group: string) => Object.fromEntries(Object.entries(files).map(([n, d]) => [`screenshots/${loc}/${group}/${n}`, d]));
    const root = metadataDir({ ...prefixed('fr-FR', 'IPHONE_67'), ...prefixed('en-US', 'IPAD_13'), ...prefixed('en-US', 'IPAD_11') });
    const sets = readLocalScreenshots(root);
    expect(sets.map((s) => `${s.locale}/${s.group}`)).toEqual(['en-US/IPAD_11', 'en-US/IPAD_13', 'fr-FR/IPHONE_67']);
    expect(sets[0]!.images.map((i) => i.name)).toEqual(['01.PNG', '10.png', '2.png', 'B.jpg', 'a.jpeg']);
    const img = sets[0]!.images[1]!;
    expect(img.path).toBe(join(root, 'screenshots', 'en-US', 'IPAD_11', '10.png'));
    expect(img.data).toEqual(shot('10'));
    expect(img.sha256).toBe(sha256(shot('10')));
  });

  it('an empty group folder is an error, not "no screenshots"', () => {
    const root = metadataDir({ 'screenshots/en-US/.keep': '' });
    mkdirSync(join(root, 'screenshots', 'en-US', 'IPHONE_67'));
    writeFileSync(join(root, 'screenshots', 'en-US', 'IPHONE_67', '.DS_Store'), '');
    expect(() => readLocalScreenshots(root)).toThrow('IPHONE_67: empty; delete the folder to leave IPHONE_67 alone (a group cannot be emptied)');
  });

  it.each([
    ['a lower-case group', 'screenshots/en-US/iphone_67/1.png', 'screenshots/en-US/iphone_67'],
    ['a bad locale', 'screenshots/en_US/IPHONE_67/1.png', 'screenshots/en_US'],
    ['a non-image', 'screenshots/en-US/IPHONE_67/notes.txt', 'screenshots/en-US/IPHONE_67/notes.txt'],
    ['a file where a locale dir is expected', 'screenshots/en-US.png', 'screenshots/en-US.png'],
    ['a file where a group dir is expected', 'screenshots/en-US/IPHONE_67.png', 'screenshots/en-US/IPHONE_67.png'],
  ])('rejects %s', (_name, file, entry) => {
    const err = errorOf(() => readLocalScreenshots(metadataDir({ [file]: shot('x') })));
    expect(err).toBeInstanceOf(AscCliError);
    expect(err.message).toMatch(/^unrecognised entries under .*screenshots \(expected <locale>\/<PLACEMENT_GROUP>\/<image>\.png\|jpg\): /);
    expect(err.message.endsWith(entry)).toBe(true);
  });

  it('pulled.json maps a file to its live image only while the bytes are the ones pull wrote', () => {
    const pulled = shot('pulled');
    const manifest = {
      images: [
        { file: '01-a.png', sha256: sha256(pulled), imageId: 'img-a', fileName: 'a.png', fileSize: 10 },
        { file: '02-b.png', sha256: sha256(shot('b-as-pulled')), imageId: 'img-b', fileName: 'b.png', fileSize: 10 },
      ],
    };
    const root = metadataDir({
      'screenshots/en-US/IPHONE_67/03-a-renamed.jpg': pulled,
      'screenshots/en-US/IPHONE_67/02-b.jpg': shot('b-edited'),
      'screenshots/en-US/IPHONE_67/pulled.json': JSON.stringify(manifest),
    });
    const [set] = readLocalScreenshots(root);
    expect(set!.images.map((i) => [i.name, i.pulledFrom])).toEqual([
      ['02-b.jpg', []],
      ['03-a-renamed.jpg', ['img-a']],
    ]);
  });

  it('a group folder holding only pulled.json is empty', () => {
    const root = metadataDir({ 'screenshots/en-US/IPHONE_67/pulled.json': '{"images":[]}' });
    expect(() => readLocalScreenshots(root)).toThrow('IPHONE_67: empty; delete the folder');
  });

  it.each([
    ['truncated JSON', '{"images": [', 'not valid JSON'],
    ['no images array', '{}', 'expected {"images": [...]}'],
    ['an entry without imageId', JSON.stringify({ images: [{ file: 'a', sha256: 'a'.repeat(64), fileName: 'a', fileSize: 1 }] }), 'images[0] is not'],
    ['a short sha256', JSON.stringify({ images: [{ file: 'a', sha256: 'abc', imageId: 'i', fileName: 'a', fileSize: 1 }] }), 'images[0] is not'],
  ])('a pulled.json with %s is an error, not "no manifest"', (_name, text, msg) => {
    const root = metadataDir({ 'screenshots/en-US/IPHONE_67/01.jpg': shot('1'), 'screenshots/en-US/IPHONE_67/pulled.json': text });
    const err = errorOf(() => readLocalScreenshots(root));
    expect(err).toBeInstanceOf(AscCliError);
    expect(err.message).toContain('pulled.json: ');
    expect(err.message).toContain(msg);
  });

  it('a pulled.json directory, or a misspelt manifest name, is rejected', () => {
    expect(() => readLocalScreenshots(metadataDir({ 'screenshots/en-US/IPHONE_67/01.jpg': shot('1'), 'screenshots/en-US/IPHONE_67/pulled.json/x': '' }))).toThrow(
      'screenshots/en-US/IPHONE_67/pulled.json',
    );
    expect(() => readLocalScreenshots(metadataDir({ 'screenshots/en-US/IPHONE_67/01.jpg': shot('1'), 'screenshots/en-US/IPHONE_67/pull.json': '{}' }))).toThrow(
      'screenshots/en-US/IPHONE_67/pull.json',
    );
  });

  it('a directory named like an image is rejected', () => {
    const root = metadataDir({ 'screenshots/en-US/IPHONE_67/1.png/inner': 'x' });
    expect(() => readLocalScreenshots(root)).toThrow('screenshots/en-US/IPHONE_67/1.png');
  });
});

describe('writeScreenshotSet', () => {
  it('replaces the group folder with exactly the given images and their pulled.json', () => {
    const root = metadataDir({ 'screenshots/en-US/IPHONE_67/old.png': 'old', 'screenshots/en-US/IPHONE_67/pulled.json': '{"images":[]}' });
    const data = shot('1');
    const paths = writeScreenshotSet(root, 'en-US', 'IPHONE_67', [{ name: '01.jpg', data, imageId: 'img-1', fileName: 'home.png', fileSize: 99 }]);
    expect(paths).toEqual([join(root, 'screenshots', 'en-US', 'IPHONE_67', '01.jpg')]);
    expect(readdirSync(join(root, 'screenshots', 'en-US')).sort()).toEqual(['IPHONE_67']);
    expect(JSON.parse(readFileSync(join(root, 'screenshots', 'en-US', 'IPHONE_67', 'pulled.json'), 'utf8'))).toEqual({
      images: [{ file: '01.jpg', sha256: sha256(data), imageId: 'img-1', fileName: 'home.png', fileSize: 99 }],
    });
    const [set] = readLocalScreenshots(root);
    expect(set!.images.map((i) => [i.name, i.pulledFrom])).toEqual([['01.jpg', ['img-1']]]);
  });
});
