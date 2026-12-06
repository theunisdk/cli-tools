import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Version } from '../src/api';
import { notes } from '../src/commands/notes';
import { EDIT_LOC, fakeWith, metadataDir, session, standardSeed } from './helpers/fixtures';

const [EDIT, LIVE] = standardSeed().versions as [Version, Version];

const NO_CHANGES = 'No changes: live App Store Connect already matches. Nothing to apply.';
const commit = { commit: true };
const validate = { commit: false };

const withGerman = () =>
  fakeWith({
    versionLocalizations: {
      'ver-edit': [{ ...EDIT_LOC }, { ...EDIT_LOC, id: 'vl-edit-de', locale: 'de-DE', whatsNew: '' }],
      'ver-live': [{ ...EDIT_LOC, id: 'vl-live-en', whatsNew: 'Old' }],
    },
  });

describe('notes', () => {
  it('sets whatsNew on the editable version and nothing else', async () => {
    const fake = fakeWith();
    const s = session(fake);
    expect(await notes(s, metadataDir({ 'en-US/release_notes.txt': 'New fixes\n' }), commit)).toBe('committed');
    const line = 'en-US version 2.0.0 whatsNew: "Fixes" -> "New fixes"';
    expect(s.cap.out).toEqual([
      'Changes (1):',
      `  ${line}`,
      `applied 1/1: ${line}`,
      'COMMITTED 1 change(s); a re-read confirms App Store Connect matches.',
    ]);
    expect(fake.writes()).toEqual(['updateVersionLocalization']);
    expect(fake.callsTo('updateVersionLocalization')[0]?.args).toEqual(['vl-edit-en', { whatsNew: 'New fixes' }]);
    expect(fake.versionLocs.get('ver-live')?.[0]?.whatsNew).toBe('Old');
  });

  it('validate-only prints the plan and writes nothing', async () => {
    const fake = fakeWith();
    const s = session(fake);
    expect(await notes(s, metadataDir({ 'en-US/release_notes.txt': 'New fixes\n' }), validate)).toBe('validated');
    expect(s.cap.out.at(-1)).toBe('VALIDATE-ONLY: nothing written to App Store Connect. Re-run with --commit to apply.');
    expect(fake.writes()).toEqual([]);
  });

  it('one call per locale that changed; an unchanged locale is skipped', async () => {
    const fake = withGerman();
    const s = session(fake);
    await notes(s, metadataDir({ 'en-US/release_notes.txt': 'Fixes\n', 'de-DE/release_notes.txt': 'Fehlerbehebungen\n' }), commit);
    expect(fake.callsTo('updateVersionLocalization').map((c) => c.args)).toEqual([['vl-edit-de', { whatsNew: 'Fehlerbehebungen' }]]);
    expect(s.cap.out[1]).toBe('  de-DE version 2.0.0 whatsNew: "" -> "Fehlerbehebungen"');
  });

  it('unchanged notes: No changes, zero writes', async () => {
    const fake = fakeWith();
    const s = session(fake);
    expect(await notes(s, metadataDir({ 'en-US/release_notes.txt': 'Fixes\n' }), commit)).toBe('no-changes');
    expect(s.cap.out).toEqual([NO_CHANGES]);
    expect(fake.writes()).toEqual([]);
  });

  it('a live locale with no release_notes.txt gets a note and is left alone', async () => {
    const fake = withGerman();
    const s = session(fake);
    await notes(s, metadataDir({ 'en-US/release_notes.txt': 'Fixes\n' }), commit);
    expect(s.cap.out).toEqual(['note: version 2.0.0 locale de-DE has no release_notes.txt; left unchanged', NO_CHANGES]);
  });

  it('only release_notes.txt is read: other changed files in the locale are not pushed', async () => {
    const fake = fakeWith();
    const s = session(fake);
    await notes(s, metadataDir({ 'en-US/release_notes.txt': 'Fixes\n', 'en-US/description.txt': 'Different\n' }), commit);
    expect(s.cap.out).toEqual([NO_CHANGES]);
  });

  it('a long change is summarised', async () => {
    const s = session(fakeWith());
    await notes(s, metadataDir({ 'en-US/release_notes.txt': `Fixes${'.'.repeat(100)}\n` }), validate);
    expect(s.cap.out[1]).toBe('  en-US version 2.0.0 whatsNew: changed (5 -> 105 chars, first difference at char 5)');
  });

  it('--version of the editable version works', async () => {
    const fake = fakeWith();
    await notes(session(fake), metadataDir({ 'en-US/release_notes.txt': 'X\n' }), { ...commit, version: '2.0.0' });
    expect(fake.writes()).toEqual(['updateVersionLocalization']);
  });

  it('--version of the live version is refused', async () => {
    const fake = fakeWith();
    await expect(notes(session(fake), metadataDir({ 'en-US/release_notes.txt': 'X\n' }), { ...commit, version: '1.0.0' })).rejects.toThrow(
      'notes: version 1.0.0 is READY_FOR_DISTRIBUTION, not editable',
    );
    expect(fake.writes()).toEqual([]);
  });

  it('no editable version is an error naming `appstore version`, never a write to the live version', async () => {
    const fake = fakeWith({ versions: [LIVE] });
    await expect(notes(session(fake), metadataDir({ 'en-US/release_notes.txt': 'X\n' }), commit)).rejects.toThrow(
      'create one with: appstore version <versionString> --commit',
    );
    expect(fake.writes()).toEqual([]);
  });

  it('a version in review is not editable', async () => {
    const fake = fakeWith({ versions: [{ ...EDIT, state: 'WAITING_FOR_REVIEW' }, LIVE] });
    await expect(notes(session(fake), metadataDir({ 'en-US/release_notes.txt': 'X\n' }), commit)).rejects.toThrow('no editable version');
    expect(fake.writes()).toEqual([]);
  });

  it('missing notes for defaultLocale is an error before reading versions', async () => {
    const fake = withGerman();
    const root = metadataDir({ 'de-DE/release_notes.txt': 'Neu\n' });
    await expect(notes(session(fake), root, commit)).rejects.toThrow(
      `no release notes for defaultLocale en-US (${join(root, 'en-US', 'release_notes.txt')})`,
    );
    expect(fake.methods()).toEqual(['getApp']);
  });

  it('a locale with notes but no localization on the version is an error, and nothing is written', async () => {
    const fake = fakeWith();
    await expect(
      notes(session(fake), metadataDir({ 'en-US/release_notes.txt': 'X\n', 'fr-FR/release_notes.txt': 'Y\n' }), commit),
    ).rejects.toThrow('version 2.0.0 has no localization for fr-FR; add the locale with push-listing first');
    expect(fake.writes()).toEqual([]);
  });

  it('a version whose localization list comes back empty is an error, not "No changes"', async () => {
    const fake = fakeWith({ versionLocalizations: {} });
    await expect(notes(session(fake), metadataDir({ 'en-US/release_notes.txt': 'Fixes\n' }), commit)).rejects.toThrow(
      'version 2.0.0 has no localization for en-US',
    );
  });

  it('a failing localization read is an error', async () => {
    const fake = fakeWith().failOn('listVersionLocalizations', new Error('HTTP 500'));
    const s = session(fake);
    await expect(notes(s, metadataDir({ 'en-US/release_notes.txt': 'Fixes\n' }), commit)).rejects.toThrow('HTTP 500');
    expect(s.cap.out).toEqual([]);
  });

  it('an empty release_notes.txt is a local error before any API call', async () => {
    const fake = fakeWith();
    const root = metadataDir({ 'en-US/release_notes.txt': ' \n' });
    await expect(notes(session(fake), root, commit)).rejects.toThrow(
      `release notes failed local checks:\n  - en-US: release notes are empty (${join(root, 'en-US', 'release_notes.txt')})`,
    );
    expect(fake.calls).toEqual([]);
  });

  it('notes over 4000 chars are a local error before any API call', async () => {
    const fake = fakeWith();
    await expect(notes(session(fake), metadataDir({ 'en-US/release_notes.txt': `${'x'.repeat(4001)}\n` }), commit)).rejects.toThrow(
      'en-US: release notes are 4001 chars (max 4000)',
    );
    expect(fake.calls).toEqual([]);
  });

  it('exactly 4000 chars is allowed', async () => {
    const fake = fakeWith();
    await notes(session(fake), metadataDir({ 'en-US/release_notes.txt': `${'x'.repeat(4000)}\n` }), commit);
    expect(fake.writes()).toEqual(['updateVersionLocalization']);
  });

  it('no release_notes.txt anywhere is an error before any API call', async () => {
    const fake = fakeWith();
    const root = metadataDir({ 'en-US/description.txt': 'D\n' });
    await expect(notes(session(fake), root, commit)).rejects.toThrow(`no <locale>/release_notes.txt under ${root}`);
    expect(fake.calls).toEqual([]);
  });

  it('an update that returns ok but changes nothing fails verification', async () => {
    const fake = fakeWith();
    fake.updateVersionLocalization = async (id, fields) => {
      fake.calls.push({ method: 'updateVersionLocalization', args: [id, fields] });
    };
    await expect(notes(session(fake), metadataDir({ 'en-US/release_notes.txt': 'New\n' }), commit)).rejects.toThrow(
      'still differs:\n  - en-US version 2.0.0 whatsNew: "Fixes" -> "New"',
    );
  });

  it('a mid-plan failure names what was and was not applied', async () => {
    const fake = withGerman().failOn('updateVersionLocalization', new Error('HTTP 409'), 1);
    const root = metadataDir({ 'en-US/release_notes.txt': 'New\n', 'de-DE/release_notes.txt': 'Neu\n' });
    await expect(notes(session(fake), root, commit)).rejects.toThrow(
      'change 1/2 failed: de-DE version 2.0.0 whatsNew: "" -> "Neu": HTTP 409\n' +
        '  applied before the failure: none\n  not applied:\n    en-US version 2.0.0 whatsNew: "Fixes" -> "New"',
    );
    expect(fake.writes()).toEqual(['updateVersionLocalization']);
  });
});
