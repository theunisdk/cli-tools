import { describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { PlayCliError } from '../src/errors';
import { FakePlay } from './helpers/fakePlay';
import { appRepo, captureIO, runCli, tempDir, writeFiles } from './helpers/fixtures';

describe('main', () => {
  it('--help returns 0 and prints usage', async () => {
    const { code, cap } = await runCli(['--help'], new FakePlay(), tempDir());
    expect(code).toBe(0);
    expect(cap.text()).toContain('Usage: play');
  });

  it('an unknown command returns non-zero', async () => {
    const { code, cap } = await runCli(['frobnicate'], new FakePlay(), tempDir());
    expect(code).not.toBe(0);
    expect(cap.err.join('\n')).toContain("unknown command 'frobnicate'");
  });

  it('a missing required option returns non-zero', async () => {
    const { repo } = appRepo();
    const { code } = await runCli(['notes'], new FakePlay(), repo);
    expect(code).not.toBe(0);
  });

  it('a CLI error is printed with the "play: error:" prefix', async () => {
    const { code, cap } = await runCli(['status'], new FakePlay(), tempDir());
    expect(code).toBe(1);
    expect(cap.err.at(-1)).toMatch(/^play: error: no play\.config\.json found/);
  });

  it('a googleapis error is printed with the Play API prefix and its message', async () => {
    const err = Object.assign(new Error('Request failed with status code 403'), {
      response: { data: { error: { message: 'The caller does not have permission', status: 'PERMISSION_DENIED' } } },
    });
    const fake = new FakePlay().failOn('insertEdit', err);
    const { repo } = appRepo();
    const { code, cap } = await runCli(['status'], fake, repo);
    expect(code).toBe(1);
    expect(cap.err.at(-1)).toBe('play: Play API error: The caller does not have permission [PERMISSION_DENIED]');
  });

  it('a mutating command announces validate-only mode on stderr', async () => {
    const { repo } = appRepo({}, { 'en-US/title.txt': 'T\n', 'en-US/short_description.txt': 'S\n', 'en-US/full_description.txt': 'F\n' });
    const fake = new FakePlay({ listings: [{ language: 'en-US', title: 'T', shortDescription: 'S', fullDescription: 'F' }] });
    const { cap } = await runCli(['push-listing'], fake, repo);
    expect(cap.err[0]).toBe('MODE: validate-only (no --commit), changesNotSentForReview=false');
  });
});

describe('status', () => {
  it('prints every track and its releases', async () => {
    const fake = new FakePlay({
      tracks: [
        { track: 'production', releases: [{ versionCodes: ['5'], status: 'inProgress', userFraction: 0.2 }] },
        { track: 'beta', releases: [] },
      ],
    });
    const { repo } = appRepo();
    const { code, cap } = await runCli(['status'], fake, repo);
    expect(code).toBe(0);
    expect(cap.out).toEqual([
      'com.example.app',
      'track production',
      '  release [inProgress] versionCodes=5 userFraction=0.2',
      'track beta: no releases',
    ]);
  });
});

describe('global options', () => {
  it('--dir works after the command', async () => {
    const { repo } = appRepo();
    const fake = new FakePlay({ tracks: [{ track: 'production', releases: [] }] });
    const { code } = await runCli(['status', '--dir', repo], fake, tempDir());
    expect(code).toBe(0);
  });

  it('--dir works after a nested rollout command', async () => {
    const { repo } = appRepo();
    const fake = new FakePlay({ tracks: [{ track: 'production', releases: [{ versionCodes: ['5'], status: 'inProgress', userFraction: 0.1 }] }] });
    const { code } = await runCli(['rollout', 'halt', '--dir', repo], fake, tempDir());
    expect(code).toBe(0);
    expect(fake.methods()).toContain('updateTrack');
  });

  it('--dir without a config plus --package uses the dir as the metadata dir', async () => {
    const dir = tempDir();
    writeFiles(dir, { 'en-US/title.txt': 'T\n', 'en-US/short_description.txt': 'S\n', 'en-US/full_description.txt': 'F\n' });
    const fake = new FakePlay();
    const { code } = await runCli(['--dir', dir, '--package', 'com.adhoc', 'push-listing'], fake, tempDir());
    expect(code).toBe(0);
    expect(fake.callsTo('updateListing')[0]?.args[1]).toMatchObject({ language: 'en-US', title: 'T' });
  });

  it('a usage error exits exactly 1', async () => {
    const { code } = await runCli(['frobnicate'], new FakePlay(), tempDir());
    expect(code).toBe(1);
  });
});

describe('status notes', () => {
  const longNotes = 'word '.repeat(30).trim();
  const fake = () =>
    new FakePlay({
      tracks: [{ track: 'production', releases: [{ versionCodes: ['5'], status: 'completed', releaseNotes: [{ language: 'en-US', text: longNotes }] }] }],
    });

  it('cuts notes to 70 chars by default', async () => {
    const { repo } = appRepo();
    const { cap } = await runCli(['status'], fake(), repo);
    expect(cap.out).toContain(`    notes en-US: ${longNotes.slice(0, 67)}...`);
  });

  it('--full prints notes in full', async () => {
    const { repo } = appRepo();
    const { cap } = await runCli(['status', '--full'], fake(), repo);
    expect(cap.out).toContain(`    notes en-US: ${longNotes}`);
  });
});

describe('local checks run before the key is loaded', () => {
  async function runWithKeyError(argv: string[], cwd: string) {
    const cap = captureIO();
    let made = 0;
    const code = await main(argv, {
      io: cap.io,
      cwd,
      makeApi: () => {
        made++;
        throw new PlayCliError('doppler exited 1: not logged in');
      },
    });
    return { code, cap, made };
  }

  it.each([
    ['notes', ['notes', '--track', 'production']],
    ['promote', ['promote', '--version-code', '1005']],
  ])('%s reports a bad changelog, not a key error', async (_name, argv) => {
    const { repo } = appRepo({}, { 'en-US/changelogs/default.txt': '\n' });
    const { code, cap, made } = await runWithKeyError(argv, repo);
    expect(code).toBe(1);
    expect(cap.text()).toContain('release notes');
    expect(cap.text()).not.toContain('doppler');
    expect(made).toBe(0);
  });

  it('a key error still fails a command that reaches Play', async () => {
    const { repo } = appRepo();
    const { code, cap, made } = await runWithKeyError(['status'], repo);
    expect(code).toBe(1);
    expect(cap.err.at(-1)).toBe('play: error: doppler exited 1: not logged in');
    expect(made).toBe(1);
  });

  it('the API is built once per command', async () => {
    const { repo } = appRepo();
    let made = 0;
    const fake = new FakePlay({ tracks: [{ track: 'production', releases: [] }] });
    const code = await main(['status'], { io: captureIO().io, cwd: repo, makeApi: () => (made++, fake) });
    expect(code).toBe(0);
    expect(made).toBe(1);
  });
});
