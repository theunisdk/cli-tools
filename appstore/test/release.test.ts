import { describe, expect, it } from 'vitest';
import type { PhasedRelease, Version } from '../src/api';
import { release, type ReleaseAction } from '../src/commands/release';
import { FakeAsc } from './helpers/fakeAsc';
import { appRepo, runCli, session, standardSeed } from './helpers/fixtures';

const [EDIT, LIVE] = standardSeed().versions! as [Version, Version];

/** 2.0.0 approved and waiting for a manual release, 1.0.0 live. */
const pending = (phased?: PhasedRelease) =>
  new FakeAsc(standardSeed({ versions: [{ ...EDIT, state: 'PENDING_DEVELOPER_RELEASE', phasedRelease: phased }, LIVE] }));
/** 2.0.0 live and rolling out with the given phased release, 1.0.0 replaced. */
const rolling = (state: string) =>
  new FakeAsc(
    standardSeed({
      versions: [
        { ...EDIT, state: 'READY_FOR_DISTRIBUTION', phasedRelease: { id: 'pr-1', state } },
        { ...LIVE, state: 'REPLACED_WITH_NEW_VERSION' },
      ],
    }),
  );

const commit = { commit: true };
const validate = { commit: false };

describe('release: release a PENDING_DEVELOPER_RELEASE version', () => {
  it('validate-only describes the release and writes nothing', async () => {
    const fake = pending();
    const s = session(fake);
    expect(await release(s, 'release', validate)).toBe('validated');
    expect(s.cap.out).toContain('  version 2.0.0: release to the App Store');
    expect(fake.writes()).toEqual([]);
  });

  it('commit -> createReleaseRequest, version live, verified by getVersion', async () => {
    const fake = pending();
    const s = session(fake);
    expect(await release(s, 'release', commit)).toBe('committed');
    expect(fake.writes()).toEqual(['createReleaseRequest']);
    expect(fake.callsTo('createReleaseRequest')[0]!.args).toEqual(['ver-edit']);
    expect(fake.version('2.0.0').state).toBe('READY_FOR_DISTRIBUTION');
    expect(fake.methods().at(-1)).toBe('getVersion');
    expect(s.cap.out.at(-1)).toBe('COMMITTED 1 change(s); a re-read confirms App Store Connect matches.');
  });

  it('with a phased release: says it starts, and it ends ACTIVE', async () => {
    const fake = pending({ id: 'pr-1', state: 'INACTIVE' });
    const s = session(fake);
    await release(s, 'release', commit);
    expect(s.cap.out).toContain('  version 2.0.0: release to the App Store (phased release starts)');
    expect(fake.version('2.0.0').phasedRelease?.state).toBe('ACTIVE');
  });

  it('nothing pending -> error, nothing written', async () => {
    const fake = new FakeAsc(standardSeed());
    await expect(release(session(fake), 'release', commit)).rejects.toThrow('no version in PENDING_DEVELOPER_RELEASE');
    expect(fake.writes()).toEqual([]);
  });

  it('--version naming a version that is not pending -> error', async () => {
    const fake = pending();
    await expect(release(session(fake), 'release', { ...commit, version: '1.0.0' })).rejects.toThrow(
      'version 1.0.0 is READY_FOR_DISTRIBUTION, not PENDING_DEVELOPER_RELEASE',
    );
    expect(fake.writes()).toEqual([]);
  });

  it('--version naming no version -> error', async () => {
    const fake = pending();
    await expect(release(session(fake), 'release', { ...commit, version: '9.9.9' })).rejects.toThrow(
      "no version 9.9.9 among the app's 2 iOS versions (2.0.0, 1.0.0)",
    );
  });

  it('an ok release request that changed nothing fails the verify', async () => {
    const fake = pending();
    fake.createReleaseRequest = async () => {};
    await expect(release(session(fake), 'release', commit)).rejects.toThrow(
      'still differs:\n  - version 2.0.0 is still PENDING_DEVELOPER_RELEASE',
    );
  });

  it('a failed release request is reported as not applied', async () => {
    const fake = pending().failOn('createReleaseRequest', new Error('HTTP 409'));
    await expect(release(session(fake), 'release', commit)).rejects.toThrow(
      'change 1/1 failed: version 2.0.0: release to the App Store: HTTP 409',
    );
    expect(fake.version('2.0.0').state).toBe('PENDING_DEVELOPER_RELEASE');
  });
});

