import { describe, expect, it } from 'vitest';
import type { Release, Track } from '../src/api';
import { notes } from '../src/commands/notes';
import { FakePlay } from './helpers/fakePlay';
import { appRepo, metadataDir, runCli, session, type Files } from './helpers/fixtures';

const older: Release = { versionCodes: ['1004'], status: 'completed', releaseNotes: [{ language: 'en-US', text: 'old' }] };
const target: Release = { versionCodes: ['1005'], status: 'inProgress', userFraction: 0.2 };
const draft: Release = { versionCodes: ['1006'], status: 'draft' };

const fakeWith = (releases: Release[]) => new FakePlay({ tracks: [{ track: 'production', releases }] });
const opts = { commit: false, changesNotSentForReview: false };
const args = { track: 'production', versionCode: '1005', defaultLocale: 'en-US' };
const sentReleases = (fake: FakePlay) => (fake.callsTo('updateTrack')[0]?.args[1] as Track | undefined)?.releases;

const files: Files = {
  'en-US/changelogs/1005.txt': 'English 1005\n',
  'en-US/changelogs/default.txt': 'English default\n',
  'de-DE/changelogs/default.txt': 'Deutsch default\n',
};

describe('notes', () => {
  it('sets notes from changelogs/<vc>.txt, falling back to default.txt per locale', async () => {
    const fake = fakeWith([target]);
    await notes(session(fake), metadataDir(files), args, opts);
    expect(sentReleases(fake)?.[0]?.releaseNotes).toEqual([
      { language: 'de-DE', text: 'Deutsch default' },
      { language: 'en-US', text: 'English 1005' },
    ]);
  });

  it('keeps every other release on the track untouched', async () => {
    const fake = fakeWith([older, target, draft]);
    await notes(session(fake), metadataDir(files), args, opts);
    const sent = sentReleases(fake);
    expect(sent?.[0]).toEqual(older);
    expect(sent?.[2]).toEqual(draft);
    expect(sent?.[1]).toEqual({ ...target, releaseNotes: expect.any(Array) });
  });

  it('without --version-code updates the newest release on the track', async () => {
    const fake = fakeWith([older, target]);
    const s = session(fake);
    await notes(s, metadataDir(files), { track: 'production', defaultLocale: 'en-US' }, opts);
    expect(s.cap.out.some((l) => l.includes('using newest production release') && l.includes('1005'))).toBe(true);
    expect(sentReleases(fake)?.[1]?.releaseNotes).toContainEqual({ language: 'en-US', text: 'English 1005' });
    expect(sentReleases(fake)?.[0]).toEqual(older);
  });

  it('identical notes -> "No changes", no updateTrack', async () => {
    const fake = fakeWith([
      {
        ...target,
        releaseNotes: [
          { language: 'en-US', text: 'English 1005' },
          { language: 'de-DE', text: 'Deutsch default' },
        ],
      },
    ]);
    const s = session(fake);
    const outcome = await notes(s, metadataDir(files), args, opts);
    expect(outcome).toBe('no-changes');
    expect(fake.methods()).not.toContain('updateTrack');
    expect(s.cap.out.some((l) => l.startsWith('No changes'))).toBe(true);
  });

  it('a version code not on the track is an error', async () => {
    const fake = fakeWith([older]);
    await expect(notes(session(fake), metadataDir(files), args, opts)).rejects.toThrow(
      'track production has no release with versionCode 1005',
    );
  });

  it('through the CLI with --commit the notes go live', async () => {
    const fake = fakeWith([older, target]);
    const { repo } = appRepo({}, files);
    const { code } = await runCli(['notes', '--track', 'production', '--version-code', '1005', '--commit'], fake, repo);
    expect(code).toBe(0);
    expect(fake.liveTrack('production')?.[1]?.releaseNotes).toHaveLength(2);
    expect(fake.liveTrack('production')?.[0]).toEqual(older);
  });
});
