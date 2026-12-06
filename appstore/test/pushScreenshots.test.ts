import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pushScreenshots, type ScreenshotOptions } from '../src/commands/pushScreenshots';
import { FakeAsc, type FakeSeed, IPAD_GROUP, IPHONE_GROUP } from './helpers/fakeAsc';
import { type Files, metadataDir, session, standardSeed } from './helpers/fixtures';
import { jpeg, png } from './helpers/images';

const IPH = IPHONE_GROUP.id;
const IPAD = IPAD_GROUP.id;
const LOC = 'vl-edit-en';
const phone = (tag: string) => jpeg({ width: 1290, height: 2796, tag });
const pad = (tag: string) => jpeg({ width: 2048, height: 2732, tag });
const sha16 = (b: Buffer) => createHash('sha256').update(b).digest('hex').slice(0, 16);

type LiveEntry = NonNullable<FakeSeed['placements']>[string][number];
/** A live placement holding exactly these bytes, uploaded by this CLI (sha tag) unless tagged is false. */
const live = (group: string, fileName: string, data: Buffer, tagged = true): LiveEntry => ({
  group,
  image: { fileName, data, referenceName: tagged ? `${fileName} sha256:${sha16(data)}` : fileName },
});

const P = { a: phone('a'), b: phone('b'), c: phone('c'), x: phone('x') };
const D = { a: pad('a'), b: pad('b'), c: pad('c'), x: pad('x') };

const phoneFiles = (imgs: Record<string, Buffer>, locale = 'en-US'): Files =>
  Object.fromEntries(Object.entries(imgs).map(([n, d]) => [`screenshots/${locale}/${IPH}/${n}`, d]));
const padFiles = (imgs: Record<string, Buffer>): Files =>
  Object.fromEntries(Object.entries(imgs).map(([n, d]) => [`screenshots/en-US/${IPAD}/${n}`, d]));

const liveFake = (entries: LiveEntry[], over: Partial<FakeSeed> = {}) =>
  new FakeAsc(standardSeed({ placements: { [LOC]: entries }, ...over }));

const fast = { sleep: async () => {}, pollMs: 1 };
const commit: ScreenshotOptions = { commit: true, ...fast };
const validate: ScreenshotOptions = { commit: false, ...fast };

describe('push-screenshots: diff', () => {
  it('identical live set (name+size+sha tag) -> No changes, zero writes', async () => {
    const fake = liveFake([live(IPH, '01.jpg', P.a), live(IPH, '02.jpg', P.b)]);
    const s = session(fake);
    const outcome = await pushScreenshots(s, metadataDir(phoneFiles({ '01.jpg': P.a, '02.jpg': P.b })), commit);
    expect(outcome).toBe('no-changes');
    expect(fake.writes()).toEqual([]);
    expect(s.cap.out).toContain('version 2.0.0 [PREPARE_FOR_SUBMISSION]: 2 screenshot(s) already match, skipped');
    expect(s.cap.out.some((l) => l.startsWith('No changes'))).toBe(true);
  });

  it('untagged live image with same name+size counts as the same image', async () => {
    const fake = liveFake([live(IPH, '01.jpg', P.a, false)]);
    expect(await pushScreenshots(session(fake), metadataDir(phoneFiles({ '01.jpg': P.a })), commit)).toBe('no-changes');
    expect(fake.writes()).toEqual([]);
  });

  it('same name+size but a different sha tag is treated as changed', async () => {
    expect(P.a.length).toBe(P.x.length);
    const fake = liveFake([live(IPH, '01.jpg', P.x)]);
    await pushScreenshots(session(fake), metadataDir(phoneFiles({ '01.jpg': P.a })), commit);
    expect(fake.writes()).toEqual(['uploadImage', 'deletePlacement', 'createScreenshotPlacement', 'orderPlacements']);
  });

  it('same images in a different order -> only orderPlacements, final order = filename order', async () => {
    const fake = liveFake([live(IPH, '02.jpg', P.b), live(IPH, '01.jpg', P.a)]);
    const s = session(fake);
    await pushScreenshots(s, metadataDir(phoneFiles({ '01.jpg': P.a, '02.jpg': P.b })), commit);
    expect(fake.writes()).toEqual(['orderPlacements']);
    expect(fake.livePlacementNames(LOC, IPH)).toEqual(['01.jpg', '02.jpg']);
    expect(s.cap.out).toContain(`  en-US/${IPH}: order 2: 01.jpg, 02.jpg (live now 2)`);
    expect(s.cap.out.at(-1)).toBe('COMMITTED 1 change(s); a re-read confirms App Store Connect matches.');
  });

  it('validate-only with a change prints the plan and writes nothing', async () => {
    const fake = liveFake([live(IPH, '01.jpg', P.a), live(IPH, '02.jpg', P.x)]);
    const s = session(fake);
    const outcome = await pushScreenshots(s, metadataDir(phoneFiles({ '01.jpg': P.a, '02.jpg': P.b })), validate);
    expect(outcome).toBe('validated');
    expect(fake.writes()).toEqual([]);
    expect(s.cap.out).toContain(`  en-US/${IPH}: upload 1 (02.jpg); remove 1 live (02.jpg); order 2: 01.jpg, 02.jpg (live now 2)`);
    expect(fake.livePlacementNames(LOC, IPH)).toEqual(['01.jpg', '02.jpg']);
  });
});

