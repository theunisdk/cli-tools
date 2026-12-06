import { copyFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pull } from '../src/commands/pull';
import { pushListing } from '../src/commands/pushListing';
import { pushScreenshots, type ScreenshotOptions } from '../src/commands/pushScreenshots';
import { AscCliError } from '../src/errors';
import { readLocalScreenshots, readMetadata } from '../src/metadata';
import { FakeAsc, IPAD_GROUP, IPHONE_GROUP } from './helpers/fakeAsc';
import { fakeWith, type Files, matchingFiles, metadataDir, REVIEW, session, standardSeed, tempDir } from './helpers/fixtures';
import { jpeg } from './helpers/images';

const IPH = IPHONE_GROUP.id;
const IPAD = IPAD_GROUP.id;
const phone = (tag: string) => jpeg({ width: 1290, height: 2796, tag });
const pad = (tag: string) => jpeg({ width: 2048, height: 2732, tag });
const shot = phone;

const fast = { sleep: async () => {}, pollMs: 1 };
const validate: ScreenshotOptions = { commit: false, ...fast };
const commit: ScreenshotOptions = { commit: true, ...fast };
const NO_CHANGES = 'No changes: live App Store Connect already matches. Nothing to apply.';

const errorOf = (fn: () => unknown): Error => {
  try {
    fn();
  } catch (err) {
    return err as Error;
  }
  throw new Error('expected an error');
};

const listing = (over: Files = {}, drop: string[] = []) => {
  const files = { ...matchingFiles(), ...over };
  for (const k of drop) delete files[k];
  return metadataDir(files);
};

const liveSet = (locId: string) => ({
  [locId]: [
    { group: IPH, image: { fileName: 'login-1290x2796.png', data: phone('login') } },
    { group: IPAD, image: { fileName: 'home-ipad.png', data: pad('home') } },
    { group: IPAD, image: { fileName: 'play-ipad.png', data: pad('play') } },
  ],
});

async function pulledShots() {
  const fake = new FakeAsc(standardSeed({ placements: { ...liveSet('vl-edit-en'), ...liveSet('vl-live-en') } }));
  const root = join(tempDir(), 'store');
  await pull(session(fake), root, { screenshots: true });
  fake.calls.length = 0;
  const dir = (group: string) => join(root, 'screenshots', 'en-US', group);
  return { fake, root, dir };
}

async function pushShots(fake: FakeAsc, root: string, opts: ScreenshotOptions) {
  const s = session(fake);
  const outcome = await pushScreenshots(s, root, opts);
  return { outcome, out: s.cap.out };
}

// ---- #10: dot-entries, masked review notes ----

