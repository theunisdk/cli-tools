import { describe, expect, it } from 'vitest';
import type { Version } from '../src/api';
import { describeFieldChange, pushListing } from '../src/commands/pushListing';
import type { Method } from './helpers/fakeAsc';
import { EDIT_LOC, fakeWith, type Files, matchingFiles, metadataDir, REVIEW, session, standardSeed } from './helpers/fixtures';

const seed = standardSeed();
const [EDIT, LIVE] = seed.versions as [Version, Version];
const INFO_LIVE = seed.appInfos![1]!;

const NO_CHANGES = 'No changes: live App Store Connect already matches. Nothing to apply.';
const VALIDATE_ONLY = 'VALIDATE-ONLY: nothing written to App Store Connect. Re-run with --commit to apply.';
const CONFIRMED = (n: number) => `COMMITTED ${n} change(s); a re-read confirms App Store Connect matches.`;

const validate = { commit: false };
const commit = { commit: true };

/** matchingFiles() with `over` applied and `drop` removed. */
function files(over: Files = {}, drop: string[] = []): string {
  const f: Files = { ...matchingFiles(), ...over };
  for (const k of drop) delete f[k];
  return metadataDir(f);
}

/** An app with no editable version and no editable appInfo. */
const liveOnly = () => fakeWith({ versions: [LIVE], appInfos: [INFO_LIVE] });

describe('push-listing: no changes', () => {
  it('matching metadata reports No changes and makes zero writes, even with --commit', async () => {
    const fake = fakeWith();
    const s = session(fake);
    expect(await pushListing(s, files(), commit)).toBe('no-changes');
    expect(s.cap.out).toEqual([NO_CHANGES]);
    expect(fake.writes()).toEqual([]);
  });

  it('release_notes.txt is not pushed by push-listing, with a note on stderr', async () => {
    const fake = fakeWith();
    const s = session(fake);
    await pushListing(s, files({ 'en-US/release_notes.txt': 'Totally different\n' }), commit);
    expect(s.cap.err[0]).toBe('note: release_notes.txt is not pushed by push-listing; use `appstore notes`');
    expect(s.cap.out).toEqual([NO_CHANGES]);
    expect(fake.writes()).toEqual([]);
  });

  it('no release_notes.txt: no note', async () => {
    const s = session(fakeWith());
    await pushListing(s, files({}, ['en-US/release_notes.txt']), validate);
    expect(s.cap.err.some((l) => l.includes('release_notes'))).toBe(false);
  });
});