describe('push-screenshots: commit write sequence', () => {
  it('one image replaced -> upload (tagged), delete old, create, order; final order = filenames', async () => {
    const fake = liveFake([live(IPH, '01.jpg', P.a), live(IPH, '02.jpg', P.x), live(IPH, '03.jpg', P.c)]);
    const oldId = fake.placements.get(LOC)![1]!.id;
    const s = session(fake);
    await pushScreenshots(s, metadataDir(phoneFiles({ '01.jpg': P.a, '02.jpg': P.b, '03.jpg': P.c })), commit);
    expect(fake.writes()).toEqual(['uploadImage', 'deletePlacement', 'createScreenshotPlacement', 'orderPlacements']);
    expect(fake.callsTo('uploadImage')[0]!.args).toEqual(['lib-1', '02.jpg', `02.jpg sha256:${sha16(P.b)}`, P.b.length]);
    expect(fake.callsTo('deletePlacement')[0]!.args).toEqual([oldId]);
    expect(fake.callsTo('createScreenshotPlacement')[0]!.args.slice(0, 2)).toEqual([LOC, IPH]);
    expect(fake.livePlacementNames(LOC, IPH)).toEqual(['01.jpg', '02.jpg', '03.jpg']);
    const liveB = fake.placements.get(LOC)!.find((p) => p.image.fileName === '02.jpg')!;
    expect(liveB.image.referenceName).toBe(`02.jpg sha256:${sha16(P.b)}`);
    expect(s.cap.out.at(-1)).toBe('COMMITTED 1 change(s); a re-read confirms App Store Connect matches.');
  });

  it('a second run after a commit is No changes', async () => {
    const fake = liveFake([live(IPH, '01.jpg', P.x)]);
    const root = metadataDir(phoneFiles({ '01.jpg': P.a, '02.jpg': P.b }));
    await pushScreenshots(session(fake), root, commit);
    const n = fake.writes().length;
    expect(await pushScreenshots(session(fake), root, commit)).toBe('no-changes');
    expect(fake.writes().length).toBe(n);
  });

  it('every upload happens before any deletePlacement, deletes before creates', async () => {
    const fake = liveFake([live(IPH, '01.jpg', P.x), live(IPH, '02.jpg', P.x)]);
    await pushScreenshots(session(fake), metadataDir(phoneFiles({ '01.jpg': P.a, '02.jpg': P.b })), commit);
    expect(fake.writes()).toEqual([
      'uploadImage',
      'uploadImage',
      'deletePlacement',
      'deletePlacement',
      'createScreenshotPlacement',
      'createScreenshotPlacement',
      'orderPlacements',
    ]);
  });

  it('a failed upload leaves the live placements untouched and reports nothing applied', async () => {
    const fake = liveFake([live(IPH, '01.jpg', P.a), live(IPH, '02.jpg', P.x)]).failOn('uploadImage', new Error('HTTP 500'));
    await expect(
      pushScreenshots(session(fake), metadataDir(phoneFiles({ '01.jpg': P.a, '02.jpg': P.b })), commit),
    ).rejects.toThrow(/change 1\/1 failed: .*HTTP 500\n  applied before the failure: none/);
    expect(fake.writes()).toEqual(['uploadImage']);
    expect(fake.livePlacementNames(LOC, IPH)).toEqual(['01.jpg', '02.jpg']);
  });

  it('a full iPad group (maxCount 3) can have one image replaced: delete runs before create', async () => {
    const fake = liveFake([live(IPAD, '01.jpg', D.a), live(IPAD, '02.jpg', D.x), live(IPAD, '03.jpg', D.c)]);
    await pushScreenshots(session(fake), metadataDir(padFiles({ '01.jpg': D.a, '02.jpg': D.b, '03.jpg': D.c })), commit);
    expect(fake.writes()).toEqual(['uploadImage', 'deletePlacement', 'createScreenshotPlacement', 'orderPlacements']);
    expect(fake.livePlacementNames(LOC, IPAD)).toEqual(['01.jpg', '02.jpg', '03.jpg']);
  });

  it('a full iPad group can be replaced entirely', async () => {
    const fake = liveFake([live(IPAD, 'o1.jpg', D.x), live(IPAD, 'o2.jpg', pad('y')), live(IPAD, 'o3.jpg', pad('z'))]);
    await pushScreenshots(session(fake), metadataDir(padFiles({ '01.jpg': D.a, '02.jpg': D.b, '03.jpg': D.c })), commit);
    expect(fake.livePlacementNames(LOC, IPAD)).toEqual(['01.jpg', '02.jpg', '03.jpg']);
    expect(fake.callsTo('deletePlacement')).toHaveLength(3);
  });

  it('a second group failing reports the first group as applied', async () => {
    const fake = liveFake([]);
    const realUpload = fake.uploadImage.bind(fake);
    let n = 0;
    fake.uploadImage = async (...args) => {
      if (++n === 2) throw new Error('HTTP 500');
      return realUpload(...args);
    };
    await expect(
      pushScreenshots(session(fake), metadataDir({ ...padFiles({ '01.jpg': D.a }), ...phoneFiles({ '01.jpg': P.a }) }), commit),
    ).rejects.toThrow(
      new RegExp(`change 2/2 failed: en-US/${IPH}: .*HTTP 500\\n  applied before the failure:\\n    en-US/${IPAD}: .*\\n  not applied: none`),
    );
    expect(fake.livePlacementNames(LOC, IPAD)).toEqual(['01.jpg']);
    expect(fake.livePlacementNames(LOC, IPH)).toEqual([]);
  });
});

