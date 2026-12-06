import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Track } from '../src/api';
import { promote } from '../src/commands/promote';
import { rollout } from '../src/commands/rollout';
import { inspectImage } from '../src/imageinfo';
import { loadServiceAccount } from '../src/key';
import { FakePlay } from './helpers/fakePlay';
import { appRepo, metadataDir, runCli, session } from './helpers/fixtures';
import { png, shot } from './helpers/images';

const notesFiles = { 'en-US/changelogs/default.txt': 'Bug fixes\n' };
const internalWithOta: Track = {
  track: 'internal',
  releases: [
    { versionCodes: ['1005'], status: 'completed' },
    { versionCodes: ['9999'], status: 'completed' },
  ],
};
const fake = () => new FakePlay({ tracks: [internalWithOta, { track: 'production', releases: [] }] });
const opts = { commit: false, changesNotSentForReview: false };

/** A FakePlay whose updateTrack answers with a track that does not hold what was sent. */
class LyingPlay extends FakePlay {
  override async updateTrack(editId: string, track: Track): Promise<Track> {
    await super.updateTrack(editId, track);
    return { track: track.track, releases: [] };
  }
}

describe('ad-hoc mode cannot promote without --version-code', () => {
  it('--package --dir with no config refuses promote without --version-code, before any API call', async () => {
    const api = fake();
    const dir = metadataDir(notesFiles);
    const { code, cap } = await runCli(['--package', 'com.holodek', '--key', 'env:K', '--dir', dir, 'promote', '--commit'], api, '/');
    expect(code).toBe(1);
    expect(cap.text()).toContain('ad-hoc mode (no play.config.json applies) requires --version-code');
    expect(api.calls).toEqual([]);
  });

  it('with an explicit --version-code, ad-hoc promote goes ahead', async () => {
    const api = fake();
    const dir = metadataDir(notesFiles);
    const { code } = await runCli(['--package', 'com.holodek', '--key', 'env:K', '--dir', dir, 'promote', '--version-code', '1005'], api, '/');
    expect(code).toBe(0);
  });
});

describe('empty values are errors, not "not given"', () => {
  it('--version-code "" is rejected instead of promoting the newest release', async () => {
    const api = fake();
    const { repo } = appRepo({}, notesFiles);
    const { code, cap } = await runCli(['promote', '--version-code', ''], api, repo);
    expect(code).toBe(1);
    expect(cap.text()).toContain('must be a positive integer');
    expect(api.methods()).not.toContain('updateTrack');
  });

  it('--version-code "" on notes is rejected', async () => {
    const { repo } = appRepo({}, notesFiles);
    const { code } = await runCli(['notes', '--track', 'internal', '--version-code', ''], fake(), repo);
    expect(code).toBe(1);
  });

  it('an empty key source never falls back to PLAY_SERVICE_ACCOUNT_JSON', () => {
    const env = { PLAY_SERVICE_ACCOUNT_JSON: JSON.stringify({ type: 'service_account', client_email: 'a', private_key: 'k' }) };
    expect(() => loadServiceAccount('', env)).toThrow('key source is empty');
  });
});

describe('pull is all-or-nothing', () => {
  it('a sha256 mismatch on a later image leaves earlier local files untouched', async () => {
    const api = new FakePlay({
      listings: [
        { language: 'en-US', title: 'New', shortDescription: 'S', fullDescription: 'F' },
        { language: 'fr-FR', title: 'Nouveau', shortDescription: 'S', fullDescription: 'F' },
      ],
      images: [{ language: 'fr-FR', type: 'phoneScreenshots', images: [{ data: shot('x'), sha256: 'f'.repeat(64) }] }],
      tracks: [{ track: 'production', releases: [] }],
    });
    const { repo, root } = appRepo({}, { 'en-US/title.txt': 'Old\n' });
    const { code } = await runCli(['pull'], api, repo);
    expect(code).toBe(1);
    expect(readdirSync(`${root}/en-US`)).toEqual(['title.txt']);
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(`${root}/en-US/title.txt`, 'utf8')).toBe('Old\n');
  });
});

describe('corrupt images', () => {
  it('an RGBA PNG with corrupt image data is unreadable, not "transparent"', () => {
    const good = png({ width: 1024, height: 500, colorType: 6 });
    const idat = good.indexOf('IDAT');
    const bad = Buffer.from(good);
    bad.fill(0x00, idat + 4, idat + 14);
    expect(inspectImage(bad)).toBeUndefined();
  });
});

describe('the track Play returns must hold what was sent', () => {
  it('promote fails when the updated track does not hold the promoted release', async () => {
    const api = new LyingPlay({ tracks: [internalWithOta, { track: 'production', releases: [] }] });
    const root = metadataDir(notesFiles);
    await expect(
      promote(session(api), root, { from: 'internal', to: 'production', versionCode: '1005', defaultLocale: 'en-US', promoteRequiresVersionCode: true }, opts),
    ).rejects.toThrow('does not hold versionCode 1005 as completed');
    expect(api.methods()).not.toContain('validateEdit');
    expect(api.methods()).toContain('deleteEdit');
  });

  it('rollout fails when the updated track does not hold the changed release', async () => {
    const api = new LyingPlay({ tracks: [{ track: 'production', releases: [{ versionCodes: ['7'], status: 'inProgress', userFraction: 0.1 }] }] });
    await expect(rollout(session(api), 'production', { kind: 'halt' }, opts)).rejects.toThrow('does not hold versionCodes 7 as halted');
    expect(api.methods()).not.toContain('validateEdit');
  });
});


describe('a changelog typo never sends default.txt instead', () => {
  it('promote --version-code 1005 with changelogs/1005.tx fails before any API call', async () => {
    const api = fake();
    const { repo } = appRepo({}, { 'en-US/changelogs/default.txt': 'Generic\n', 'en-US/changelogs/1005.tx': 'Real notes\n' });
    const { code, cap } = await runCli(['promote', '--version-code', '1005'], api, repo);
    expect(code).toBe(1);
    expect(cap.text()).toContain('en-US/changelogs/1005.tx');
    expect(api.calls).toEqual([]);
  });

  it('with a config, the promote refusal names the app setting, not ad-hoc mode', async () => {
    const { repo } = appRepo({ promoteRequiresVersionCode: true }, notesFiles);
    const { code, cap } = await runCli(['promote'], fake(), repo);
    expect(code).toBe(1);
    expect(cap.text()).toContain('this app sets promoteRequiresVersionCode');
    expect(cap.text()).not.toContain('ad-hoc');
  });
});