describe('push-listing: field changes', () => {
  const cases: [file: string, field: string, method: Method, id: string, before: string, after: string, prefix: string][] = [
    ['en-US/name.txt', 'name', 'updateAppInfoLocalization', 'ail-edit-en', 'Example', 'Example 2', 'en-US app info'],
    ['en-US/subtitle.txt', 'subtitle', 'updateAppInfoLocalization', 'ail-edit-en', 'Sub', 'Sub 2', 'en-US app info'],
    ['en-US/privacy_url.txt', 'privacyPolicyUrl', 'updateAppInfoLocalization', 'ail-edit-en', 'https://example.com/privacy', 'https://example.com/p2', 'en-US app info'],
    ['en-US/description.txt', 'description', 'updateVersionLocalization', 'vl-edit-en', 'Desc', 'Desc 2', 'en-US version 2.0.0'],
    ['en-US/keywords.txt', 'keywords', 'updateVersionLocalization', 'vl-edit-en', 'a,b', 'a,b,c', 'en-US version 2.0.0'],
    ['en-US/promotional_text.txt', 'promotionalText', 'updateVersionLocalization', 'vl-edit-en', 'Promo', 'Promo 2', 'en-US version 2.0.0'],
    ['en-US/marketing_url.txt', 'marketingUrl', 'updateVersionLocalization', 'vl-edit-en', 'https://example.com', 'https://example.org', 'en-US version 2.0.0'],
    ['en-US/support_url.txt', 'supportUrl', 'updateVersionLocalization', 'vl-edit-en', 'https://example.com/support', 'https://example.org/help', 'en-US version 2.0.0'],
  ];

  it.each(cases)('%s: one described line and one call carrying only %s', async (file, field, method, id, before, after, prefix) => {
    const fake = fakeWith();
    const s = session(fake);
    expect(await pushListing(s, files({ [file]: `${after}\n` }), commit)).toBe('committed');
    const line = `${prefix} update ${field}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`;
    expect(s.cap.out).toEqual(['Changes (1):', `  ${line}`, `applied 1/1: ${line}`, CONFIRMED(1)]);
    expect(fake.writes()).toEqual([method]);
    expect(fake.callsTo(method)[0]?.args).toEqual([id, { [field]: after }]);
  });

  it('validate-only prints the same plan and writes nothing', async () => {
    const fake = fakeWith();
    const s = session(fake);
    expect(await pushListing(s, files({ 'en-US/keywords.txt': 'x\n' }), validate)).toBe('validated');
    expect(s.cap.out).toEqual(['Changes (1):', '  en-US version 2.0.0 update keywords: "a,b" -> "x"', VALIDATE_ONLY]);
    expect(fake.writes()).toEqual([]);
  });

  it('two app info fields of one locale go in one call', async () => {
    const fake = fakeWith();
    const s = session(fake);
    await pushListing(s, files({ 'en-US/name.txt': 'N2\n', 'en-US/subtitle.txt': 'S2\n' }), commit);
    expect(s.cap.out.slice(0, 2)).toEqual(['Changes (1):', '  en-US app info update name: "Example" -> "N2"\n  en-US app info update subtitle: "Sub" -> "S2"']);
    expect(fake.callsTo('updateAppInfoLocalization').map((c) => c.args)).toEqual([['ail-edit-en', { name: 'N2', subtitle: 'S2' }]]);
  });

  it('a long value is summarised, not printed', async () => {
    const s = session(fakeWith());
    await pushListing(s, files({ 'en-US/description.txt': `Desc${'x'.repeat(100)}\n` }), validate);
    expect(s.cap.out[1]).toBe('  en-US version 2.0.0 update description: changed (4 -> 104 chars, first difference at char 4)');
  });

  // Bug: describeFieldChange reports the first difference as a UTF-16 index while the counts are code points.
  it('a long value with astral characters reports the first difference in code points', () => {
    const before = `${'😀'.repeat(61)}a`;
    const after = `${'😀'.repeat(61)}b`;
    expect(describeFieldChange('description', before, after)).toBe('description: changed (62 -> 62 chars, first difference at char 61)');
  });

  it('an empty file clears the live value; an absent file leaves it alone', async () => {
    const fake = fakeWith();
    const s = session(fake);
    await pushListing(s, files({ 'en-US/promotional_text.txt': '\n' }, ['en-US/marketing_url.txt', 'en-US/subtitle.txt']), commit);
    expect(s.cap.out[1]).toBe('  en-US version 2.0.0 update promotionalText: "Promo" -> ""');
    expect(fake.callsTo('updateVersionLocalization').map((c) => c.args)).toEqual([['vl-edit-en', { promotionalText: '' }]]);
    expect(fake.writes()).toEqual(['updateVersionLocalization']);
  });

  it('copyright: one updateVersion call with only the copyright', async () => {
    const fake = fakeWith();
    const s = session(fake);
    await pushListing(s, files({ 'copyright.txt': '2027 Example\n' }), commit);
    expect(s.cap.out[1]).toBe('  version 2.0.0 copyright: "2026 Example" -> "2027 Example"');
    expect(fake.callsTo('updateVersion').map((c) => c.args)).toEqual([['ver-edit', { copyright: '2027 Example' }]]);
    expect(fake.writes()).toEqual(['updateVersion']);
  });

  it('categories: only the changed slots, on the editable appInfo', async () => {
    const fake = fakeWith();
    const s = session(fake);
    await pushListing(s, files({ 'secondary_category.txt': 'PRODUCTIVITY\n', 'primary_first_sub_category.txt': 'GAMES_PUZZLE\n' }), commit);
    expect(s.cap.out.slice(0, 2)).toEqual([
      'Changes (1):',
      '  categories primarySubcategoryOne: "GAMES_CARD" -> "GAMES_PUZZLE"\n  categories secondaryCategory: "" -> "PRODUCTIVITY"',
    ]);
    expect(fake.callsTo('updateAppInfoCategories').map((c) => c.args)).toEqual([
      ['info-edit', { primarySubcategoryOne: 'GAMES_PUZZLE', secondaryCategory: 'PRODUCTIVITY' }],
    ]);
    expect(fake.appInfos.find((i) => i.id === 'info-live')?.categories.secondaryCategory).toBe('');
  });

  it('a category file with surrounding whitespace is compared trimmed', async () => {
    const fake = fakeWith();
    const s = session(fake);
    await pushListing(s, files({ 'primary_category.txt': '  GAMES  \n' }), commit);
    expect(s.cap.out).toEqual([NO_CHANGES]);
  });
});