describe('release: phased release transitions', () => {
  it.each([
    ['pause', 'ACTIVE', 'PAUSED'],
    ['resume', 'PAUSED', 'ACTIVE'],
    ['complete', 'ACTIVE', 'COMPLETE'],
    ['complete', 'PAUSED', 'COMPLETE'],
  ] as const)('%s: %s -> %s', async (action, from, to) => {
    const fake = rolling(from);
    const s = session(fake);
    expect(await release(s, action, commit)).toBe('committed');
    expect(fake.writes()).toEqual(['updatePhasedRelease']);
    expect(fake.callsTo('updatePhasedRelease')[0]!.args).toEqual(['pr-1', to]);
    expect(fake.version('2.0.0').phasedRelease?.state).toBe(to);
    expect(s.cap.out).toContain(`applied 1/1: version 2.0.0: phased release ${from} -> ${to}`);
    expect(fake.methods().at(-1)).toBe('getVersion');
  });

  it('validate-only transition writes nothing', async () => {
    const fake = rolling('ACTIVE');
    expect(await release(session(fake), 'pause', validate)).toBe('validated');
    expect(fake.writes()).toEqual([]);
    expect(fake.version('2.0.0').phasedRelease?.state).toBe('ACTIVE');
  });

  it.each([
    ['pause', 'PAUSED'],
    ['resume', 'ACTIVE'],
  ] as const)('%s when already %s -> No changes', async (action, state) => {
    const fake = rolling(state);
    expect(await release(session(fake), action, commit)).toBe('no-changes');
    expect(fake.writes()).toEqual([]);
  });

  it('complete on an already COMPLETE release named by --version -> No changes', async () => {
    const fake = rolling('COMPLETE');
    expect(await release(session(fake), 'complete', { ...commit, version: '2.0.0' })).toBe('no-changes');
    expect(fake.writes()).toEqual([]);
  });

  it.each([
    ['pause', 'INACTIVE'],
    ['resume', 'COMPLETE'],
    ['pause', 'COMPLETE'],
    ['complete', 'INACTIVE'],
  ] as const)('%s from %s (via --version) -> invalid transition', async (action, state) => {
    const fake = rolling(state);
    await expect(release(session(fake), action, { ...commit, version: '2.0.0' })).rejects.toThrow(
      `version 2.0.0: cannot ${action} a phased release that is ${state}`,
    );
    expect(fake.writes()).toEqual([]);
  });

  it('no ACTIVE or PAUSED phased release -> error', async () => {
    const fake = rolling('COMPLETE');
    await expect(release(session(fake), 'pause', commit)).rejects.toThrow('no version with an ACTIVE or PAUSED phased release');
    expect(fake.writes()).toEqual([]);
  });

  it('--version naming a version without a phased release -> error', async () => {
    const fake = rolling('ACTIVE');
    await expect(release(session(fake), 'pause', { ...commit, version: '1.0.0' })).rejects.toThrow(
      'version 1.0.0 has no phased release',
    );
  });

  it('an update answered with the old state is an error', async () => {
    const fake = rolling('ACTIVE');
    fake.updatePhasedRelease = async (id: string) => ({ id, state: 'ACTIVE' });
    await expect(release(session(fake), 'pause', commit)).rejects.toThrow('phased release is ACTIVE after the update, expected PAUSED');
  });

  it('an update that reads back unchanged fails the verify', async () => {
    const fake = rolling('ACTIVE');
    fake.updatePhasedRelease = async (id: string, state) => ({ id, state });
    await expect(release(session(fake), 'pause', commit)).rejects.toThrow('still differs:\n  - phased release is ACTIVE, expected PAUSED');
  });
});

describe('release: CLI', () => {
  it('unknown action -> error before any API call', async () => {
    const fake = rolling('ACTIVE');
    const { repo } = appRepo();
    const { code, cap, requests } = await runCli(['release', 'stop', '--commit'], fake, repo);
    expect(code).toBe(1);
    expect(cap.err).toContain('appstore: error: release stop: expected one of release, pause, resume, complete');
    expect(requests).toEqual([]);
    expect(fake.calls).toEqual([]);
  });

  it('no action defaults to release', async () => {
    const fake = pending();
    const { repo } = appRepo();
    const { code } = await runCli(['release', '--commit'], fake, repo);
    expect(code).toBe(0);
    expect(fake.writes()).toEqual(['createReleaseRequest']);
  });

  it.each(['pause', 'resume', 'complete'] satisfies ReleaseAction[])('release %s validate-only via CLI writes nothing', async (a) => {
    const fake = rolling(a === 'resume' ? 'PAUSED' : 'ACTIVE');
    const { repo } = appRepo();
    const { code, requests } = await runCli(['release', a], fake, repo);
    expect(code).toBe(0);
    expect(requests[0]?.readOnly).toBe(true);
    expect(fake.writes()).toEqual([]);
  });
});
