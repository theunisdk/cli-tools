import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { originalImageUrl, pull } from '../src/commands/pull';
import { FakePlay } from './helpers/fakePlay';
import { appRepo, captureIO, runCli, session, tempDir, writeFiles } from './helpers/fixtures';
import { png, shot } from './helpers/images';

const listing = { language: 'en-US', title: 'App', shortDescription: 'Short', fullDescription: 'Full\ntext\n' };

function liveFake(extra: ConstructorParameters<typeof FakePlay>[0] = {}) {
  return new FakePlay({
    listings: [listing],
    tracks: [{ track: 'production', releases: [] }],
    ...extra,
  });
}

describe('pull: failure vs nothing', () => {
  it('listListings throwing exits 1 with the API error, not "no listings"', async () => {
    const fake = liveFake().failOn('listListings', new Error('403 forbidden'));
    const { repo } = appRepo();
    const { code, cap } = await runCli(['pull'], fake, repo);
    expect(code).toBe(1);
    expect(cap.text()).toContain('403 forbidden');
    expect(cap.text()).not.toContain('no store listings');
  });

  it('listListings returning [] exits 1 with "no store listings"', async () => {
    const { repo } = appRepo();
    const { code, cap } = await runCli(['pull'], new FakePlay(), repo);
    expect(code).toBe(1);
    expect(cap.text()).toContain('no store listings');
  });

  it('a downloaded image whose sha256 differs from the API exits 1', async () => {
    const fake = liveFake({
      images: [{ language: 'en-US', type: 'phoneScreenshots', images: [{ data: shot('a'), sha256: 'f'.repeat(64) }] }],
    });
    const { repo } = appRepo();
    const { code, cap } = await runCli(['pull'], fake, repo);
    expect(code).toBe(1);
    expect(cap.text()).toContain("does not match Play's sha256");
  });

  it('an empty production track writes no changelog, says so, and exits 0', async () => {
    const { repo, root } = appRepo();
    const { code, cap } = await runCli(['pull'], liveFake(), repo);
    expect(code).toBe(0);
    expect(cap.text()).toContain('production track has no releases: no release notes written');
    expect(existsSync(join(root, 'en-US', 'changelogs'))).toBe(false);
  });
});

describe('pull: writes', () => {
  it('writes the listing so a value ending in a newline survives', async () => {
    const root = tempDir();
    await pull(session(liveFake()), root);
    expect(readFileSync(join(root, 'en-US', 'full_description.txt'), 'utf8')).toBe('Full\ntext\n\n');
  });

  it('writes notes of the newest production release as changelogs/<vc>.txt', async () => {
    const fake = liveFake({
      tracks: [
        {
          track: 'production',
          releases: [
            { versionCodes: ['10'], status: 'completed', releaseNotes: [{ language: 'en-US', text: 'old' }] },
            { versionCodes: ['12'], status: 'inProgress', releaseNotes: [{ language: 'en-US', text: 'newest' }] },
          ],
        },
      ],
    });
    const root = tempDir();
    await pull(session(fake), root);
    expect(readdirSync(join(root, 'en-US', 'changelogs'))).toEqual(['12.txt']);
    expect(readFileSync(join(root, 'en-US', 'changelogs', '12.txt'), 'utf8')).toBe('newest\n');
  });

  it('downloads the original image (=s0), not the resized default', async () => {
    const data = shot('orig');
    const fake = liveFake({ images: [{ language: 'en-US', type: 'phoneScreenshots', images: [data] }] });
    const root = tempDir();
    await pull(session(fake), root);
    expect(fake.callsTo('download')[0]?.args[0]).toMatch(/=s0$/);
    expect(readFileSync(join(root, 'en-US', 'images', 'phoneScreenshots', '01.jpg'))).toEqual(data);
  });

  it('removes stale local screenshots of a pulled type', async () => {
    const fake = liveFake({ images: [{ language: 'en-US', type: 'phoneScreenshots', images: [shot('a'), shot('b')] }] });
    const { repo, root } = appRepo({}, {
      'en-US/images/phoneScreenshots/01.jpg': shot('stale1'),
      'en-US/images/phoneScreenshots/02.jpg': shot('stale2'),
      'en-US/images/phoneScreenshots/03.png': png({ width: 400, height: 800 }),
    });
    const { code } = await runCli(['pull'], fake, repo);
    expect(code).toBe(0);
    const dir = join(root, 'en-US', 'images', 'phoneScreenshots');
    expect(readdirSync(dir).sort()).toEqual(['01.jpg', '02.jpg']);
    expect(readFileSync(join(dir, '01.jpg'))).toEqual(shot('a'));
    expect(readFileSync(join(dir, '02.jpg'))).toEqual(shot('b'));
  });

  it('removes local files of a type that has no live images', async () => {
    const root = tempDir();
    writeFiles(root, { 'en-US/images/icon.png': png({ width: 512, height: 512 }) });
    await pull(session(liveFake()), root);
    expect(existsSync(join(root, 'en-US', 'images', 'icon.png'))).toBe(false);
  });

  it('a production release with notes but no version code writes no changelog', async () => {
    const fake = liveFake({
      tracks: [{ track: 'production', releases: [{ status: 'completed', releaseNotes: [{ language: 'en-US', text: 'notes' }] }] }],
    });
    const root = tempDir();
    const cap = captureIO();
    await pull(session(fake, cap), root);
    expect(existsSync(join(root, 'en-US', 'changelogs'))).toBe(false);
    expect(cap.text()).toContain('has no version code to name a changelog: no release notes written');
  });

  it('reads through a read edit that is deleted, never committed', async () => {
    const fake = liveFake();
    await pull(session(fake), tempDir());
    expect(fake.methods()[0]).toBe('insertEdit');
    expect(fake.methods().at(-1)).toBe('deleteEdit');
    expect(fake.methods()).not.toContain('commitEdit');
  });
});

describe('originalImageUrl', () => {
  it('replaces a size suffix with =s0', () => {
    expect(originalImageUrl('https://play-lh.example/abc=w526-h296')).toBe('https://play-lh.example/abc=s0');
  });

  it('appends =s0 when there is no suffix', () => {
    expect(originalImageUrl('https://play-lh.example/abc')).toBe('https://play-lh.example/abc=s0');
  });
});