describe('push-listing: locales', () => {
  it('a new locale creates its app info and version localizations', async () => {
    const fake = fakeWith();
    const s = session(fake);
    await pushListing(s, files({ 'de-DE/name.txt': 'Beispiel\n', 'de-DE/description.txt': 'Beschreibung\n' }), commit);
    expect(s.cap.out.slice(0, 3)).toEqual([
      'Changes (2):',
      '  de-DE app info add name: "" -> "Beispiel"',
      '  de-DE version 2.0.0 add description: "" -> "Beschreibung"',
    ]);
    expect(fake.writes()).toEqual(['createAppInfoLocalization', 'createVersionLocalization']);
    expect(fake.callsTo('createAppInfoLocalization')[0]?.args).toEqual(['info-edit', 'de-DE', { name: 'Beispiel' }]);
    expect(fake.callsTo('createVersionLocalization')[0]?.args).toEqual(['ver-edit', 'de-DE', { description: 'Beschreibung' }]);
    expect(s.cap.out.at(-1)).toBe(CONFIRMED(2));
  });

  it('a new locale never sends its release notes', async () => {
    const fake = fakeWith();
    await pushListing(session(fake), files({ 'de-DE/name.txt': 'B\n', 'de-DE/description.txt': 'D\n', 'de-DE/release_notes.txt': 'Notes\n' }), commit);
    const sent = fake.callsTo('createVersionLocalization')[0]?.args[2] as Record<string, unknown>;
    expect(sent.whatsNew).toBeUndefined();
    expect(fake.versionLocs.get('ver-edit')?.find((l) => l.locale === 'de-DE')?.whatsNew).toBe('');
  });

  it('a new app info locale without name.txt is blocked and nothing is written', async () => {
    const fake = fakeWith();
    const s = session(fake);
    await expect(pushListing(s, files({ 'de-DE/subtitle.txt': 'Untertitel\n', 'de-DE/description.txt': 'B\n' }), commit)).rejects.toThrow(
      'these differences cannot be pushed now:\n  - de-DE: new app info locale needs name.txt',
    );
    expect(fake.writes()).toEqual([]);
  });

  it('a live locale without a folder gets a note and is left untouched', async () => {
    const fake = fakeWith({
      appInfoLocalizations: {
        'info-edit': [
          { id: 'ail-edit-en', locale: 'en-US', name: 'Example', subtitle: 'Sub', privacyPolicyUrl: 'https://example.com/privacy' },
          { id: 'ail-edit-fr', locale: 'fr-FR', name: 'Exemple', subtitle: '', privacyPolicyUrl: '' },
        ],
      },
      versionLocalizations: { 'ver-edit': [{ ...EDIT_LOC }, { ...EDIT_LOC, id: 'vl-edit-fr', locale: 'fr-FR' }] },
    });
    const s = session(fake);
    await pushListing(s, files(), commit);
    expect(s.cap.out).toEqual(['note: live locale fr-FR has no folder in the metadata dir; left unchanged', NO_CHANGES]);
    expect(fake.writes()).toEqual([]);
  });

  it('no folder for defaultLocale is an error before any listing read', async () => {
    const fake = fakeWith();
    const root = metadataDir({ 'de-DE/name.txt': 'B\n' });
    await expect(pushListing(session(fake), root, commit)).rejects.toThrow(`no folder for defaultLocale en-US in ${root}`);
    expect(fake.methods()).toEqual(['getApp']);
  });

  it('a version localization list that comes back empty is planned as an add, never as "No changes"', async () => {
    const fake = fakeWith({ versionLocalizations: {} });
    const s = session(fake);
    await pushListing(s, files(), validate);
    expect(s.cap.out[1]?.split('\n')[0]).toBe('  en-US version 2.0.0 add description: "" -> "Desc"');
    expect(s.cap.out).not.toContain(NO_CHANGES);
  });

  it('an app info localization list that comes back empty is planned as an add', async () => {
    const fake = fakeWith({ appInfoLocalizations: {} });
    const s = session(fake);
    await pushListing(s, files(), validate);
    expect(s.cap.out[1]?.split('\n')[0]).toBe('  en-US app info add name: "" -> "Example"');
  });

  it('a failing localization read is an error, not an empty list', async () => {
    const fake = fakeWith().failOn('listVersionLocalizations', new Error('HTTP 500'));
    const s = session(fake);
    await expect(pushListing(s, files(), commit)).rejects.toThrow('HTTP 500');
    expect(s.cap.out).toEqual([]);
    expect(fake.writes()).toEqual([]);
  });

  // Bug: a missing live localization and a local folder of all-empty version files both diff to nothing, so the locale is never created and "No changes" is claimed.
  it('a new locale whose version files are all empty is still created, not reported as "No changes"', async () => {
    const fake = fakeWith();
    const s = session(fake);
    const empty = { 'description.txt': '\n', 'keywords.txt': '\n', 'promotional_text.txt': '\n', 'marketing_url.txt': '\n', 'support_url.txt': '\n' };
    const root = files(Object.fromEntries(Object.entries(empty).map(([f, t]) => [`de-DE/${f}`, t])));
    await pushListing(s, root, commit);
    expect(s.cap.out).not.toContain(NO_CHANGES);
    expect(fake.writes()).toContain('createVersionLocalization');
  });
});