describe('push-screenshots: image processing', () => {
  it('polls getImage until processed (processingPolls 3)', async () => {
    const fake = liveFake([]);
    fake.processingPolls = 3;
    let sleeps = 0;
    await pushScreenshots(session(fake), metadataDir(phoneFiles({ '01.jpg': P.a })), {
      ...commit,
      sleep: async () => void sleeps++,
    });
    expect(fake.callsTo('getImage')).toHaveLength(3);
    expect(sleeps).toBe(3);
    expect(fake.livePlacementNames(LOC, IPH)).toEqual(['01.jpg']);
  });

  it('processedState FAILED -> error names the stateDetails, no placement created or deleted', async () => {
    const fake = liveFake([live(IPH, '01.jpg', P.x)]);
    fake.processedState = 'FAILED';
    await expect(pushScreenshots(session(fake), metadataDir(phoneFiles({ '01.jpg': P.a })), commit)).rejects.toThrow(
      /en-US\/IPHONE_DYNAMIC_ISLAND_LARGE_PROFILE\/01\.jpg: App Store Connect could not process image img-\d+ \(FAILED\): IMAGE_INVALID: bad pixels/,
    );
    expect(fake.writes()).toEqual(['uploadImage']);
    expect(fake.callsTo('createScreenshotPlacement')).toEqual([]);
    expect(fake.livePlacementNames(LOC, IPH)).toEqual(['01.jpg']);
  });

  it('processing that never finishes times out after timeoutMs, nothing placed', async () => {
    const fake = liveFake([]);
    fake.processingPolls = 1_000;
    await expect(
      pushScreenshots(session(fake), metadataDir(phoneFiles({ '01.jpg': P.a })), { ...commit, timeoutMs: 3, pollMs: 1 }),
    ).rejects.toThrow(/01\.jpg: image img-\d+ still UPLOAD_COMPLETE after 0s/);
    expect(fake.callsTo('getImage')).toHaveLength(3);
    expect(fake.callsTo('createScreenshotPlacement')).toEqual([]);
  });

  it('an ok orderPlacements that changed nothing fails the run on the re-read', async () => {
    const fake = liveFake([live(IPH, '02.jpg', P.b), live(IPH, '01.jpg', P.a)]);
    fake.ignoreOrdering = true;
    await expect(
      pushScreenshots(session(fake), metadataDir(phoneFiles({ '01.jpg': P.a, '02.jpg': P.b })), commit),
    ).rejects.toThrow(`en-US/${IPH}: after the push App Store Connect shows 2 placement(s) in a different order than planned`);
  });

  it('an ignored ordering after a new upload also fails the run', async () => {
    const fake = liveFake([live(IPH, '02.jpg', P.b)]);
    fake.ignoreOrdering = true;
    await expect(
      pushScreenshots(session(fake), metadataDir(phoneFiles({ '01.jpg': P.a, '02.jpg': P.b })), commit),
    ).rejects.toThrow('in a different order than planned');
  });

  it('a failed placement listing is an error, not an empty group to fill', async () => {
    const fake = liveFake([live(IPH, '01.jpg', P.a)]).failOn('listScreenshotPlacements', new Error('HTTP 503'));
    await expect(pushScreenshots(session(fake), metadataDir(phoneFiles({ '01.jpg': P.a })), commit)).rejects.toThrow('HTTP 503');
    expect(fake.writes()).toEqual([]);
  });

  // Bug: sameImage/planSet ignore placement and image state, so a FAILED live screenshot whose file matches
  // is "kept" and the push reports No changes; re-running push-screenshots can never repair it.
  it('a FAILED live placement of the same file is re-uploaded, not kept', async () => {
    const fake = liveFake([live(IPH, '01.jpg', P.a)]);
    const pl = fake.placements.get(LOC)![0]!;
    pl.state = 'FAILED';
    pl.image.state = 'FAILED';
    expect(await pushScreenshots(session(fake), metadataDir(phoneFiles({ '01.jpg': P.a })), commit)).not.toBe('no-changes');
  });
});

