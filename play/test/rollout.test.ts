import { describe, expect, it } from 'vitest';
import type { Release, Track } from '../src/api';
import { rollout } from '../src/commands/rollout';
import { FakePlay } from './helpers/fakePlay';
import { appRepo, runCli, session } from './helpers/fixtures';

const serving: Release = { versionCodes: ['1000'], status: 'completed', releaseNotes: [{ language: 'en-US', text: 'old' }] };
const draft: Release = { versionCodes: ['1002'], status: 'draft' };
const rolling: Release = { versionCodes: ['1005'], status: 'inProgress', userFraction: 0.1 };

const fakeWith = (releases: Release[]) => new FakePlay({ tracks: [{ track: 'production', releases }] });
const opts = { commit: false, changesNotSentForReview: false };
const sentReleases = (fake: FakePlay) => (fake.callsTo('updateTrack')[0]?.args[1] as Track | undefined)?.releases;

describe('rollout raise', () => {
  it('raising above the current fraction sends the new fraction, other releases untouched', async () => {
    const fake = fakeWith([serving, rolling, draft]);
    await rollout(session(fake), 'production', { kind: 'raise', fraction: 0.5 }, opts);
    expect(sentReleases(fake)).toEqual([serving, { ...rolling, userFraction: 0.5 }, draft]);
  });

  it.each([0.1, 0.05])('raising to %s (not above 0.1) is refused', async (fraction) => {
    const fake = fakeWith([serving, rolling]);
    await expect(rollout(session(fake), 'production', { kind: 'raise', fraction }, opts)).rejects.toThrow(
      'must be above the current userFraction 0.1',
    );
    expect(fake.methods()).not.toContain('updateTrack');
  });

  it('resumes a halted release at any fraction', async () => {
    const fake = fakeWith([serving, { ...rolling, status: 'halted' }]);
    await rollout(session(fake), 'production', { kind: 'raise', fraction: 0.05 }, opts);
    expect(sentReleases(fake)).toEqual([serving, { ...rolling, status: 'inProgress', userFraction: 0.05 }]);
  });
});

describe('rollout halt', () => {
  it('sets the inProgress release to halted, other releases untouched', async () => {
    const fake = fakeWith([serving, rolling, draft]);
    await rollout(session(fake), 'production', { kind: 'halt' }, opts);
    expect(sentReleases(fake)).toEqual([serving, { ...rolling, status: 'halted' }, draft]);
  });

  it('refuses when only a halted release exists', async () => {
    const fake = fakeWith([serving, { ...rolling, status: 'halted' }]);
    await expect(rollout(session(fake), 'production', { kind: 'halt' }, opts)).rejects.toThrow(
      'production has no inProgress release to halt',
    );
  });
});

describe('rollout complete', () => {
  it('completes the release without userFraction and drops the previously serving completed one', async () => {
    const fake = fakeWith([serving, rolling, draft]);
    await rollout(session(fake), 'production', { kind: 'complete' }, opts);
    expect(sentReleases(fake)).toEqual([{ versionCodes: ['1005'], status: 'completed' }, draft]);
  });

  it('completes a halted release', async () => {
    const fake = fakeWith([serving, { ...rolling, status: 'halted' }]);
    await rollout(session(fake), 'production', { kind: 'complete' }, opts);
    expect(sentReleases(fake)).toEqual([{ versionCodes: ['1005'], status: 'completed' }]);
  });
});

describe('rollout: no staged release', () => {
  it.each(['raise', 'halt', 'complete'] as const)('%s without an inProgress release is an error', async (kind) => {
    const fake = fakeWith([serving]);
    const action = kind === 'raise' ? { kind, fraction: 0.5 } : { kind };
    await expect(rollout(session(fake), 'production', action, opts)).rejects.toThrow(/production has no inProgress/);
    expect(fake.methods()).toEqual(['insertEdit', 'listTracks', 'deleteEdit']);
  });

  it('an unknown track is an error', async () => {
    const fake = fakeWith([rolling]);
    await expect(rollout(session(fake), 'beta', { kind: 'halt' }, opts)).rejects.toThrow('track "beta" not found');
  });
});

describe('rollout through the CLI', () => {
  it('rollout raise 0.5 --commit makes the new fraction live', async () => {
    const fake = fakeWith([serving, rolling]);
    const { repo } = appRepo();
    const { code } = await runCli(['rollout', 'raise', '0.5', '--commit'], fake, repo);
    expect(code).toBe(0);
    expect(fake.liveTrack('production')).toEqual([serving, { ...rolling, userFraction: 0.5 }]);
  });

  it('rollout halt --track beta acts on beta', async () => {
    const fake = new FakePlay({ tracks: [{ track: 'production', releases: [serving] }, { track: 'beta', releases: [rolling] }] });
    const { repo } = appRepo();
    const { code } = await runCli(['rollout', 'halt', '--track', 'beta'], fake, repo);
    expect(code).toBe(0);
    expect(fake.callsTo('updateTrack')[0]?.args[1]).toEqual({ track: 'beta', releases: [{ ...rolling, status: 'halted' }] });
  });

  it('rollout raise abc exits 1 before any API call', async () => {
    const fake = fakeWith([rolling]);
    const { repo } = appRepo();
    const { code } = await runCli(['rollout', 'raise', 'abc'], fake, repo);
    expect(code).toBe(1);
    expect(fake.calls).toEqual([]);
  });
});

/** A FakePlay whose updateTrack answers with every release's versionCodes in reverse order. */
class ReorderingPlay extends FakePlay {
  override async updateTrack(editId: string, track: Track): Promise<Track> {
    const after = await super.updateTrack(editId, track);
    return { ...after, releases: (after.releases ?? []).map((r) => ({ ...r, versionCodes: [...(r.versionCodes ?? [])].reverse() })) };
  }
}

describe('rollout: Play reorders the versionCodes of a multi-code release', () => {
  const multi: Release = { versionCodes: ['1005', '1006'], status: 'inProgress', userFraction: 0.1 };

  it.each([
    ['halt', { kind: 'halt' }],
    ['raise', { kind: 'raise', fraction: 0.5 }],
    ['complete', { kind: 'complete' }],
  ] as const)('%s still verifies and commits', async (_name, action) => {
    const fake = new ReorderingPlay({ tracks: [{ track: 'production', releases: [serving, multi] }] });
    await expect(rollout(session(fake), 'production', action, { ...opts, commit: true })).resolves.toBe('committed');
  });
});

describe('rollout: ambiguous', () => {
  it('several inProgress/halted releases is an error', async () => {
    const fake = fakeWith([rolling, { versionCodes: ['1006'], status: 'halted', userFraction: 0.01 }]);
    await expect(rollout(session(fake), 'production', { kind: 'complete' }, opts)).rejects.toThrow(
      'production has several inProgress/halted releases',
    );
    expect(fake.methods()).not.toContain('updateTrack');
  });
});
