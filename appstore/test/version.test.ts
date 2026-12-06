import { describe, expect, it } from 'vitest';
import type { Version } from '../src/api';
import { version } from '../src/commands/version';
import { FakeAsc, type StoredBuild } from './helpers/fakeAsc';
import { appRepo, fakeWith, runCli, session, standardSeed } from './helpers/fixtures';

const LIVE = standardSeed().versions![1]!;
const B11: StoredBuild = standardSeed().builds![0]!;
/** Only the live 1.0.0: no editable version yet. */
const liveOnly = (builds: StoredBuild[] = [B11]) => new FakeAsc(standardSeed({ versions: [LIVE], builds }));

const commit = { commit: true };
const validate = { commit: false };

describe('version: create', () => {
  it('validate-only describes the create and writes nothing', async () => {
    const fake = liveOnly();
    const s = session(fake);
    expect(await version(s, '2.0.0', { ...validate, build: '11' })).toBe('validated');
    expect(s.cap.out).toContain('  create version 2.0.0 (IOS) with build 11');
    expect(fake.writes()).toEqual([]);
  });

  it('creates the version without a build', async () => {
    const fake = liveOnly();
    const s = session(fake);
    expect(await version(s, '2.0.0', commit)).toBe('committed');
    expect(fake.writes()).toEqual(['createVersion']);
    expect(fake.callsTo('createVersion')[0]!.args).toEqual(['2.0.0', undefined]);
    expect(fake.version('2.0.0').state).toBe('PREPARE_FOR_SUBMISSION');
    expect(fake.version('2.0.0').build).toBeUndefined();
    expect(fake.methods().slice(-1)).toEqual(['listVersions']);
    expect(s.cap.out.at(-1)).toBe('COMMITTED 1 change(s); a re-read confirms App Store Connect matches.');
  });

  it('creates the version with --build attached', async () => {
    const fake = liveOnly();
    await version(session(fake), '2.0.0', { ...commit, build: '11' });
    expect(fake.writes()).toEqual(['createVersion']);
    expect(fake.callsTo('createVersion')[0]!.args).toEqual(['2.0.0', 'b-11']);
    expect(fake.version('2.0.0').build?.id).toBe('b-11');
  });

  it('refuses when another editable version exists', async () => {
    const fake = fakeWith();
    await expect(version(session(fake), '2.1.0', commit)).rejects.toThrow(
      'version 2.0.0 is already PREPARE_FOR_SUBMISSION; App Store Connect allows one editable version',
    );
    expect(fake.writes()).toEqual([]);
  });

  it.each(['0.9.0', '1.0', '1'])('refuses %s: not higher than the newest 1.0.0', async (vs) => {
    const fake = liveOnly();
    await expect(version(session(fake), vs, commit)).rejects.toThrow(`version ${vs} is not higher than the newest version 1.0.0`);
    expect(fake.writes()).toEqual([]);
  });

  it('a create whose ok response dropped the build fails the verify', async () => {
    const fake = liveOnly();
    const real = fake.createVersion.bind(fake);
    fake.createVersion = (vs: string) => real(vs, undefined);
    await expect(version(session(fake), '2.0.0', { ...commit, build: '11' })).rejects.toThrow(
      'still differs:\n  - version 2.0.0 has build none, not 11',
    );
  });

  it('a create whose ok response created nothing fails the verify', async () => {
    const fake = liveOnly();
    fake.createVersion = async (): Promise<Version> => ({ ...LIVE, id: 'ghost', versionString: '2.0.0' });
    await expect(version(session(fake), '2.0.0', commit)).rejects.toThrow('still differs:\n  - version 2.0.0 does not exist');
  });

  it('a failed create is reported as not applied', async () => {
    const fake = liveOnly().failOn('createVersion', new Error('HTTP 409'));
    await expect(version(session(fake), '2.0.0', commit)).rejects.toThrow(
      'change 1/1 failed: create version 2.0.0 (IOS): HTTP 409\n  applied before the failure: none',
    );
  });
});

