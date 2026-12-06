import { mkdirSync, readdirSync, realpathSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main } from '../src/cli';
import { findConfig, parseConfig, requireMetadataDir, resolveContext } from '../src/config';
import { FakePlay } from './helpers/fakePlay';
import { appRepo, captureIO, chmodForTest, defaultConfig, permissionsIgnored, PKG, tempDir, writeFiles } from './helpers/fixtures';

const raw = (obj: Record<string, unknown>) => JSON.stringify(obj);

describe('findConfig / resolveContext: discovery', () => {
  it('walks up from a nested dir to store/play/play.config.json', () => {
    const { repo, root } = appRepo();
    const deep = join(repo, 'src', 'a', 'b');
    mkdirSync(deep, { recursive: true });
    expect(findConfig(deep)).toBe(join(root, 'play.config.json'));
  });

  it('uses the config dir as the metadata dir', () => {
    const { repo, root } = appRepo();
    const deep = join(repo, 'src');
    mkdirSync(deep, { recursive: true });
    const ctx = resolveContext({}, deep);
    expect(ctx.metadataDir).toBe(root);
    expect(ctx.config.packageName).toBe(PKG);
  });

  it('--dir pointing at the repo root finds store/play/play.config.json', () => {
    const { repo, root } = appRepo();
    expect(resolveContext({ dir: repo }, '/').metadataDir).toBe(root);
  });

  it('--dir without a config is an error naming --dir', () => {
    const dir = tempDir();
    expect(() => resolveContext({ dir }, '/')).toThrow(`no play.config.json found walking up from --dir ${dir}`);
  });

  it('--dir that is not a directory is an error', () => {
    expect(() => resolveContext({ dir: join(tempDir(), 'missing') }, '/')).toThrow('not a directory');
  });

  it('--dir above the config folder (store) is refused instead of becoming the metadata dir', () => {
    const { repo, root } = appRepo();
    expect(() => resolveContext({ dir: join(repo, 'store') }, '/')).toThrow(`is above the metadata dir ${root}:`);
  });

  it('--dir inside the config folder (store/play/en-US) is refused', () => {
    const { root } = appRepo({}, { 'en-US/title.txt': 'T' });
    expect(() => resolveContext({ dir: join(root, 'en-US') }, '/')).toThrow(`is inside the metadata dir ${root}:`);
  });

  it('pull --dir store writes nothing next to store/play', async () => {
    const { repo } = appRepo();
    const fake = new FakePlay({ listings: [{ language: 'en-US', title: 'T', shortDescription: 'S', fullDescription: 'F' }] });
    const cap = captureIO();
    const code = await main(['pull', '--dir', 'store'], { io: cap.io, cwd: repo, makeApi: () => fake });
    expect(code).toBe(1);
    expect(fake.calls).toEqual([]);
    expect(readdirSync(join(repo, 'store'))).toEqual(['play']);
  });

  it.skipIf(permissionsIgnored)('a config that cannot be checked is an error, not a fallback to ad-hoc mode', () => {
    const { repo } = appRepo();
    chmodForTest(join(repo, 'store'), 0o444);
    expect(() => resolveContext({ package: PKG }, repo)).toThrow(
      /play\.config\.json: cannot read \(EACCES\), looking for play\.config\.json walking up from /,
    );
  });

  it('--dir naming the config folder\'s parent through a symlink is refused', () => {
    const { repo, root } = appRepo();
    symlinkSync(join(repo, 'store'), join(repo, 'storelink'));
    expect(() => resolveContext({ dir: join(repo, 'storelink') }, '/')).toThrow(`is above the metadata dir ${root}:`);
  });

  it('--dir symlinked from outside the repo into the config folder is refused', () => {
    const { root } = appRepo({}, { 'en-US/title.txt': 'T' });
    const link = join(tempDir(), 'x');
    symlinkSync(join(root, 'en-US'), link);
    const realRoot = realpathSync.native(root);
    expect(() => resolveContext({ dir: link }, '/')).toThrow(`is inside the metadata dir ${realRoot}:`);
    expect(() => resolveContext({ dir: link, package: PKG }, '/')).toThrow(`is inside the metadata dir ${realRoot}:`);
  });

  it('pull --dir symlinked from outside into store/play/en-US writes nothing', async () => {
    const { root } = appRepo({}, { 'en-US/title.txt': 'T' });
    const outside = tempDir();
    symlinkSync(join(root, 'en-US'), join(outside, 'x'));
    const fake = new FakePlay({ listings: [{ language: 'en-US', title: 'T', shortDescription: 'S', fullDescription: 'F' }] });
    const cap = captureIO();
    const code = await main(['pull', '--dir', 'x', '--package', PKG], { io: cap.io, cwd: outside, makeApi: () => fake });
    expect(code).toBe(1);
    expect(cap.err.join('\n')).toContain(`is inside the metadata dir ${realpathSync.native(root)}:`);
    expect(fake.calls).toEqual([]);
    expect(readdirSync(join(root, 'en-US'))).toEqual(['title.txt']);
  });

  it('--dir symlinked from outside to the repo root or store/play keeps the link\'s own paths', () => {
    const { repo } = appRepo();
    const outside = tempDir();
    symlinkSync(repo, join(outside, 'repo'));
    symlinkSync(join(repo, 'store', 'play'), join(outside, 'meta'));
    const viaRepo = resolveContext({ dir: join(outside, 'repo') }, '/');
    expect(viaRepo.metadataDir).toBe(join(outside, 'repo', 'store', 'play'));
    expect(viaRepo.configPath).toBe(join(outside, 'repo', 'store', 'play', 'play.config.json'));
    const viaMeta = resolveContext({ dir: join(outside, 'meta') }, '/');
    expect(viaMeta.metadataDir).toBe(join(outside, 'meta'));
    expect(viaMeta.configPath).toBe(join(outside, 'meta', 'play.config.json'));
  });

  it('--dir symlinked to a folder with no config above it names both paths when nothing is found', () => {
    const target = tempDir();
    const link = join(tempDir(), 'x');
    symlinkSync(target, link);
    expect(() => resolveContext({ dir: link }, '/')).toThrow(
      `no play.config.json found walking up from --dir ${link} or its real path ${realpathSync.native(target)}`,
    );
  });

  it('--dir through a symlink inside a repo to a folder outside it still uses the repo config', () => {
    const { repo, root } = appRepo({ promoteRequiresVersionCode: true, key: 'env:FROM_CONFIG' });
    const outside = tempDir();
    symlinkSync(outside, join(repo, 'extlink'));
    for (const flags of [{}, { package: PKG }]) {
      const ctx = resolveContext({ dir: join(repo, 'extlink'), ...flags }, '/');
      expect(ctx.configPath).toBe(join(root, 'play.config.json'));
      expect(ctx.metadataDir).toBe(join(repo, 'extlink'));
      expect(ctx.config.key).toBe('env:FROM_CONFIG');
    }
  });

  it('--dir symlinked into another repo\'s config folder is refused even when a config above the link is fine', () => {
    const { root } = appRepo({}, { 'en-US/title.txt': 'T' });
    const { repo: other } = appRepo();
    const scratch = join(other, 'scratch');
    mkdirSync(scratch);
    symlinkSync(join(root, 'en-US'), join(scratch, 'x'));
    expect(() => resolveContext({ dir: join(scratch, 'x') }, '/')).toThrow(
      `is inside the metadata dir ${realpathSync.native(root)}:`,
    );
  });

  it('a nesting refusal under a symlinked parent names the paths as given', () => {
    const { repo } = appRepo();
    const link = join(tempDir(), 'link');
    symlinkSync(repo, link);
    expect(() => resolveContext({ dir: join(link, 'store') }, '/')).toThrow(
      `is above the metadata dir ${join(link, 'store', 'play')}:`,
    );
  });

  it('--dir symlinked from another app repo uses the real path\'s config when --package sets the other aside', async () => {
    const { repo: mine, root } = appRepo({ promoteRequiresVersionCode: true, key: 'env:MINE' });
    const scratch = join(mine, 'scratch');
    mkdirSync(scratch);
    const { repo: other } = appRepo({ packageName: 'com.other' });
    const link = join(other, 'link');
    symlinkSync(scratch, link);
    const ctx = resolveContext({ dir: link, package: PKG }, '/');
    expect(ctx.configPath).toBe(realpathSync.native(join(root, 'play.config.json')));
    expect(ctx.metadataDir).toBe(link);
    expect(ctx.config.key).toBe('env:MINE');
    expect(ctx.config.promoteRequiresVersionCode).toBe(true);
    expect(ctx.ignoredConfig).toBeUndefined();
    const cap = captureIO();
    const code = await main(['--dir', link, '--package', PKG, 'status'], { io: cap.io, cwd: '/', makeApi: () => new FakePlay() });
    expect(code).toBe(0);
    expect(cap.err.join('\n')).not.toContain('not used');
  });

  it('--dir symlinked from another app repo falls to ad-hoc mode when the real path\'s config is for another package too', async () => {
    const { repo: mine } = appRepo();
    const scratch = join(mine, 'scratch');
    mkdirSync(scratch);
    const { repo: other, root: otherRoot } = appRepo({ packageName: 'com.other' });
    const link = join(other, 'link');
    symlinkSync(scratch, link);
    const ctx = resolveContext({ dir: link, package: 'com.third' }, '/');
    expect(ctx.configPath).toBeUndefined();
    expect(ctx.metadataDir).toBe(link);
    expect(ctx.config.packageName).toBe('com.third');
    expect(ctx.config.promoteRequiresVersionCode).toBe(true);
    expect(ctx.ignoredConfig).toBe(join(otherRoot, 'play.config.json'));
    const cap = captureIO();
    const code = await main(['--dir', link, '--package', 'com.third', '--key', 'env:K', 'status'], {
      io: cap.io,
      cwd: '/',
      makeApi: () => new FakePlay(),
    });
    expect(code).toBe(0);
    expect(cap.err.join('\n')).toContain(`note: ${join(otherRoot, 'play.config.json')} is for another package; not used`);
  });

  it('--dir symlinked from another app repo to a folder with no config above it falls to ad-hoc mode', () => {
    const { repo: other, root: otherRoot } = appRepo({ packageName: 'com.other' });
    const link = join(other, 'link');
    symlinkSync(tempDir(), link);
    const ctx = resolveContext({ dir: link, package: PKG }, '/');
    expect(ctx.configPath).toBeUndefined();
    expect(ctx.metadataDir).toBe(link);
    expect(ctx.config.packageName).toBe(PKG);
    expect(ctx.ignoredConfig).toBe(join(otherRoot, 'play.config.json'));
  });

  it('--dir symlinked from another app repo to a real path with an unreadable config is an error, not ad-hoc mode', () => {
    const { repo: mine, root } = appRepo();
    writeFiles(root, { 'play.config.json': '{' });
    const scratch = join(mine, 'scratch');
    mkdirSync(scratch);
    const { repo: other } = appRepo({ packageName: 'com.other' });
    const link = join(other, 'link');
    symlinkSync(scratch, link);
    expect(() => resolveContext({ dir: link, package: PKG }, '/')).toThrow(
      `${realpathSync.native(join(root, 'play.config.json'))}: invalid JSON`,
    );
  });

  it('a nesting refusal with --package and an unreadable config still refuses, with the general hint', () => {
    const { root } = appRepo({}, { 'en-US/title.txt': 'T' });
    writeFiles(root, { 'play.config.json': '{' });
    expect(() => resolveContext({ dir: join(root, 'en-US'), package: 'com.other' }, '/')).toThrow(
      `is inside the metadata dir ${root}: pass that dir or the app repo root`,
    );
  });

  it('--dir inside the config folder with --package of another app does not suggest passing that dir', () => {
    const { root } = appRepo({}, { 'en-US/title.txt': 'T' });
    let message = '';
    try {
      resolveContext({ dir: join(root, 'en-US'), package: 'com.other' }, '/');
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain(`is inside the metadata dir ${root}, which is for ${PKG}: pass a separate folder for com.other`);
    expect(message).not.toContain('pass that dir');
  });

  it('--dir inside the config folder with the config\'s own --package keeps the "pass that dir" hint', () => {
    const { root } = appRepo({}, { 'en-US/title.txt': 'T' });
    expect(() => resolveContext({ dir: join(root, 'en-US'), package: PKG }, '/')).toThrow(
      `is inside the metadata dir ${root}: pass that dir or the app repo root`,
    );
  });

  it('--dir above the config folder is refused even when --package sets that config aside', () => {
    const { repo, root } = appRepo();
    expect(() => resolveContext({ dir: join(repo, 'store'), package: 'com.other' }, '/')).toThrow(
      `is above the metadata dir ${root},`,
    );
  });

  it('--key overrides the config key', () => {
    const { repo } = appRepo({ key: 'env:FROM_CONFIG' });
    expect(resolveContext({ key: 'env:FROM_FLAG' }, repo).config.key).toBe('env:FROM_FLAG');
  });
});

describe('parseConfig', () => {
  it('accepts a complete config', () => {
    expect(parseConfig(raw({ ...defaultConfig }), 'p')).toEqual(defaultConfig);
  });

  it('rejects an unknown field', () => {
    expect(() => parseConfig(raw({ ...defaultConfig, packagename: 'x' }), 'p')).toThrow('p: unknown field "packagename"');
  });

  it('rejects a field of the wrong type', () => {
    expect(() => parseConfig(raw({ ...defaultConfig, changesNotSentForReview: 'true' }), 'p')).toThrow(
      'p: "changesNotSentForReview" must be a boolean',
    );
  });

  it('rejects a missing required field', () => {
    const { defaultLocale: _omit, ...rest } = defaultConfig;
    expect(() => parseConfig(raw(rest), 'p')).toThrow('p: missing required field "defaultLocale"');
  });

  it('rejects invalid JSON', () => {
    expect(() => parseConfig('{', 'p')).toThrow('p: invalid JSON');
  });
});

describe('--package', () => {
  it('a --package that differs from the config is rejected', () => {
    const { repo } = appRepo();
    expect(() => resolveContext({ dir: repo, package: 'com.other' }, '/')).toThrow(
      `--package com.other does not match`,
    );
  });

  it('--package matching the config found walking up uses that config', () => {
    const { repo, root } = appRepo({ promoteRequiresVersionCode: true });
    const ctx = resolveContext({ package: PKG, key: 'env:K' }, repo);
    expect(ctx.configPath).toBe(join(root, 'play.config.json'));
    expect(ctx.config.promoteRequiresVersionCode).toBe(true);
    expect(ctx.config.key).toBe('env:K');
  });

  it('--package for another app ignores the config found walking up and says so', async () => {
    const { repo, root } = appRepo({ promoteRequiresVersionCode: true });
    const ctx = resolveContext({ package: 'com.other' }, repo);
    expect(ctx.configPath).toBeUndefined();
    expect(ctx.metadataDir).toBeUndefined();
    expect(ctx.ignoredConfig).toBe(join(root, 'play.config.json'));
    expect(ctx.config.packageName).toBe('com.other');
    const cap = captureIO();
    const code = await main(['--package', 'com.other', '--key', 'env:K', 'status'], {
      io: cap.io,
      cwd: repo,
      makeApi: () => new FakePlay(),
    });
    expect(code).toBe(0);
    expect(cap.err.join('\n')).toContain('is for another package; not used');
  });

  it('ad-hoc --package without a config uses defaults', () => {
    const ctx = resolveContext({ package: 'com.adhoc', key: 'env:K' }, tempDir());
    expect(ctx).toEqual({
      config: {
        packageName: 'com.adhoc',
        key: 'env:K',
        changesNotSentForReview: false,
        promoteRequiresVersionCode: true,
        defaultLocale: 'en-US',
      },
      metadataDir: undefined,
      ignoredConfig: undefined,
    });
  });

  it('empty --key, --package or --dir is an error, not "not given"', () => {
    const { repo } = appRepo({ key: 'env:FROM_CONFIG' });
    expect(() => resolveContext({ key: '' }, repo)).toThrow('--key is empty');
    expect(() => resolveContext({ package: '' }, repo)).toThrow('--package is empty');
    expect(() => resolveContext({ dir: '' }, repo)).toThrow('--dir is empty');
  });

  it('--dir naming a separate metadata dir inside an app repo takes settings from the repo config', () => {
    const { repo } = appRepo({ promoteRequiresVersionCode: true });
    const meta = join(repo, 'tmp-meta');
    mkdirSync(meta);
    const ctx = resolveContext({ dir: meta, package: PKG }, '/');
    expect(ctx.metadataDir).toBe(meta);
    expect(ctx.config.promoteRequiresVersionCode).toBe(true);
  });

  it('--dir with --package of a different app than the config in that dir is rejected', () => {
    const { repo } = appRepo();
    expect(() => resolveContext({ dir: repo, package: 'com.other' }, '/')).toThrow('does not match');
  });

  it('ad-hoc mode has no metadata dir for commands that need one', () => {
    expect(() => requireMetadataDir(resolveContext({ package: 'com.adhoc' }, tempDir()))).toThrow(
      'this command needs a metadata directory',
    );
  });

  it('ad-hoc status through the CLI builds the API for that package and key', async () => {
    const cap = captureIO();
    const made: [string, string | undefined][] = [];
    const fake = new FakePlay({ tracks: [{ track: 'production', releases: [] }] });
    const code = await main(['--package', 'com.adhoc', '--key', 'env:K', 'status'], {
      io: cap.io,
      cwd: tempDir(),
      makeApi: (pkg, key) => {
        made.push([pkg, key]);
        return fake;
      },
    });
    expect(code).toBe(0);
    expect(made).toEqual([['com.adhoc', 'env:K']]);
    expect(cap.out).toContain('track production: no releases');
  });

  it('a bad config field through the CLI exits 1 before building the API', async () => {
    const repo = tempDir();
    writeFiles(repo, { 'play.config.json': raw({ ...defaultConfig, extra: 1 }) });
    const cap = captureIO();
    let made = false;
    const code = await main(['status'], {
      io: cap.io,
      cwd: repo,
      makeApi: () => {
        made = true;
        return new FakePlay();
      },
    });
    expect(code).toBe(1);
    expect(made).toBe(false);
    expect(cap.err.join('\n')).toContain('unknown field "extra"');
  });
});
