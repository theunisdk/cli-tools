import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pull } from '../src/commands/pull';
import { pushScreenshots, type ScreenshotOptions } from '../src/commands/pushScreenshots';
import type { RefData } from '../src/api';
import { FAKE_REF_DATA, FakeAsc, IPAD_GROUP, IPHONE_GROUP } from './helpers/fakeAsc';
import { session, standardSeed, tempDir } from './helpers/fixtures';
import { jpeg, png } from './helpers/images';

const IPH = IPHONE_GROUP.id;
const IPAD = IPAD_GROUP.id;
const phone = (tag: string) => jpeg({ width: 1290, height: 2796, tag });
const pad = (tag: string) => jpeg({ width: 2048, height: 2732, tag });

const fast = { sleep: async () => {}, pollMs: 1 };
const validate: ScreenshotOptions = { commit: false, ...fast };
const commit: ScreenshotOptions = { commit: true, ...fast };

/** Live screenshots uploaded elsewhere (no sha tag), named like App Store Connect shows them. */
const liveSet = (locId: string) => ({
  [locId]: [
    { group: IPH, image: { fileName: 'login-1290x2796.png', data: phone('login') } },
    { group: IPH, image: { fileName: 'play-1290x2796.png', data: phone('play') } },
    { group: IPH, image: { fileName: 'rules-1290x2796.png', data: phone('rules') } },
    { group: IPAD, image: { fileName: 'home-ipad.png', data: pad('home') } },
    { group: IPAD, image: { fileName: 'play-ipad.png', data: pad('play') } },
  ],
});

async function pulled(over: { version?: string; refData?: RefData } = {}) {
  const fake = new FakeAsc(standardSeed({ placements: { ...liveSet('vl-edit-en'), ...liveSet('vl-live-en') }, refData: over.refData }));
  const root = join(tempDir(), 'store');
  await pull(session(fake), root, { screenshots: true, version: over.version });
  fake.calls.length = 0;
  const dir = (group: string) => join(root, 'screenshots', 'en-US', group);
  return { fake, root, dir, files: (group: string) => readdirSync(dir(group)).filter((f) => f.endsWith('.png')).sort() };
}

async function push(fake: FakeAsc, root: string, opts: ScreenshotOptions) {
  const s = session(fake);
  const outcome = await pushScreenshots(s, root, opts);
  return { outcome, out: s.cap.out, changes: s.cap.out.filter((l) => l.startsWith('  en-US/')) };
}

