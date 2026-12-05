import { describe, expect, it } from 'vitest';
import type { Release, Track } from '../src/api';
import { promote, type PromoteArgs } from '../src/commands/promote';
import { FakePlay } from './helpers/fakePlay';
import { appRepo, metadataDir, runCli, session, type Files } from './helpers/fixtures';

const notesFiles: Files = { 'en-US/changelogs/default.txt': 'Bug fixes\n' };
const enNotes = [{ language: 'en-US', text: 'Bug fixes' }];

const internal: Track = {
  track: 'internal',
  releases: [
    { versionCodes: ['1004'], status: 'completed' },
    { name: '1.0.5', versionCodes: ['1005'], status: 'completed' },
  ],
};

function fakeWith(production: Release[], from: Track = internal) {
  return new FakePlay({ tracks: [from, { track: 'production', releases: production }] });
}

const baseArgs: PromoteArgs = {
  from: 'internal',
  to: 'production',
  defaultLocale: 'en-US',
  promoteRequiresVersionCode: false,
};
const opts = { commit: false, changesNotSentForReview: false };

/** The releases promote sent in its updateTrack call. */
const sentReleases = (fake: FakePlay) => (fake.callsTo('updateTrack')[0]?.args[1] as Track | undefined)?.releases;

describe('promote: refusals', () => {
  it('promoteRequiresVersionCode without --version-code is refused before any API call', async () => {
    const fake = fakeWith([]);
    const { repo } = appRepo({ promoteRequiresVersionCode: true }, notesFiles);
    const { code, cap } = await runCli(['promote'], fake, repo);
    expect(code).toBe(1);
    expect(cap.text()).toContain('pass --version-code');
    expect(fake.calls).toEqual([]);
  });

  it('--package matching the repo config still honours promoteRequiresVersionCode', async () => {
    const fake = fakeWith([]);
    const { repo } = appRepo({ promoteRequiresVersionCode: true }, notesFiles);
    const { code, cap } = await runCli(['promote', '--package', 'com.example.app', '--key', 'env:K'], fake, repo);
    expect(code).toBe(1);
    expect(cap.text()).toContain('pass --version-code');
    expect(fake.calls).toEqual([]);
  });

  it('--from equal to --to is refused before any API call', async () => {
    const fake = fakeWith([]);
    await expect(
      promote(session(fake), metadataDir(notesFiles), { ...baseArgs, to: 'internal' }, opts),
    ).rejects.toThrow('--from and --to must differ');
    expect(fake.calls).toEqual([]);
  });

  it('a version code not on the source track is an error', async () => {
    const fake = fakeWith([]);
    await expect(
      promote(session(fake), metadataDir(notesFiles), { ...baseArgs, versionCode: '999' }, opts),
    ).rejects.toThrow('internal has no release with versionCode 999');
    expect(fake.methods()).not.toContain('updateTrack');
  });

  it('a version code already on production is an error', async () => {
    const fake = fakeWith([{ versionCodes: ['1005'], status: 'completed' }]);
    await expect(
      promote(session(fake), metadataDir(notesFiles), { ...baseArgs, versionCode: '1005' }, opts),
    ).rejects.toThrow('versionCode 1005 is already on production');
  });

  it('production with an inProgress release is an error', async () => {
    const fake = fakeWith([{ versionCodes: ['1003'], status: 'inProgress', userFraction: 0.2 }]);
    await expect(
      promote(session(fake), metadataDir(notesFiles), { ...baseArgs, versionCode: '1005' }, opts),
    ).rejects.toThrow('production has a staged rollout in progress');
  });

  it('newest source release with two version codes and no --version-code is an error', async () => {
    const fake = fakeWith([], { track: 'internal', releases: [{ versionCodes: ['1006', '1007'], status: 'completed' }] });
    await expect(promote(session(fake), metadataDir(notesFiles), baseArgs, opts)).rejects.toThrow(
      'has 2 version codes: pass --version-code',
    );
  });

  it.each(['1', '0', 'abc'])('--rollout %s is an error before any API call', async (value) => {
    const fake = fakeWith([]);
    const { repo } = appRepo({}, notesFiles);
    const { code, cap } = await runCli(['promote', '--version-code', '1005', '--rollout', value], fake, repo);
    expect(code).toBe(1);
    expect(cap.text()).toContain(`rollout fraction "${value}" must be a number between 0 and 1`);
    expect(fake.calls).toEqual([]);
  });

  it('a locale without notes is an error before any API call', async () => {
    const fake = fakeWith([]);
    const root = metadataDir({ ...notesFiles, 'fr-FR/title.txt': 'Titre\n' });
    await expect(promote(session(fake), root, { ...baseArgs, versionCode: '1005' }, opts)).rejects.toThrow(
      'fr-FR: no changelogs/1005.txt or changelogs/default.txt',
    );
    expect(fake.calls).toEqual([]);
  });

  it('notes over 500 chars are an error before any API call', async () => {
    const fake = fakeWith([]);
    const root = metadataDir({ 'en-US/changelogs/default.txt': `${'x'.repeat(501)}\n` });
    await expect(promote(session(fake), root, baseArgs, opts)).rejects.toThrow(/release notes are 501 chars \(max 500\)/);
    expect(fake.calls).toEqual([]);
  });
});