describe('push-screenshots: local checks before any API write', () => {
  const expectNoWrites = (fake: FakeAsc) => {
    expect(fake.writes()).toEqual([]);
    expect(fake.methods()).not.toContain('listVersions');
  };

  it('wrong dimensions', async () => {
    const fake = liveFake([]);
    await expect(
      pushScreenshots(session(fake), metadataDir(phoneFiles({ '01.jpg': jpeg({ width: 1080, height: 1920 }) })), commit),
    ).rejects.toThrow(/01\.jpg: 1080x1920 \.jpg fits no IPHONE_DYNAMIC_ISLAND_LARGE_PROFILE spec \(allowed: 1290x2796, 2796x1290\)/);
    expectNoWrites(fake);
  });

  it('transparent pixels', async () => {
    const fake = liveFake([]);
    const alpha = png({ width: 1290, height: 2796, colorType: 6, transparentPixel: true });
    await expect(pushScreenshots(session(fake), metadataDir(phoneFiles({ '01.png': alpha })), commit)).rejects.toThrow(
      `has transparent pixels (${IPH} screenshots must be opaque)`,
    );
    expectNoWrites(fake);
  });

  it('more images than maxCount', async () => {
    const fake = liveFake([]);
    await expect(
      pushScreenshots(session(fake), metadataDir(padFiles({ '1.jpg': D.a, '2.jpg': D.b, '3.jpg': D.c, '4.jpg': D.x })), commit),
    ).rejects.toThrow(`en-US/${IPAD}: 4 screenshots (max 3 for ${IPAD})`);
    expectNoWrites(fake);
  });

  it('unknown group name lists the valid groups', async () => {
    const fake = liveFake([]);
    await expect(
      pushScreenshots(session(fake), metadataDir({ 'screenshots/en-US/IPHONE_65/01.jpg': P.a }), commit),
    ).rejects.toThrow(`unknown placement group IPHONE_65; App Store screenshot groups are: ${IPAD}, ${IPH}`);
    expectNoWrites(fake);
  });

  it('all problems of a run are listed in one error', async () => {
    const fake = liveFake([]);
    const root = metadataDir({
      ...phoneFiles({ '01.jpg': jpeg({ width: 10, height: 10 }) }),
      ...padFiles({ '1.jpg': D.a, '2.jpg': D.b, '3.jpg': D.c, '4.jpg': D.x }),
    });
    const err = await pushScreenshots(session(fake), root, commit).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/^screenshots failed local checks:\n  - .*4 screenshots.*\n  - .*10x10/s);
  });
});