describe('#10 dot-entries are reported, not skipped', () => {
  it('a hidden demo password file hits the forbidden-file check', () => {
    expect(() => readMetadata(metadataDir({ 'en-US/name.txt': 'N', 'review_information/.demo_password.txt': 'pw' }))).toThrow(
      'the demo password must not be stored in the repo',
    );
  });

  it.each([
    ['a hidden locale folder', '.en-US/name.txt', '.en-US/'],
    ['a hidden locale file', 'en-US/.description.txt', 'en-US/.description.txt'],
    ['a hidden review file', 'review_information/.notes.txt', 'review_information/.notes.txt'],
    ['a hidden root file', '.copyright.txt', '.copyright.txt'],
  ])('readMetadata rejects %s', (_name, file, entry) => {
    const err = errorOf(() => readMetadata(metadataDir({ 'en-US/name.txt': 'N', [file]: 'x' })));
    expect(err).toBeInstanceOf(AscCliError);
    expect(err.message).toContain('unrecognised entries');
    expect(err.message).toContain(entry);
  });

  it('readMetadata still ignores .DS_Store, .gitignore, .gitkeep and .keep', () => {
    const meta = readMetadata(
      metadataDir({ 'en-US/name.txt': 'N', '.DS_Store': '', '.gitignore': 'x', 'en-US/.gitkeep': '', 'review_information/.keep': '' }),
    );
    expect(meta.locales.map((l) => l.locale)).toEqual(['en-US']);
  });

  it.each([
    ['a hidden locale folder', 'screenshots/.en-US/IPHONE_67/1.png', 'screenshots/.en-US'],
    ['a hidden group folder', 'screenshots/en-US/.IPHONE_67/1.png', 'screenshots/en-US/.IPHONE_67'],
    ['a hidden image', 'screenshots/en-US/IPHONE_67/.01.png', 'screenshots/en-US/IPHONE_67/.01.png'],
  ])('readLocalScreenshots rejects %s', (_name, file, entry) => {
    const files: Files = { 'screenshots/en-US/IPHONE_67/02.png': shot('2'), [file]: shot('x') };
    const err = errorOf(() => readLocalScreenshots(metadataDir(files)));
    expect(err).toBeInstanceOf(AscCliError);
    expect(err.message).toContain(entry);
  });

  it('readLocalScreenshots still ignores .DS_Store and .gitkeep at every level', () => {
    const sets = readLocalScreenshots(
      metadataDir({
        'screenshots/.DS_Store': '',
        'screenshots/en-US/.gitkeep': '',
        'screenshots/en-US/IPHONE_67/.DS_Store': '',
        'screenshots/en-US/IPHONE_67/01.png': shot('1'),
      }),
    );
    expect(sets.map((x) => `${x.locale}/${x.group}:${x.images.map((i) => i.name).join(',')}`)).toEqual(['en-US/IPHONE_67:01.png']);
  });
});