describe('push-listing: local checks before any API call', () => {
  const rejectsLocally = async (over: Files, message: string) => {
    const fake = fakeWith();
    await expect(pushListing(session(fake), files(over), commit)).rejects.toThrow(message);
    expect(fake.calls).toEqual([]);
  };

  it('an over-limit name', () => rejectsLocally({ 'en-US/name.txt': `${'x'.repeat(31)}\n` }, 'store listing failed local checks:\n  - en-US: name is 31 chars (max 30)'));

  it('limits count code points: 30 emoji is a valid name', async () => {
    const fake = fakeWith();
    const s = session(fake);
    await pushListing(s, files({ 'en-US/name.txt': `${'😀'.repeat(30)}\n` }), validate);
    expect(s.cap.out[0]).toBe('Changes (1):');
  });

  it('every problem is listed in one error', () =>
    rejectsLocally(
      { 'en-US/keywords.txt': `${'k'.repeat(101)}\n`, 'en-US/promotional_text.txt': `${'p'.repeat(171)}\n` },
      '  - en-US: keywords is 101 chars (max 100)\n  - en-US: promotionalText is 171 chars (max 170)',
    ));

  it('a non-http URL', () => rejectsLocally({ 'en-US/support_url.txt': 'ftp://example.com\n' }, 'en-US: supportUrl "ftp://example.com" must be an http(s) URL'));

  it('a string that is not a URL', () => rejectsLocally({ 'en-US/marketing_url.txt': 'example.com\n' }, 'en-US: marketingUrl "example.com" is not a URL'));

  it('an empty name', () => rejectsLocally({ 'en-US/name.txt': '  \n' }, 'en-US: name is empty'));

  it('a bad category id', () => rejectsLocally({ 'primary_category.txt': 'Games\n' }, 'primaryCategory: "Games" is not a category id'));

  it('a subcategory with an empty category file', () =>
    rejectsLocally(
      { 'secondary_category.txt': '\n', 'secondary_first_sub_category.txt': 'GAMES_CARD\n' },
      'secondary subcategories set without a secondary category',
    ));

  // Bug: checkCategories only sees local files, so an absent secondary_category.txt with no live secondary category lets a subcategory through to the API.
  it('a subcategory with no category file and no live category is refused before writing', async () => {
    const fake = fakeWith();
    await expect(pushListing(session(fake), files({ 'secondary_first_sub_category.txt': 'GAMES_CARD\n' }), commit)).rejects.toThrow(
      'secondary subcategories set without a secondary category',
    );
    expect(fake.writes()).toEqual([]);
  });

  it('a misspelt file name', () => rejectsLocally({ 'en-US/decription.txt': 'D\n' }, 'unrecognised entries in'));

  it('a demo password file in the repo', () => rejectsLocally({ 'review_information/demo_password.txt': 'pw\n' }, 'the demo password must not be stored in the repo'));

  it('an empty metadata dir', async () => {
    const fake = fakeWith();
    await expect(pushListing(session(fake), metadataDir(), commit)).rejects.toThrow('nothing to push');
    expect(fake.calls).toEqual([]);
  });
});