describe('promote: which changelogs are checked', () => {
  const long = `${'x'.repeat(501)}\n`;

  it('a stale over-limit changelogs/900.txt does not block --version-code 1005', async () => {
    const fake = fakeWith([]);
    const root = metadataDir({ ...notesFiles, 'en-US/changelogs/900.txt': long });
    await expect(promote(session(fake), root, { ...baseArgs, versionCode: '1005' }, opts)).resolves.toBe('validated');
  });

  it('an over-limit default.txt blocks --version-code 1005 before any API call', async () => {
    const fake = fakeWith([]);
    const root = metadataDir({ 'en-US/changelogs/default.txt': long, 'en-US/changelogs/1005.txt': 'ok\n' });
    await expect(promote(session(fake), root, { ...baseArgs, versionCode: '1005' }, opts)).rejects.toThrow(
      /default\.txt/,
    );
    expect(fake.calls).toEqual([]);
  });

  it('an over-limit 1005.txt blocks --version-code 1005 before any API call', async () => {
    const fake = fakeWith([]);
    const root = metadataDir({ ...notesFiles, 'en-US/changelogs/1005.txt': long });
    await expect(promote(session(fake), root, { ...baseArgs, versionCode: '1005' }, opts)).rejects.toThrow(/1005\.txt/);
    expect(fake.calls).toEqual([]);
  });

  it('uses <versionCode>.txt over default.txt', async () => {
    const fake = fakeWith([]);
    const root = metadataDir({ ...notesFiles, 'en-US/changelogs/1005.txt': 'Specific\n' });
    await promote(session(fake), root, { ...baseArgs, versionCode: '1005' }, opts);
    expect(sentReleases(fake)?.at(-1)?.releaseNotes).toEqual([{ language: 'en-US', text: 'Specific' }]);
  });
});

describe('promote: the release it sends', () => {
  it('without --version-code promotes the newest internal release and prints it', async () => {
    const fake = fakeWith([]);
    const s = session(fake);
    await promote(s, metadataDir(notesFiles), baseArgs, opts);
    expect(s.cap.out).toContain('no --version-code: promoting newest internal release "1.0.5" [completed] versionCodes=1005');
    expect(sentReleases(fake)?.at(-1)?.versionCodes).toEqual(['1005']);
  });

  it('--rollout 0.1 sends an inProgress release with userFraction 0.1', async () => {
    const fake = fakeWith([]);
    await promote(session(fake), metadataDir(notesFiles), { ...baseArgs, versionCode: '1005', rollout: 0.1 }, opts);
    expect(sentReleases(fake)).toEqual([
      { name: '1.0.5', versionCodes: ['1005'], status: 'inProgress', userFraction: 0.1, releaseNotes: enNotes },
    ]);
  });

  it('no --rollout sends a completed release without userFraction', async () => {
    const fake = fakeWith([]);
    await promote(session(fake), metadataDir(notesFiles), { ...baseArgs, versionCode: '1005' }, opts);
    const sent = sentReleases(fake)?.at(-1);
    expect(sent?.status).toBe('completed');
    expect(sent).not.toHaveProperty('userFraction');
  });

  it('--rollout onto a track with a completed release keeps it as the fallback', async () => {
    const serving: Release = { versionCodes: ['1000'], status: 'completed', releaseNotes: [{ language: 'en-US', text: 'v1000' }] };
    const fake = fakeWith([serving]);
    await promote(session(fake), metadataDir(notesFiles), { ...baseArgs, versionCode: '1005', rollout: 0.1 }, opts);
    expect(sentReleases(fake)).toEqual([
      serving,
      { name: '1.0.5', versionCodes: ['1005'], status: 'inProgress', userFraction: 0.1, releaseNotes: enNotes },
    ]);
  });

  it('a full release drops old completed and halted releases and keeps drafts', async () => {
    const draft: Release = { versionCodes: ['1002'], status: 'draft' };
    const fake = fakeWith([
      { versionCodes: ['1000'], status: 'completed' },
      { versionCodes: ['1001'], status: 'halted', userFraction: 0.05 },
      draft,
    ]);
    await promote(session(fake), metadataDir(notesFiles), { ...baseArgs, versionCode: '1005' }, opts);
    expect(sentReleases(fake)).toEqual([
      draft,
      { name: '1.0.5', versionCodes: ['1005'], status: 'completed', releaseNotes: enNotes },
    ]);
  });

  it('--commit makes the new production list live', async () => {
    const fake = fakeWith([{ versionCodes: ['1000'], status: 'completed' }]);
    const { repo } = appRepo({}, notesFiles);
    const { code } = await runCli(['promote', '--version-code', '1005', '--rollout', '0.1', '--commit'], fake, repo);
    expect(code).toBe(0);
    expect(fake.liveTrack('production')?.map((r) => [r.versionCodes, r.status, r.userFraction])).toEqual([
      [['1000'], 'completed', undefined],
      [['1005'], 'inProgress', 0.1],
    ]);
  });
});

describe('promote: tracks', () => {
  it('a --to track that does not exist is an error', async () => {
    const fake = fakeWith([]);
    await expect(
      promote(session(fake), metadataDir(notesFiles), { ...baseArgs, to: 'beta', versionCode: '1005' }, opts),
    ).rejects.toThrow('track "beta" not found');
  });
});