describe('pull --screenshots, then push-screenshots', () => {
  it('right after a pull: No changes, validate-only and --commit, zero writes', async () => {
    const { fake, root, files } = await pulled();
    expect(files(IPH)).toEqual(['01-login-1290x2796.png', '02-play-1290x2796.png', '03-rules-1290x2796.png']);
    const v = await push(fake, root, validate);
    expect(v.outcome).toBe('no-changes');
    expect(v.out).toContain('version 2.0.0 [PREPARE_FOR_SUBMISSION]: 5 screenshot(s) already match, skipped');
    expect(v.out.at(-1)).toBe('No changes: live App Store Connect already matches. Nothing to apply.');
    expect((await push(fake, root, commit)).outcome).toBe('no-changes');
    expect(fake.writes()).toEqual([]);
  });

  it('one edited file: exactly one upload and one remove in that group', async () => {
    const { fake, root, dir } = await pulled();
    writeFileSync(join(dir(IPH), '02-play-1290x2796.png'), png({ width: 1290, height: 2796, shade: 7 }));
    const v = await push(fake, root, validate);
    expect(v.changes).toEqual([
      `  en-US/${IPH}: upload 1 (02-play-1290x2796.png); remove 1 live (play-1290x2796.png); ` +
        'order 3: 01-login-1290x2796.png, 02-play-1290x2796.png, 03-rules-1290x2796.png (live now 3)',
    ]);
    expect(v.out).toContain('version 2.0.0 [PREPARE_FOR_SUBMISSION]: 2 screenshot(s) already match, skipped');
    await push(fake, root, commit);
    expect(fake.writes()).toEqual(['uploadImage', 'deletePlacement', 'createScreenshotPlacement', 'orderPlacements']);
    expect(fake.livePlacementNames('vl-edit-en', IPH)).toEqual(['login-1290x2796.png', '02-play-1290x2796.png', 'rules-1290x2796.png']);
    expect((await push(fake, root, validate)).outcome).toBe('no-changes');
  });

  it('one added file: exactly one upload, nothing removed', async () => {
    const { fake, root, dir } = await pulled();
    writeFileSync(join(dir(IPH), '04-new.png'), png({ width: 1290, height: 2796, shade: 9 }));
    const v = await push(fake, root, validate);
    expect(v.changes).toEqual([
      `  en-US/${IPH}: upload 1 (04-new.png); ` +
        'order 4: 01-login-1290x2796.png, 02-play-1290x2796.png, 03-rules-1290x2796.png, 04-new.png (live now 3)',
    ]);
    await push(fake, root, commit);
    expect(fake.writes()).toEqual(['uploadImage', 'createScreenshotPlacement', 'orderPlacements']);
  });

  it('one removed file: exactly one remove, nothing uploaded', async () => {
    const { fake, root, dir } = await pulled();
    rmSync(join(dir(IPH), '02-play-1290x2796.png'));
    const v = await push(fake, root, validate);
    expect(v.changes).toEqual([
      `  en-US/${IPH}: remove 1 live (play-1290x2796.png); order 2: 01-login-1290x2796.png, 03-rules-1290x2796.png (live now 3)`,
    ]);
    await push(fake, root, commit);
    expect(fake.writes()).toEqual(['deletePlacement', 'orderPlacements']);
    expect(fake.livePlacementNames('vl-edit-en', IPH)).toEqual(['login-1290x2796.png', 'rules-1290x2796.png']);
  });

  it('one reordered (renamed) file: only a new order', async () => {
    const { fake, root, dir } = await pulled();
    renameSync(join(dir(IPH), '01-login-1290x2796.png'), join(dir(IPH), '04-login-1290x2796.png'));
    const v = await push(fake, root, validate);
    expect(v.changes).toEqual([
      `  en-US/${IPH}: order 3: 02-play-1290x2796.png, 03-rules-1290x2796.png, 04-login-1290x2796.png (live now 3)`,
    ]);
    await push(fake, root, commit);
    expect(fake.writes()).toEqual(['orderPlacements']);
    expect(fake.livePlacementNames('vl-edit-en', IPH)).toEqual(['play-1290x2796.png', 'rules-1290x2796.png', 'login-1290x2796.png']);
  });

  it('without pulled.json the renditions are new images (the manifest is what maps them)', async () => {
    const { fake, root, dir } = await pulled();
    rmSync(join(dir(IPAD), 'pulled.json'));
    const v = await push(fake, root, validate);
    expect(v.changes).toEqual([
      `  en-US/${IPAD}: upload 2 (01-home-ipad.png, 02-play-ipad.png); remove 2 live (home-ipad.png, play-ipad.png); ` +
        'order 2: 01-home-ipad.png, 02-play-ipad.png (live now 2)',
    ]);
  });

  it('a rendition whose live image is gone is never uploaded: an error that names it', async () => {
    const { fake, root, dir } = await pulled();
    const placements = fake.placements.get('vl-edit-en')!;
    const gone = placements.splice(placements.findIndex((p) => p.image.fileName === 'home-ipad.png'), 1)[0]!;
    await expect(push(fake, root, validate)).rejects.toThrow(
      `${join(dir(IPAD), '01-home-ipad.png')}: is the rendition pull wrote for image ${gone.image.id}, which is no longer in en-US/${IPAD}; ` +
        'replace it with the original, or re-run pull --screenshots',
    );
    writeFileSync(join(dir(IPAD), '01-home-ipad.png'), png({ width: 2048, height: 2732, shade: 3 }));
    expect((await push(fake, root, validate)).changes).toEqual([
      `  en-US/${IPAD}: upload 1 (01-home-ipad.png); order 2: 01-home-ipad.png, 02-play-ipad.png (live now 1)`,
    ]);
    expect(fake.writes()).toEqual([]);
  });

  it('kept renditions skip the upload spec checks; an edited file still gets them', async () => {
    const jpgOnly = (g: typeof IPHONE_GROUP) => ({ ...g, specs: g.specs.map((x) => ({ ...x, fileExtensions: ['.jpg'] })) });
    const refData: RefData = { screenshotGroups: new Map([...FAKE_REF_DATA.screenshotGroups].map(([k, g]) => [k, jpgOnly(g)])) };
    const { fake, root, dir } = await pulled({ refData });
    expect((await push(fake, root, validate)).outcome).toBe('no-changes');
    writeFileSync(join(dir(IPH), '02-play-1290x2796.png'), png({ width: 1290, height: 2796, shade: 7 }));
    await expect(push(fake, root, validate)).rejects.toThrow('02-play-1290x2796.png: .png is not allowed');
  });

  it('a pull interrupted mid-swap is an error, not an unmanaged group', async () => {
    const { fake, root, dir } = await pulled();
    renameSync(dir(IPAD), join(root, 'screenshots', 'en-US', `.${IPAD}.pulling`));
    await expect(push(fake, root, validate)).rejects.toThrow(`.${IPAD}.pulling: left by an interrupted pull`);
  });

  it('a re-pull over a leftover staging folder replaces it', async () => {
    const { root } = await pulled();
    mkdirSync(join(root, 'screenshots', 'en-US', `.${IPAD}.pulling`));
    const fake = new FakeAsc(standardSeed({ placements: liveSet('vl-edit-en') }));
    await pull(session(fake), root, { screenshots: true });
    expect(readdirSync(join(root, 'screenshots', 'en-US')).sort()).toEqual([IPAD, IPH]);
    expect((await push(fake, root, validate)).outcome).toBe('no-changes');
  });
});