describe('push-listing: live-only app (no editable version)', () => {
  it('matching metadata is No changes', async () => {
    const fake = liveOnly();
    const s = session(fake);
    await pushListing(s, files(), commit);
    expect(s.cap.out).toEqual([NO_CHANGES]);
  });

  it('a promotionalText change is applied to the live version', async () => {
    const fake = liveOnly();
    const s = session(fake);
    expect(await pushListing(s, files({ 'en-US/promotional_text.txt': 'Sale\n' }), commit)).toBe('committed');
    expect(s.cap.out[1]).toBe('  en-US version 1.0.0 update promotionalText: "Promo" -> "Sale"');
    expect(fake.callsTo('updateVersionLocalization').map((c) => c.args)).toEqual([['vl-live-en', { promotionalText: 'Sale' }]]);
    expect(s.cap.out.at(-1)).toBe(CONFIRMED(1));
  });

  it('a description change is blocked with the reason', async () => {
    const fake = liveOnly();
    await expect(pushListing(session(fake), files({ 'en-US/description.txt': 'D2\n' }), commit)).rejects.toThrow(
      'these differences cannot be pushed now:\n  - en-US version 1.0.0 update description: "Desc" -> "D2" ' +
        '(version 1.0.0 is READY_FOR_DISTRIBUTION; only promotionalText changes on a live version)',
    );
    expect(fake.writes()).toEqual([]);
  });

  it('a blocked change also holds back an allowed promotionalText change: nothing is written', async () => {
    const fake = liveOnly();
    const err = await pushListing(session(fake), files({ 'en-US/promotional_text.txt': 'Sale\n', 'en-US/keywords.txt': 'z\n' }), commit).catch((e: Error) => e);
    expect(String(err)).toContain('en-US version 1.0.0 update keywords: "a,b" -> "z"');
    expect(String(err)).not.toContain('"Promo" -> "Sale"');
    expect(fake.writes()).toEqual([]);
  });

  it('a name change is blocked because the appInfo is live', async () => {
    const fake = liveOnly();
    await expect(pushListing(session(fake), files({ 'en-US/name.txt': 'N2\n' }), commit)).rejects.toThrow(
      '  - en-US app info update name: "Example" -> "N2" (appInfo is READY_FOR_DISTRIBUTION; ' +
        'app name, subtitle, privacy URL and categories change only with an editable version)',
    );
    expect(fake.writes()).toEqual([]);
  });

  it('copyright, categories and review information are blocked', async () => {
    const fake = liveOnly();
    const err = await pushListing(
      session(fake),
      files({ 'copyright.txt': '2027\n', 'secondary_category.txt': 'PRODUCTIVITY\n', 'review_information/notes.txt': 'N\n' }),
      commit,
    ).catch((e: Error) => e);
    expect(String(err)).toContain('  - version 1.0.0 copyright: "2026 Example" -> "2027" (version 1.0.0 is READY_FOR_DISTRIBUTION)');
    expect(String(err)).toContain('  - categories secondaryCategory: "" -> "PRODUCTIVITY" (appInfo is READY_FOR_DISTRIBUTION;');
    expect(String(err)).toContain(
      '  - version 1.0.0 review information update notes: "Sign in with the demo account." -> "N" (version 1.0.0 is READY_FOR_DISTRIBUTION)',
    );
    expect(fake.writes()).toEqual([]);
  });

  it('a new locale on a live version is blocked, promotional text included', async () => {
    const fake = fakeWith({ versions: [LIVE], appInfos: [INFO_LIVE] });
    await expect(pushListing(session(fake), files({ 'de-DE/promotional_text.txt': 'Angebot\n' }), commit)).rejects.toThrow(
      'de-DE version 1.0.0 add promotionalText: "" -> "Angebot" (version 1.0.0 is READY_FOR_DISTRIBUTION;',
    );
    expect(fake.writes()).toEqual([]);
  });

  it('an editable version with only a live appInfo blocks name changes but allows description', async () => {
    const fake = fakeWith({ appInfos: [INFO_LIVE] });
    await expect(pushListing(session(fake), files({ 'en-US/name.txt': 'N2\n' }), commit)).rejects.toThrow('(appInfo is READY_FOR_DISTRIBUTION;');
    const ok = fakeWith({ appInfos: [INFO_LIVE] });
    await pushListing(session(ok), files({ 'en-US/description.txt': 'D2\n' }), commit);
    expect(ok.writes()).toEqual(['updateVersionLocalization']);
  });
});

