import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AppInfo, Version } from '../src/api';
import { pull } from '../src/commands/pull';
import { sha256 } from '../src/metadata';
import { IPAD_GROUP, IPHONE_GROUP } from './helpers/fakeAsc';
import { appRepo, EDIT_LOC, fakeWith, type Files, matchingFiles, REVIEW, runCli, session, standardSeed, tempDir, writeFiles } from './helpers/fixtures';

const seed = standardSeed();
const [EDIT, LIVE] = seed.versions as [Version, Version];
const [INFO_EDIT, INFO_LIVE] = seed.appInfos as [AppInfo, AppInfo];

/** Every file under root, relative path -> text. */
function readTree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else out[relative(root, path)] = readFileSync(path, 'utf8');
    }
  };
  walk(root);
  return out;
}

/** A dir that does not exist yet, so "nothing written" means it is still absent. */
const freshDir = () => join(tempDir(), 'store');

const EMPTY_CATEGORY_FILES: Files = {
  'primary_second_sub_category.txt': '\n',
  'secondary_category.txt': '\n',
  'secondary_first_sub_category.txt': '\n',
  'secondary_second_sub_category.txt': '\n',
};

describe('pull', () => {
  it('writes every file from the editable version, empty files for empty values', async () => {
    const fake = fakeWith();
    const root = freshDir();
    const s = session(fake);
    await pull(s, root, {});
    expect(readTree(root)).toEqual({ ...matchingFiles(), ...EMPTY_CATEGORY_FILES });
    expect(s.cap.out).toEqual([
      'en-US: app info + version 2.0.0 written',
      `pulled 1 locale(s) of version 2.0.0 [PREPARE_FOR_SUBMISSION] (appInfo PREPARE_FOR_SUBMISSION) into ${root}`,
    ]);
    expect(fake.writes()).toEqual([]);
  });

  it('uses the editable appInfo for the editable version', async () => {
    const fake = fakeWith({
      appInfoLocalizations: {
        'info-edit': [{ id: 'ail-edit-en', locale: 'en-US', name: 'Next Name', subtitle: 'Sub', privacyPolicyUrl: '' }],
        'info-live': [{ id: 'ail-live-en', locale: 'en-US', name: 'Live Name', subtitle: 'Sub', privacyPolicyUrl: '' }],
      },
    });
    const root = freshDir();
    await pull(session(fake), root, {});
    expect(readFileSync(join(root, 'en-US/name.txt'), 'utf8')).toBe('Next Name\n');
    expect(fake.callsTo('listAppInfoLocalizations').map((c) => c.args)).toEqual([['info-edit']]);
  });

  it('with no editable version, pulls the live version and the live appInfo, with a note', async () => {
    const fake = fakeWith({
      versions: [LIVE],
      appInfos: [INFO_LIVE],
      versionLocalizations: { 'ver-live': [{ ...EDIT_LOC, id: 'vl-live-en', description: 'Live desc', whatsNew: 'Old' }] },
    });
    const root = freshDir();
    const s = session(fake);
    await pull(s, root, {});
    expect(s.cap.err).toContain('note: no editable version; pulling live version 1.0.0');
    expect(readFileSync(join(root, 'en-US/description.txt'), 'utf8')).toBe('Live desc\n');
    expect(readFileSync(join(root, 'en-US/release_notes.txt'), 'utf8')).toBe('Old\n');
    expect(fake.callsTo('getReviewDetail').map((c) => c.args)).toEqual([['rd-live']]);
    expect(s.cap.out.at(-1)).toBe(`pulled 1 locale(s) of version 1.0.0 [READY_FOR_DISTRIBUTION] (appInfo READY_FOR_DISTRIBUTION) into ${root}`);
  });

  it('--version picks that version and the appInfo for its role, without the live-fallback note', async () => {
    const fake = fakeWith({
      appInfoLocalizations: {
        'info-edit': [{ id: 'ail-edit-en', locale: 'en-US', name: 'Next Name', subtitle: '', privacyPolicyUrl: '' }],
        'info-live': [{ id: 'ail-live-en', locale: 'en-US', name: 'Live Name', subtitle: '', privacyPolicyUrl: '' }],
      },
    });
    const root = freshDir();
    const s = session(fake);
    await pull(s, root, { version: '1.0.0' });
    expect(readFileSync(join(root, 'en-US/name.txt'), 'utf8')).toBe('Live Name\n');
    expect(readFileSync(join(root, 'en-US/release_notes.txt'), 'utf8')).toBe('Old\n');
    expect(s.cap.err.some((l) => l.startsWith('note: no editable version'))).toBe(false);
  });

  it('--version that names no version fails and writes nothing', async () => {
    const root = freshDir();
    await expect(pull(session(fakeWith()), root, { version: '9.9.9' })).rejects.toThrow(
      "no version 9.9.9 among the app's 2 iOS versions (2.0.0, 1.0.0)",
    );
    expect(existsSync(root)).toBe(false);
  });

  it('falls back to the live appInfo for an editable version when no appInfo is editable', async () => {
    const fake = fakeWith({ appInfos: [INFO_LIVE] });
    const root = freshDir();
    const s = session(fake);
    await pull(s, root, {});
    expect(fake.callsTo('listAppInfoLocalizations').map((c) => c.args)).toEqual([['info-live']]);
    expect(s.cap.out.at(-1)).toContain('(appInfo READY_FOR_DISTRIBUTION)');
  });

  it('no appInfos at all is an error, not an empty listing', async () => {
    const root = freshDir();
    await expect(pull(session(fakeWith({ appInfos: [] })), root, {})).rejects.toThrow('App Store Connect returned no appInfos for the app');
    expect(existsSync(root)).toBe(false);
  });

  it('two editable appInfos is an error', async () => {
    const fake = fakeWith({ appInfos: [INFO_EDIT, { ...INFO_EDIT, id: 'info-2', state: 'REJECTED' }] });
    await expect(pull(session(fake), freshDir(), {})).rejects.toThrow('more than one appInfo in states PREPARE_FOR_SUBMISSION, REJECTED');
  });

  it('reads everything before writing: a late read failure leaves the dir absent', async () => {
    const fake = fakeWith().failOn('getReviewDetail', new Error('HTTP 500 on review detail'));
    const root = freshDir();
    await expect(pull(session(fake), root, {})).rejects.toThrow('HTTP 500 on review detail');
    expect(existsSync(root)).toBe(false);
  });

  it('reads everything before writing: a failed screenshot download leaves an existing dir untouched', async () => {
    const fake = fakeWith({ placements: { 'vl-edit-en': [{ group: IPHONE_GROUP.id, image: { fileName: 'a.png' } }] } }).failOn(
      'download',
      new Error('download 503'),
    );
    const root = tempDir();
    writeFiles(root, { 'en-US/description.txt': 'Local only\n' });
    await expect(pull(session(fake), root, { screenshots: true })).rejects.toThrow('download 503');
    expect(readTree(root)).toEqual({ 'en-US/description.txt': 'Local only\n' });
  });

  it('errors when App Store Connect returns no localizations at all', async () => {
    const fake = fakeWith({ appInfoLocalizations: {}, versionLocalizations: {} });
    const root = freshDir();
    await expect(pull(session(fake), root, {})).rejects.toThrow(
      'App Store Connect returned no localizations for version 2.0.0: nothing to pull',
    );
    expect(existsSync(root)).toBe(false);
  });

  it('a version with only app info localizations says so per locale', async () => {
    const fake = fakeWith({ versionLocalizations: {} });
    const root = freshDir();
    const s = session(fake);
    await pull(s, root, {});
    expect(s.cap.out[0]).toBe('en-US: app info written');
    expect(existsSync(join(root, 'en-US/description.txt'))).toBe(false);
  });

  it('writes demo_user.txt as empty when no demo account is required', async () => {
    const fake = fakeWith({
      reviewDetails: [
        { id: 'rd-edit', ...REVIEW, demoAccountRequired: false },
        { id: 'rd-live', ...REVIEW },
      ],
    });
    const root = freshDir();
    await pull(session(fake), root, {});
    expect(readFileSync(join(root, 'review_information/demo_user.txt'), 'utf8')).toBe('\n');
  });

  it('never writes the demo password, to any file or to the output', async () => {
    const fake = fakeWith();
    const root = freshDir();
    const s = session(fake);
    await pull(s, root, { screenshots: true });
    const tree = readTree(root);
    expect(Object.keys(tree).some((p) => p.includes('password'))).toBe(false);
    for (const [path, text] of Object.entries(tree)) expect(text, path).not.toContain(REVIEW.demoAccountPassword);
    expect(s.cap.text()).not.toContain(REVIEW.demoAccountPassword);
  });

  it('a version without review details writes no review_information/ and says so', async () => {
    const fake = fakeWith({ versions: [{ ...EDIT, reviewDetailId: undefined }, LIVE] });
    const root = freshDir();
    const s = session(fake);
    await pull(s, root, {});
    expect(existsSync(join(root, 'review_information'))).toBe(false);
    expect(s.cap.out).toContain('version 2.0.0 has no review details: review_information/ not written');
    expect(fake.callsTo('getReviewDetail')).toEqual([]);
  });

  it('empty whatsNew: no release_notes.txt, and a stale one is removed', async () => {
    const fake = fakeWith({ versionLocalizations: { 'ver-edit': [{ ...EDIT_LOC, whatsNew: '' }] } });
    const root = tempDir();
    writeFiles(root, { 'en-US/release_notes.txt': 'stale\n' });
    await pull(session(fake), root, {});
    expect(existsSync(join(root, 'en-US/release_notes.txt'))).toBe(false);
    expect(readFileSync(join(root, 'en-US/description.txt'), 'utf8')).toBe('Desc\n');
  });

  it('writes the union of app info and version locales, sorted', async () => {
    const fake = fakeWith({
      appInfoLocalizations: {
        'info-edit': [
          { id: 'ail-edit-en', locale: 'en-US', name: 'Example', subtitle: 'Sub', privacyPolicyUrl: '' },
          { id: 'ail-edit-de', locale: 'de-DE', name: 'Beispiel', subtitle: '', privacyPolicyUrl: '' },
        ],
      },
      versionLocalizations: { 'ver-edit': [{ ...EDIT_LOC }, { ...EDIT_LOC, id: 'vl-edit-fr', locale: 'fr-FR' }] },
    });
    const s = session(fake);
    await pull(s, freshDir(), {});
    expect(s.cap.out.slice(0, 3)).toEqual([
      'de-DE: app info written',
      'en-US: app info + version 2.0.0 written',
      'fr-FR: version 2.0.0 written',
    ]);
  });
});