describe('push-screenshots: refusals and notes', () => {
  it('locale folder whose version localization does not exist -> error, no writes', async () => {
    const fake = liveFake([]);
    await expect(pushScreenshots(session(fake), metadataDir(phoneFiles({ '01.jpg': P.a }, 'de-DE')), commit)).rejects.toThrow(
      'version 2.0.0 has no localization for de-DE; add it with push-listing first',
    );
    expect(fake.writes()).toEqual([]);
  });

  it('a live group with no local folder gets a note and is left untouched', async () => {
    const fake = liveFake([live(IPH, '01.jpg', P.a), live(IPAD, '01.jpg', D.a)]);
    const s = session(fake);
    expect(await pushScreenshots(s, metadataDir(phoneFiles({ '01.jpg': P.a })), commit)).toBe('no-changes');
    expect(s.cap.out).toContain(`note: live group en-US/${IPAD} has no local folder; left unchanged`);
    expect(fake.livePlacementNames(LOC, IPAD)).toEqual(['01.jpg']);
    expect(fake.writes()).toEqual([]);
  });

  it('no editable version -> error, no writes', async () => {
    const fake = new FakeAsc(standardSeed({ versions: [standardSeed().versions![1]!] }));
    await expect(pushScreenshots(session(fake), metadataDir(phoneFiles({ '01.jpg': P.a })), commit)).rejects.toThrow(
      'no editable version',
    );
    expect(fake.writes()).toEqual([]);
  });

  it('--version naming the live version -> not editable', async () => {
    const fake = liveFake([]);
    await expect(
      pushScreenshots(session(fake), metadataDir(phoneFiles({ '01.jpg': P.a })), { ...commit, version: '1.0.0' }),
    ).rejects.toThrow('push-screenshots: version 1.0.0 is READY_FOR_DISTRIBUTION, not editable');
    expect(fake.writes()).toEqual([]);
  });

  it('empty group folder -> error before any API call', async () => {
    const fake = liveFake([]);
    const root = metadataDir();
    mkdirSync(join(root, 'screenshots', 'en-US', IPH), { recursive: true });
    await expect(pushScreenshots(session(fake), root, commit)).rejects.toThrow(
      `empty; delete the folder to leave ${IPH} alone (a group cannot be emptied)`,
    );
    expect(fake.calls).toEqual([]);
  });

  it('no screenshots dir -> No changes, live left alone', async () => {
    const fake = liveFake([live(IPH, '01.jpg', P.a)]);
    const s = session(fake);
    expect(await pushScreenshots(s, metadataDir({ 'en-US/name.txt': 'x' }), commit)).toBe('no-changes');
    expect(s.cap.out).toContain(`note: live group en-US/${IPH} has no local folder; left unchanged`);
    expect(fake.writes()).toEqual([]);
  });
});