describe('push-listing: review information', () => {
  const pwConfig = { demoPasswordKey: 'env:DEMO_PW' };

  it('a contact field change updates only that field', async () => {
    const fake = fakeWith();
    const s = session(fake);
    await pushListing(s, files({ 'review_information/phone_number.txt': '+27 21 111 1111\n' }), commit);
    expect(s.cap.out[1]).toBe('  version 2.0.0 review information update contactPhone: "+27 11 000 0000" -> "+27 21 111 1111"');
    expect(fake.callsTo('updateReviewDetail').map((c) => c.args)).toEqual([['rd-edit', { contactPhone: '+27 21 111 1111' }]]);
  });

  it('an empty demo_user.txt sets demoAccountRequired false and leaves the name alone', async () => {
    const fake = fakeWith();
    const s = session(fake);
    await pushListing(s, files({ 'review_information/demo_user.txt': '\n' }), commit);
    expect(s.cap.out[1]).toBe('  version 2.0.0 review information update demoAccountRequired: "true" -> "false"');
    expect(fake.callsTo('updateReviewDetail').map((c) => c.args)).toEqual([['rd-edit', { demoAccountRequired: false }]]);
    expect(s.cap.out.at(-1)).toBe(CONFIRMED(1));
  });

  it('a demo user on a version that does not require one turns demoAccountRequired on', async () => {
    const fake = fakeWith({ reviewDetails: [{ id: 'rd-edit', ...REVIEW, demoAccountRequired: false }, { id: 'rd-live', ...REVIEW }] });
    const s = session(fake);
    await pushListing(s, files(), commit);
    expect(fake.callsTo('updateReviewDetail').map((c) => c.args)).toEqual([['rd-edit', { demoAccountRequired: true }]]);
  });

  it('demoPasswordKey with a different password: a hidden diff, and the password never appears in output', async () => {
    const fake = fakeWith();
    const s = session(fake, pwConfig);
    await pushListing(s, files(), { ...commit, env: { DEMO_PW: 'pw-new-secret' } });
    expect(s.cap.out[1]).toBe('  version 2.0.0 review information update demoAccountPassword: changed (value hidden)');
    expect(fake.callsTo('updateReviewDetail').map((c) => c.args)).toEqual([['rd-edit', { demoAccountPassword: 'pw-new-secret' }]]);
    expect(s.cap.text()).not.toContain('pw-new-secret');
    expect(s.cap.text()).not.toContain(REVIEW.demoAccountPassword);
    expect(s.cap.out.at(-1)).toBe(CONFIRMED(1));
  });

  it('demoPasswordKey with the live password: No changes', async () => {
    const fake = fakeWith();
    const s = session(fake, pwConfig);
    await pushListing(s, files(), { ...commit, env: { DEMO_PW: REVIEW.demoAccountPassword } });
    expect(s.cap.out).toEqual([NO_CHANGES]);
  });

  it('no demoPasswordKey: the live password is untouched even when the demo user changes', async () => {
    const fake = fakeWith();
    const s = session(fake);
    await pushListing(s, files({ 'review_information/demo_user.txt': 'other@example.com\n' }), commit);
    expect(fake.callsTo('updateReviewDetail').map((c) => c.args)).toEqual([['rd-edit', { demoAccountName: 'other@example.com' }]]);
    expect(fake.reviewDetails.get('rd-edit')?.demoAccountPassword).toBe(REVIEW.demoAccountPassword);
  });

  it('demoPasswordKey naming an unset env var is an error, not "no password"', async () => {
    const fake = fakeWith();
    await expect(pushListing(session(fake, pwConfig), files(), { ...commit, env: {} })).rejects.toThrow('env var DEMO_PW is empty or unset');
    expect(fake.writes()).toEqual([]);
  });

  it('demoPasswordKey is not read when no demo account is required', async () => {
    const fake = fakeWith({ reviewDetails: [{ id: 'rd-edit', ...REVIEW, demoAccountRequired: false }, { id: 'rd-live', ...REVIEW }] });
    const s = session(fake, pwConfig);
    await pushListing(s, files({ 'review_information/demo_user.txt': '\n' }), { ...commit, env: {} });
    expect(s.cap.out).toEqual([NO_CHANGES]);
  });

  it('a demo user with no key and no live password gets a note', async () => {
    const fake = fakeWith({ reviewDetails: [{ id: 'rd-edit', ...REVIEW, demoAccountPassword: '' }, { id: 'rd-live', ...REVIEW }] });
    const s = session(fake);
    await pushListing(s, files(), validate);
    expect(s.cap.out).toEqual([
      'note: demo_user.txt is set but no demoPasswordKey is configured and App Store Connect has no demo password',
      NO_CHANGES,
    ]);
  });

  it('a version without review details creates them', async () => {
    const fake = fakeWith({ versions: [{ ...EDIT, reviewDetailId: undefined }, LIVE] });
    const s = session(fake);
    await pushListing(s, files(), commit);
    expect(s.cap.out[0]).toBe('note: demo_user.txt is set but no demoPasswordKey is configured and App Store Connect has no demo password');
    expect(s.cap.out[2]?.split('\n')[0]).toBe('  version 2.0.0 review information add contactFirstName: "" -> "Ada"');
    expect(fake.callsTo('createReviewDetail').map((c) => c.args)).toEqual([
      [
        'ver-edit',
        {
          contactFirstName: 'Ada',
          contactLastName: 'Lovelace',
          contactPhone: '+27 11 000 0000',
          contactEmail: 'ada@example.com',
          demoAccountName: 'demo@example.com',
          notes: 'Sign in with the demo account.',
          demoAccountRequired: true,
        },
      ],
    ]);
    expect(s.cap.out.at(-1)).toBe(CONFIRMED(1));
  });

  it('no review_information/ dir: review details are not read', async () => {
    const fake = fakeWith();
    const drop = Object.keys(matchingFiles()).filter((k) => k.startsWith('review_information/'));
    await pushListing(session(fake), files({}, drop), commit);
    expect(fake.callsTo('getReviewDetail')).toEqual([]);
  });
});