describe('#10 review notes are masked in the plan', () => {
  const secretNotes = 'Login: demo@example.com / hunter2';

  it('a notes change shows lengths only, never the old or new text', async () => {
    const fake = fakeWith();
    const s = session(fake);
    await pushListing(s, listing({ 'review_information/notes.txt': `${secretNotes}\n` }), { commit: false });
    expect(s.cap.out).toContain(
      `  version 2.0.0 review information update notes: changed (${REVIEW.notes.length} -> ${secretNotes.length} chars, value hidden)`,
    );
    expect(s.cap.text()).not.toContain('hunter2');
    expect(s.cap.text()).not.toContain(REVIEW.notes);
  });

  it('a blocked notes change (version not editable) is masked too', async () => {
    const err = await pushListing(session(fakeWith()), listing({ 'review_information/notes.txt': `${secretNotes}\n` }), {
      commit: false,
      version: '1.0.0',
    }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(AscCliError);
    expect((err as Error).message).toMatch(/notes: changed \(\d+ -> \d+ chars, value hidden\)/);
    expect((err as Error).message).not.toContain('hunter2');
  });
});

// ---- #9: demo account round-trip, app previews ----

describe('#9 a required demo account with no name survives pull then push-listing', () => {
  const requiredNoName = () =>
    fakeWith({
      reviewDetails: [
        { id: 'rd-edit', ...REVIEW, demoAccountName: '', demoAccountRequired: true },
        { id: 'rd-live', ...REVIEW },
      ],
    });

  it('pull leaves demo_user.txt out and says why; push-listing --commit keeps the demo account on', async () => {
    const fake = requiredNoName();
    const root = join(tempDir(), 'store');
    const ps = session(fake);
    await pull(ps, root, {});
    expect(existsSync(join(root, 'review_information', 'demo_user.txt'))).toBe(false);
    expect(ps.cap.text()).toContain('demo account is required but has no user name');
    fake.calls.length = 0;
    const s = session(fake);
    expect(await pushListing(s, root, { commit: true })).toBe('no-changes');
    expect(fake.writes()).toEqual([]);
    expect(fake.reviewDetails.get('rd-edit')?.demoAccountRequired).toBe(true);
  });

  it('a stale demo_user.txt from an earlier pull is removed, not left to turn the demo account off', async () => {
    const fake = requiredNoName();
    const root = join(tempDir(), 'store');
    await pull(session(fakeWith()), root, {});
    expect(existsSync(join(root, 'review_information', 'demo_user.txt'))).toBe(true);
    await pull(session(fake), root, {});
    expect(existsSync(join(root, 'review_information', 'demo_user.txt'))).toBe(false);
  });

  it('a demo account that is off still pulls as an empty demo_user.txt', async () => {
    const fake = fakeWith({ reviewDetails: [{ id: 'rd-edit', ...REVIEW, demoAccountRequired: false }, { id: 'rd-live', ...REVIEW }] });
    const root = join(tempDir(), 'store');
    await pull(session(fake), root, {});
    expect(readMetadata(root).review?.demoAccountName).toBe('');
  });
});

describe('#9 app previews are noted as not managed', () => {
  const withPreviews = () => {
    const fake = fakeWith({ placements: { 'vl-edit-en': [{ group: IPH, image: { fileName: '01.jpg', data: phone('a') } }] } });
    fake.previewPlacements.set('vl-edit-en', [
      { id: 'pv-1', group: 'IPHONE_67' },
      { id: 'pv-2', group: 'IPHONE_67' },
    ]);
    return fake;
  };
  const NOTE = 'note: en-US has 2 live app preview(s) (IPHONE_67); app previews are not managed by appstore and are left unchanged';

  it('pull --screenshots names them', async () => {
    const s = session(withPreviews());
    await pull(s, join(tempDir(), 'store'), { screenshots: true });
    expect(s.cap.text()).toContain(NOTE);
  });

  it('push-screenshots names them, with or without screenshot folders', async () => {
    const s = session(withPreviews());
    await pushScreenshots(s, metadataDir({ [`screenshots/en-US/${IPH}/01.jpg`]: phone('a') }), validate);
    expect(s.cap.text()).toContain(NOTE);
    const s2 = session(withPreviews());
    await pushScreenshots(s2, metadataDir({ 'en-US/name.txt': 'N' }), validate);
    expect(s2.cap.text()).toContain(NOTE);
  });

  it('pull --screenshots: a failed preview read is a note, and the pull still completes', async () => {
    const fake = withPreviews().failOn('listPreviewPlacements', new AscCliError('boom'));
    const s = session(fake);
    const root = join(tempDir(), 'store');
    await pull(s, root, { screenshots: true });
    expect(s.cap.text()).toContain('note: could not check en-US for app previews (boom); any there are not managed by appstore');
    expect(existsSync(join(root, 'screenshots', 'en-US', IPH, 'pulled.json'))).toBe(true);
  });

  it('pull without --screenshots does not read previews', async () => {
    const fake = withPreviews();
    await pull(session(fake), join(tempDir(), 'store'), {});
    expect(fake.callsTo('listPreviewPlacements')).toEqual([]);
  });

  it('a failed preview read is a note that says so, not "no previews"', async () => {
    const fake = withPreviews().failOn('listPreviewPlacements', new AscCliError('boom'));
    const s = session(fake);
    expect(await pushScreenshots(s, metadataDir({ [`screenshots/en-US/${IPH}/01.jpg`]: phone('a') }), validate)).toBe('no-changes');
    expect(s.cap.text()).toContain('note: could not check en-US for app previews (boom); any there are not managed by appstore');
    expect(s.cap.text()).not.toContain('live app preview(s)');
  });
});

// ---- #7: push-screenshots messages and edges ----

describe('#7 a pulled rendition that cannot be kept gets the right reason', () => {
  it('its live placement FAILED: says so, and does not send you back to pull', async () => {
    const { fake, root, dir } = await pulledShots();
    const p = fake.placements.get('vl-edit-en')!.find((x) => x.image.fileName === 'home-ipad.png')!;
    p.state = 'FAILED';
    const err = await pushShots(fake, root, validate).catch((e: Error) => e);
    expect(err).toBeInstanceOf(AscCliError);
    expect((err as Error).message).toContain(
      `${join(dir(IPAD), '01-home-ipad.png')}: is the rendition pull wrote for image ${p.image.id}, which failed in en-US/${IPAD} ` +
        '(placement FAILED); a rendition cannot be uploaded in its place: replace this file with the original image',
    );
    expect((err as Error).message).not.toContain('no longer in');
    expect((err as Error).message).not.toContain('re-run pull');
    expect(fake.writes()).toEqual([]);
  });

  it('its live image FAILED: names the image state', async () => {
    const { fake, root } = await pulledShots();
    const p = fake.placements.get('vl-edit-en')!.find((x) => x.image.fileName === 'home-ipad.png')!;
    p.image.state = 'REJECTED';
    await expect(pushShots(fake, root, validate)).rejects.toThrow(`which failed in en-US/${IPAD} (image REJECTED)`);
  });

  it('a copy of a pulled file: names the file that already uses the live image', async () => {
    const { fake, root, dir } = await pulledShots();
    copyFileSync(join(dir(IPAD), '01-home-ipad.png'), join(dir(IPAD), '03-home-copy.png'));
    const err = await pushShots(fake, root, validate).catch((e: Error) => e);
    expect((err as Error).message).toContain(
      `${join(dir(IPAD), '03-home-copy.png')}: is the rendition pull wrote for image`,
    );
    expect((err as Error).message).toContain('which is already used by 01-home-ipad.png; a live image can be placed once');
    expect((err as Error).message).not.toContain('no longer in');
  });

  it('a live image that left the group: still "no longer in", with re-pull advice', async () => {
    const { fake, root } = await pulledShots();
    const placements = fake.placements.get('vl-edit-en')!;
    placements.splice(placements.findIndex((p) => p.image.fileName === 'home-ipad.png'), 1);
    await expect(pushShots(fake, root, validate)).rejects.toThrow('no longer in en-US/' + IPAD);
  });
});

describe('#7 --commit with no screenshot folders', () => {
  it('on a non-editable version: no "--commit would refuse it" note and no asset library lookup', async () => {
    const fake = fakeWith().failOn('getAssetLibraryId', new Error('asset library unavailable'));
    const s = session(fake);
    expect(await pushScreenshots(s, metadataDir({ 'en-US/name.txt': 'N' }), { ...commit, version: '1.0.0' })).toBe('no-changes');
    expect(s.cap.text()).not.toContain('--commit would refuse it');
    expect(fake.callsTo('getAssetLibraryId')).toEqual([]);
    expect(s.cap.out.at(-1)).toBe(NO_CHANGES);
  });

  it('on the editable version: no asset library lookup', async () => {
    const fake = fakeWith().failOn('getAssetLibraryId', new Error('asset library unavailable'));
    expect(await pushScreenshots(session(fake), metadataDir({ 'en-US/name.txt': 'N' }), commit)).toBe('no-changes');
    expect(fake.callsTo('getAssetLibraryId')).toEqual([]);
  });
});

describe('#7 screenshots/ that is not a folder', () => {
  it('a metadata root that is a file is an error, not "not managed"', () => {
    const root = join(tempDir(), 'store');
    writeFileSync(root, 'oops');
    expect(() => readLocalScreenshots(root)).toThrow(`metadata dir ${root} does not exist or is not a folder`);
  });

  it('a metadata root that does not exist is an error, not "not managed"', () => {
    const root = join(tempDir(), 'nope');
    expect(() => readLocalScreenshots(root)).toThrow(`metadata dir ${root} does not exist or is not a folder`);
  });

  it('readLocalScreenshots reports it instead of reading it as "not managed"', () => {
    const root = metadataDir({ 'en-US/name.txt': 'N' });
    writeFileSync(join(root, 'screenshots'), 'oops');
    expect(() => readLocalScreenshots(root)).toThrow(`${join(root, 'screenshots')}: not a folder`);
  });

  it('push-screenshots refuses before any API call', async () => {
    const fake = fakeWith();
    const root = metadataDir({ 'en-US/name.txt': 'N' });
    writeFileSync(join(root, 'screenshots'), 'oops');
    await expect(pushScreenshots(session(fake), root, validate)).rejects.toThrow('not a folder');
    expect(fake.calls).toEqual([]);
  });
});