describe('version: existing', () => {
  it('existing version without --build -> No changes', async () => {
    const fake = fakeWith();
    const s = session(fake);
    expect(await version(s, '2.0.0', commit)).toBe('no-changes');
    expect(s.cap.out[0]).toBe('version 2.0.0 exists [PREPARE_FOR_SUBMISSION]');
    expect(fake.writes()).toEqual([]);
  });

  it('attaches --build to the existing editable version', async () => {
    const fake = fakeWith();
    const s = session(fake);
    await version(s, '2.0.0', { ...commit, build: '11' });
    expect(s.cap.out).toContain('  version 2.0.0: attach build 11 (was none)');
    expect(fake.writes()).toEqual(['setVersionBuild']);
    expect(fake.callsTo('setVersionBuild')[0]!.args).toEqual(['ver-edit', 'b-11']);
    expect(fake.version('2.0.0').build?.id).toBe('b-11');
    expect(s.cap.out.at(-1)).toMatch(/^COMMITTED 1 change\(s\); a re-read confirms/);
  });

  it('replaces a different attached build, naming the old one', async () => {
    const b12: StoredBuild = { ...B11, id: 'b-12', version: '12' };
    const fake = fakeWith({ builds: [B11, b12] });
    fake.version('2.0.0').build = { id: 'b-11', version: '11', processingState: 'VALID', expired: false };
    const s = session(fake);
    await version(s, '2.0.0', { ...commit, build: '12' });
    expect(s.cap.out).toContain('  version 2.0.0: attach build 12 (was 11)');
    expect(fake.version('2.0.0').build?.id).toBe('b-12');
  });

  it('build already attached -> No changes', async () => {
    const fake = fakeWith();
    fake.version('2.0.0').build = { id: 'b-11', version: '11', processingState: 'VALID', expired: false };
    expect(await version(session(fake), '2.0.0', { ...commit, build: '11' })).toBe('no-changes');
    expect(fake.writes()).toEqual([]);
  });

  it('an ok setVersionBuild that changed nothing fails the verify', async () => {
    const fake = fakeWith();
    fake.setVersionBuild = async () => {};
    await expect(version(session(fake), '2.0.0', { ...commit, build: '11' })).rejects.toThrow(
      'still differs:\n  - version 2.0.0 has build none, not 11',
    );
  });

  it('existing non-editable version + a new build -> error', async () => {
    const fake = fakeWith({ builds: [{ ...B11, id: 'b-12', version: '12', versionString: '1.0.0' }] });
    await expect(version(session(fake), '1.0.0', { ...commit, build: '12' })).rejects.toThrow(
      'version 1.0.0 is READY_FOR_DISTRIBUTION; its build can no longer change',
    );
    expect(fake.writes()).toEqual([]);
  });
});

describe('version: build checks', () => {
  it('build not found -> error, distinct from a failed lookup', async () => {
    const fake = fakeWith();
    await expect(version(session(fake), '2.0.0', { ...commit, build: '99' })).rejects.toThrow(
      'no build 99 uploaded for version 2.0.0',
    );
    const failing = fakeWith().failOn('findBuilds', new Error('HTTP 500'));
    await expect(version(session(failing), '2.0.0', { ...commit, build: '11' })).rejects.toThrow('HTTP 500');
    expect(fake.writes()).toEqual([]);
    expect(failing.writes()).toEqual([]);
  });

  it.each([
    [{ processingState: 'PROCESSING' }, 'build 11 is PROCESSING, not VALID'],
    [{ expired: true }, 'build 11 has expired'],
    [{ buildAudienceType: 'INTERNAL_ONLY' }, 'build 11 is INTERNAL_ONLY (TestFlight internal), not App Store eligible'],
  ] as const)('unusable build %o -> error', async (over, msg) => {
    const fake = fakeWith({ builds: [{ ...B11, ...over }] });
    await expect(version(session(fake), '2.0.0', { ...commit, build: '11' })).rejects.toThrow(msg);
    expect(fake.writes()).toEqual([]);
  });

  it('two builds with the same number -> error', async () => {
    const fake = fakeWith({ builds: [B11, { ...B11, id: 'b-11b' }] });
    await expect(version(session(fake), '2.0.0', { ...commit, build: '11' })).rejects.toThrow('2 builds numbered 11 for version 2.0.0');
  });

  it.each(['v2.0.0', '2.0.0.1', '2.0-beta', ''])('bad versionString %j -> error before any API call', async (vs) => {
    const fake = fakeWith();
    await expect(version(session(fake), vs, commit)).rejects.toThrow('expected e.g. 2.5.3');
    expect(fake.calls).toEqual([]);
  });

  it.each(['abc', '11a', '1.2.3.4'])('bad --build %j -> error before any API call', async (b) => {
    const fake = fakeWith();
    await expect(version(session(fake), '2.0.0', { ...commit, build: b })).rejects.toThrow(`--build "${b}": expected the build number`);
    expect(fake.calls).toEqual([]);
  });

  it('CLI: version 2.0.0 --build 11 --commit attaches the build with a writable session', async () => {
    const fake = fakeWith();
    const { repo } = appRepo();
    const { code, requests } = await runCli(['version', '2.0.0', '--build', '11', '--commit'], fake, repo);
    expect(code).toBe(0);
    expect(requests[0]?.readOnly).toBe(false);
    expect(fake.writes()).toEqual(['setVersionBuild']);
  });
});