describe('push-listing: --commit verification and partial failure', () => {
  it('an update that returns ok but changes nothing fails the verify step with "still differs"', async () => {
    const fake = fakeWith();
    fake.updateVersionLocalization = async (id, fields) => {
      fake.calls.push({ method: 'updateVersionLocalization', args: [id, fields] });
    };
    const s = session(fake);
    await expect(pushListing(s, files({ 'en-US/description.txt': 'D2\n' }), commit)).rejects.toThrow(
      'committed 1 change(s), but a re-read shows App Store Connect still differs:\n  - en-US version 2.0.0 update description: "Desc" -> "D2"',
    );
    expect(s.cap.out).toContain('applied 1/1: en-US version 2.0.0 update description: "Desc" -> "D2"');
    expect(s.cap.out.some((l) => l.startsWith('COMMITTED'))).toBe(false);
  });

  it('a password update that is silently dropped also fails verification, still without printing it', async () => {
    const fake = fakeWith();
    fake.updateReviewDetail = async (id, fields) => {
      fake.calls.push({ method: 'updateReviewDetail', args: [id, fields] });
    };
    const s = session(fake, { demoPasswordKey: 'env:DEMO_PW' });
    const err = await pushListing(s, files(), { ...commit, env: { DEMO_PW: 'pw-new-secret' } }).catch((e: Error) => e);
    expect(String(err)).toContain('still differs:\n  - version 2.0.0 review information update demoAccountPassword: changed (value hidden)');
    expect(String(err)).not.toContain('pw-new-secret');
  });

  it('the verify step re-reads App Store Connect', async () => {
    const fake = fakeWith();
    await pushListing(session(fake), files({ 'en-US/description.txt': 'D2\n' }), commit);
    expect(fake.callsTo('listVersionLocalizations')).toHaveLength(2);
  });

  it('a mid-plan failure names what was applied and what was not, and stops', async () => {
    const fake = fakeWith().failOn('updateVersionLocalization', new Error('HTTP 409 STATE_ERROR'));
    const s = session(fake);
    const root = files({ 'en-US/subtitle.txt': 'Sub 2\n', 'en-US/description.txt': 'D2\n', 'copyright.txt': '2027 Example\n' });
    await expect(pushListing(s, root, commit)).rejects.toThrow(
      'change 2/3 failed: en-US version 2.0.0 update description: "Desc" -> "D2": HTTP 409 STATE_ERROR\n' +
        '  applied before the failure:\n    en-US app info update subtitle: "Sub" -> "Sub 2"\n' +
        '  not applied:\n    version 2.0.0 copyright: "2026 Example" -> "2027 Example"',
    );
    expect(fake.writes()).toEqual(['updateAppInfoLocalization', 'updateVersionLocalization']);
    expect(fake.version('2.0.0').copyright).toBe('2026 Example');
    expect(s.cap.out).toContain('applied 1/3: en-US app info update subtitle: "Sub" -> "Sub 2"');
  });

  it('a failure on the first write says nothing was applied', async () => {
    const fake = fakeWith().failOn('updateAppInfoLocalization', new Error('HTTP 403'));
    await expect(pushListing(session(fake), files({ 'en-US/subtitle.txt': 'Sub 2\n' }), commit)).rejects.toThrow(
      '  applied before the failure: none\n  not applied: none',
    );
  });

  it('--version targets that version', async () => {
    const fake = fakeWith();
    const s = session(fake);
    await pushListing(s, files({ 'en-US/promotional_text.txt': 'Sale\n' }), { ...commit, version: '1.0.0' });
    expect(fake.callsTo('updateVersionLocalization').map((c) => c.args)).toEqual([['vl-live-en', { promotionalText: 'Sale' }]]);
  });

  it('pushes to the editable appInfo and version only, never the live ones', async () => {
    const fake = fakeWith();
    await pushListing(session(fake), files({ 'en-US/name.txt': 'N2\n', 'en-US/description.txt': 'D2\n' }), commit);
    expect(fake.appInfoLocs.get('info-live')?.[0]?.name).toBe('Example');
    expect(fake.versionLocs.get('ver-live')?.[0]?.description).toBe('Desc');
    expect(fake.appInfoLocs.get('info-edit')?.[0]?.name).toBe('N2');
    expect(fake.versionLocs.get('ver-edit')?.[0]?.description).toBe('D2');
  });
});