describe('pull --screenshots', () => {
  it('downloads renditions named NN-<stem>.png per group, in display order', async () => {
    const fake = fakeWith({
      placements: {
        'vl-edit-en': [
          { group: IPHONE_GROUP.id, image: { fileName: 'home.png' } },
          { group: IPAD_GROUP.id, image: { fileName: 'tablet.jpg' } },
          { group: IPHONE_GROUP.id, image: { fileName: 'about.jpeg' } },
        ],
      },
    });
    const root = freshDir();
    const s = session(fake);
    await pull(s, root, { screenshots: true });
    const shots = Object.fromEntries(Object.entries(readTree(root)).filter(([p]) => p.startsWith('screenshots/')));
    const manifest = (group: string) => JSON.parse(shots[`screenshots/en-US/${group}/pulled.json`]!) as { images: unknown[] };
    const ids = [...fake.images.keys()];
    expect(manifest(IPHONE_GROUP.id).images).toEqual([
      { file: '01-home.png', sha256: sha256(Buffer.from('rendition of home.png')), imageId: ids[0], fileName: 'home.png', fileSize: 8 },
      { file: '02-about.png', sha256: sha256(Buffer.from('rendition of about.jpeg')), imageId: ids[2], fileName: 'about.jpeg', fileSize: 10 },
    ]);
    expect(manifest(IPAD_GROUP.id).images).toHaveLength(1);
    expect(shots).toEqual({
      [`screenshots/en-US/${IPAD_GROUP.id}/01-tablet.png`]: 'rendition of tablet.jpg',
      [`screenshots/en-US/${IPAD_GROUP.id}/pulled.json`]: shots[`screenshots/en-US/${IPAD_GROUP.id}/pulled.json`],
      [`screenshots/en-US/${IPHONE_GROUP.id}/01-home.png`]: 'rendition of home.png',
      [`screenshots/en-US/${IPHONE_GROUP.id}/02-about.png`]: 'rendition of about.jpeg',
      [`screenshots/en-US/${IPHONE_GROUP.id}/pulled.json`]: shots[`screenshots/en-US/${IPHONE_GROUP.id}/pulled.json`],
    });
    const urls = fake.callsTo('download').map((c) => c.args[0] as string);
    expect(urls).toHaveLength(3);
    for (const url of urls) expect(url).toMatch(/^https:\/\/img\.fake\/img-\d+\/10x20bb\.png$/);
    expect(s.cap.out).toContain(`screenshots/en-US/${IPHONE_GROUP.id}: 2 rendition(s)`);
    expect(s.cap.err.at(-1)).toMatch(/^note: screenshots are re-encoded renditions, not the uploaded files\. Each group's pulled\.json maps them/);
    expect(s.cap.out.at(-1)).toBe(
      `pulled 1 locale(s) of version 2.0.0 [PREPARE_FOR_SUBMISSION] (appInfo PREPARE_FOR_SUBMISSION), 3 screenshot(s) into ${root}`,
    );
  });

  it('without --screenshots, does not list placements', async () => {
    const fake = fakeWith({ placements: { 'vl-edit-en': [{ group: IPHONE_GROUP.id, image: { fileName: 'a.png' } }] } });
    const root = freshDir();
    await pull(session(fake), root, {});
    expect(fake.callsTo('listScreenshotPlacements')).toEqual([]);
    expect(existsSync(join(root, 'screenshots'))).toBe(false);
  });

  it('an image with no downloadable asset yet fails the pull and writes nothing', async () => {
    const fake = fakeWith({ placements: { 'vl-edit-en': [{ group: IPHONE_GROUP.id, image: { fileName: 'a.png', state: 'UPLOAD_COMPLETE' } }] } });
    const placement = fake.placements.get('vl-edit-en')![0]!;
    placement.image.templateUrl = undefined;
    const root = freshDir();
    await expect(pull(session(fake), root, { screenshots: true })).rejects.toThrow(
      `en-US/${IPHONE_GROUP.id}: image img-1 (a.png) has no downloadable asset yet (state UPLOAD_COMPLETE)`,
    );
    expect(existsSync(root)).toBe(false);
  });
});

describe('pull then push-listing round trip', () => {
  const roundTrip = async (fake: ReturnType<typeof fakeWith>) => {
    const { repo } = appRepo();
    const pulled = await runCli(['pull'], fake, repo);
    expect(pulled.code).toBe(0);
    const pushed = await runCli(['push-listing'], fake, repo);
    return pushed;
  };

  it('the standard app round-trips to "No changes" with zero writes', async () => {
    const fake = fakeWith();
    const { code, cap } = await roundTrip(fake);
    expect(code).toBe(0);
    expect(cap.out).toEqual(['No changes: live App Store Connect already matches. Nothing to apply.']);
    expect(fake.writes()).toEqual([]);
  });

  it('a live-only app round-trips to "No changes"', async () => {
    const fake = fakeWith({ versions: [LIVE], appInfos: [INFO_LIVE] });
    const { code, cap } = await roundTrip(fake);
    expect(code).toBe(0);
    expect(cap.out).toEqual(['No changes: live App Store Connect already matches. Nothing to apply.']);
    expect(fake.writes()).toEqual([]);
  });

  it('pull leaves a local locale folder that is not live, so push-listing then plans to add it (not "No changes")', async () => {
    const fake = fakeWith();
    const { repo, root } = appRepo({}, { 'fr-FR/description.txt': 'Ancienne\n' });
    await runCli(['pull'], fake, repo);
    expect(readFileSync(join(root, 'fr-FR/description.txt'), 'utf8')).toBe('Ancienne\n');
    const { cap } = await runCli(['push-listing'], fake, repo);
    expect(cap.out).toContain('  fr-FR version 2.0.0 add description: "" -> "Ancienne"');
  });

  it('an untidy app (two locales, empty and multi-line values, no demo account, secondary category) round-trips', async () => {
    const fake = fakeWith({
      appInfos: [
        { ...INFO_EDIT, categories: { ...INFO_EDIT.categories, secondaryCategory: 'PRODUCTIVITY' } },
        INFO_LIVE,
      ],
      appInfoLocalizations: {
        'info-edit': [
          { id: 'ail-edit-en', locale: 'en-US', name: 'Example', subtitle: '', privacyPolicyUrl: '' },
          { id: 'ail-edit-de', locale: 'de-DE', name: 'Beispiel', subtitle: 'Untertitel', privacyPolicyUrl: '' },
        ],
      },
      versionLocalizations: {
        'ver-edit': [
          { ...EDIT_LOC, description: 'Line 1\n\nLine 2\n', promotionalText: '', marketingUrl: '' },
          { ...EDIT_LOC, id: 'vl-edit-de', locale: 'de-DE', description: '  indented', whatsNew: '' },
        ],
      },
      reviewDetails: [
        { id: 'rd-edit', ...REVIEW, demoAccountName: '', demoAccountPassword: '', demoAccountRequired: false, notes: '' },
        { id: 'rd-live', ...REVIEW },
      ],
    });
    const { code, cap } = await roundTrip(fake);
    expect(code).toBe(0);
    expect(cap.out).toEqual(['No changes: live App Store Connect already matches. Nothing to apply.']);
    expect(fake.writes()).toEqual([]);
  });
});