describe('push-screenshots: what is not managed', () => {
  it('no screenshots/ dir: No changes, exit-0 outcome, every live group noted', async () => {
    const { fake, root } = await pulled();
    rmSync(join(root, 'screenshots'), { recursive: true });
    for (const opts of [validate, commit]) {
      const v = await push(fake, root, opts);
      expect(v.outcome).toBe('no-changes');
      expect(v.out).toContain(`note: no screenshot groups under ${root}/screenshots/: screenshots are not managed here`);
      expect(v.out).toContain(`note: live group en-US/${IPH} has no local folder; left unchanged`);
      expect(v.out).toContain(`note: live group en-US/${IPAD} has no local folder; left unchanged`);
    }
    expect(fake.writes()).toEqual([]);
  });

  it('no screenshots/ dir with --commit and no editable version: No changes', async () => {
    const { fake, root } = await pulled({ version: '1.0.0' });
    rmSync(join(root, 'screenshots'), { recursive: true });
    fake.versions = fake.versions.filter((v) => v.versionString === '1.0.0');
    expect((await push(fake, root, commit)).outcome).toBe('no-changes');
    expect(fake.writes()).toEqual([]);
  });

  it('no folder for a group: that group is left alone, the other still diffed', async () => {
    const { fake, root, dir } = await pulled();
    rmSync(dir(IPAD), { recursive: true });
    rmSync(join(dir(IPH), '03-rules-1290x2796.png'));
    const v = await push(fake, root, validate);
    expect(v.out).toContain(`note: live group en-US/${IPAD} has no local folder; left unchanged`);
    expect(v.changes).toHaveLength(1);
    expect(v.changes[0]).toMatch(new RegExp(`^  en-US/${IPH}: remove 1 live \\(rules-1290x2796.png\\)`));
  });

  it('no folder for a locale: its live groups are left alone', async () => {
    const { fake, root } = await pulled();
    rmSync(join(root, 'screenshots', 'en-US'), { recursive: true });
    const v = await push(fake, root, validate);
    expect(v.outcome).toBe('no-changes');
    expect(v.out).toContain(`note: live group en-US/${IPH} has no local folder; left unchanged`);
  });

  it('a misspelt group folder is an error, not an unmanaged group', async () => {
    const { fake, root, dir } = await pulled();
    renameSync(dir(IPAD), join(root, 'screenshots', 'en-US', 'IPAD_13_PROFLE'));
    await expect(push(fake, root, validate)).rejects.toThrow('unknown placement group IPAD_13_PROFLE');
    renameSync(join(root, 'screenshots', 'en-US', 'IPAD_13_PROFLE'), join(root, 'screenshots', 'en-US', 'ipad_13_profile'));
    await expect(push(fake, root, validate)).rejects.toThrow('screenshots/en-US/ipad_13_profile');
    expect(fake.writes()).toEqual([]);
  });

  it('a misspelt locale folder is an error', async () => {
    const { fake, root } = await pulled();
    renameSync(join(root, 'screenshots', 'en-US'), join(root, 'screenshots', 'en_US'));
    await expect(push(fake, root, validate)).rejects.toThrow('screenshots/en_US');
  });
});

describe('push-screenshots on a version that is not editable', () => {
  it('validate-only diffs it read-only; --commit refuses it', async () => {
    const { fake, root } = await pulled({ version: '1.0.0' });
    const v = await push(fake, root, { ...validate, version: '1.0.0' });
    expect(v.outcome).toBe('no-changes');
    expect(v.out).toContain('note: version 1.0.0 is READY_FOR_DISTRIBUTION, not editable: diff only, --commit would refuse it');
    expect(v.out).toContain('version 1.0.0 [READY_FOR_DISTRIBUTION]: 5 screenshot(s) already match, skipped');
    await expect(push(fake, root, { ...commit, version: '1.0.0' })).rejects.toThrow(
      'push-screenshots: version 1.0.0 is READY_FOR_DISTRIBUTION, not editable',
    );
    expect(fake.writes()).toEqual([]);
  });

  it('validate-only with no editable version diffs the live one', async () => {
    const { fake, root } = await pulled({ version: '1.0.0' });
    fake.versions = fake.versions.filter((v) => v.versionString === '1.0.0');
    expect((await push(fake, root, validate)).outcome).toBe('no-changes');
    await expect(push(fake, root, commit)).rejects.toThrow('no editable version');
  });
});
