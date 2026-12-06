import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONFIG_FILE, findConfig, parseConfig, requireMetadataDir, resolveContext } from '../src/config';
import { AscCliError } from '../src/errors';
import { appRepo, defaultConfig, tempDir, writeFiles } from './helpers/fixtures';

const valid = { ascAppId: '1234567890', bundleId: 'com.example.app', defaultLocale: 'en-US' };
const parse = (obj: unknown) => parseConfig(JSON.stringify(obj), 'cfg.json');

describe('parseConfig', () => {
  it('accepts the required fields plus key and demoPasswordKey', () => {
    const full = { ...valid, key: 'doppler:p/c/K', demoPasswordKey: 'env:DEMO_PW' };
    expect(parse(full)).toEqual(full);
  });

  it('rejects invalid JSON', () => {
    expect(() => parseConfig('{', 'cfg.json')).toThrow(/^cfg\.json: invalid JSON/);
  });

  it.each([[[]], [null], ['x'], [1]])('rejects a non-object %j', (v) => {
    expect(() => parse(v)).toThrow('cfg.json: expected a JSON object');
  });

  it('rejects an unknown field, listing the allowed ones', () => {
    expect(() => parse({ ...valid, appId: '1' })).toThrow('cfg.json: unknown field "appId" (allowed: ascAppId, bundleId, defaultLocale, key, demoPasswordKey)');
  });

  it.each([
    ['ascAppId', 1234567890],
    ['bundleId', null],
    ['defaultLocale', ['en-US']],
    ['key', true],
  ])('rejects %s of the wrong type', (k, v) => {
    expect(() => parse({ ...valid, [k]: v })).toThrow(`cfg.json: "${k}" must be a non-empty string`);
  });

  it.each(['ascAppId', 'bundleId', 'defaultLocale', 'key', 'demoPasswordKey'])('rejects an empty or blank %s', (k) => {
    expect(() => parse({ ...valid, [k]: '' })).toThrow(`"${k}" must be a non-empty string`);
    expect(() => parse({ ...valid, [k]: '  ' })).toThrow(`"${k}" must be a non-empty string`);
  });

  it.each(['ascAppId', 'bundleId', 'defaultLocale'])('rejects a config missing %s', (k) => {
    const obj: Record<string, string> = { ...valid };
    delete obj[k];
    expect(() => parse(obj)).toThrow(`cfg.json: missing required field "${k}"`);
  });

  it.each(['com.example.app', '12a', '-1', '1 2'])('rejects a non-numeric ascAppId %s', (id) => {
    expect(() => parse({ ...valid, ascAppId: id })).toThrow('"ascAppId" must be the numeric Apple ID of the app');
  });
});

describe('findConfig', () => {
  it('finds appstore.config.json in the start dir', () => {
    const dir = tempDir();
    writeFiles(dir, { [CONFIG_FILE]: '{}' });
    expect(findConfig(dir)).toBe(join(dir, CONFIG_FILE));
  });

  it('walks up and finds store/appstore/appstore.config.json', () => {
    const { repo, root } = appRepo();
    const deep = join(repo, 'src', 'a', 'b');
    mkdirSync(deep, { recursive: true });
    expect(findConfig(deep)).toBe(join(root, CONFIG_FILE));
  });

  it('prefers the nearest config', () => {
    const { repo } = appRepo();
    const inner = join(repo, 'pkg');
    writeFiles(inner, { [CONFIG_FILE]: '{}' });
    expect(findConfig(join(inner))).toBe(join(inner, CONFIG_FILE));
  });

  it('returns undefined when there is none up to the filesystem root', () => {
    expect(findConfig(tempDir())).toBeUndefined();
  });
});

describe('resolveContext', () => {
  it('from inside a repo uses its store/appstore config and folder', () => {
    const { repo, root } = appRepo({ key: 'env:K' });
    const ctx = resolveContext({}, join(repo));
    expect(ctx).toEqual({ config: { ...defaultConfig, key: 'env:K' }, configPath: join(root, CONFIG_FILE), metadataDir: root, ignoredConfig: undefined });
  });

  it('--key overrides the config key', () => {
    const { repo } = appRepo({ key: 'env:K' });
    expect(resolveContext({ key: 'doppler:p/c/S' }, repo).config.key).toBe('doppler:p/c/S');
  });

  it('--dir at the repo root owns its store/appstore config', () => {
    const { repo, root } = appRepo();
    const ctx = resolveContext({ dir: repo }, tempDir());
    expect(ctx.configPath).toBe(join(root, CONFIG_FILE));
    expect(ctx.metadataDir).toBe(root);
  });

  it('--dir below a config keeps the config but uses --dir as the metadata dir', () => {
    const { repo, root } = appRepo();
    const other = join(repo, 'alt-metadata');
    mkdirSync(other);
    const ctx = resolveContext({ dir: 'alt-metadata' }, repo);
    expect(ctx.configPath).toBe(join(root, CONFIG_FILE));
    expect(ctx.metadataDir).toBe(other);
  });

  it('--dir that does not exist or is a file is an error', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'file'), '');
    expect(() => resolveContext({ dir: 'missing' }, dir)).toThrow('--dir missing: not a directory');
    expect(() => resolveContext({ dir: 'file' }, dir)).toThrow('--dir file: not a directory');
  });

  it('--app matching the config uses the config', () => {
    const { repo, root } = appRepo();
    const ctx = resolveContext({ app: defaultConfig.ascAppId }, repo);
    expect(ctx.configPath).toBe(join(root, CONFIG_FILE));
    expect(ctx.ignoredConfig).toBeUndefined();
  });

  it('--app that disagrees with the config in --dir is an error', () => {
    const { repo, root } = appRepo();
    expect(() => resolveContext({ dir: repo, app: '999' }, tempDir())).toThrow(
      `--app 999 does not match ${join(root, CONFIG_FILE)} (ascAppId ${defaultConfig.ascAppId})`,
    );
    expect(() => resolveContext({ dir: root, app: '999' }, tempDir())).toThrow('--app 999 does not match');
  });

  it('--app that disagrees with a config found walking up from the cwd sets it aside (ad-hoc)', () => {
    const { repo, root } = appRepo({ key: 'env:REPO_KEY' });
    const ctx = resolveContext({ app: '999', key: 'env:K' }, repo);
    expect(ctx).toEqual({ config: { ascAppId: '999', key: 'env:K', defaultLocale: '' }, metadataDir: undefined, ignoredConfig: join(root, CONFIG_FILE) });
  });

  it('--app that disagrees with a config above --dir sets it aside and keeps --dir', () => {
    const { repo, root } = appRepo();
    const other = join(repo, 'other-app');
    mkdirSync(other);
    const ctx = resolveContext({ app: '999', dir: other }, tempDir());
    expect(ctx.configPath).toBeUndefined();
    expect(ctx.metadataDir).toBe(other);
    expect(ctx.ignoredConfig).toBe(join(root, CONFIG_FILE));
  });

  it('ad-hoc mode with no config anywhere', () => {
    const ctx = resolveContext({ app: '42', key: 'env:K' }, tempDir());
    expect(ctx).toEqual({ config: { ascAppId: '42', key: 'env:K', defaultLocale: '' }, metadataDir: undefined, ignoredConfig: undefined });
    expect(ctx.configPath).toBeUndefined();
  });

  it('no config and no --app is an error naming where it looked', () => {
    const cwd = tempDir();
    expect(() => resolveContext({}, cwd)).toThrow(`no ${CONFIG_FILE} found walking up from ${cwd}`);
    expect(() => resolveContext({ dir: '.' }, cwd)).toThrow(`walking up from --dir ${cwd}`);
  });

  it.each([
    ['--dir', { dir: '' }],
    ['--app', { app: ' ' }],
    ['--key', { key: '' }],
  ])('rejects an empty %s', (name, flags) => {
    expect(() => resolveContext(flags, tempDir())).toThrow(`${name} is empty`);
  });

  it('rejects a non-numeric --app', () => {
    expect(() => resolveContext({ app: 'com.example.app' }, tempDir())).toThrow('--app com.example.app: expected the numeric Apple ID of the app');
  });

  it('a broken config found walking up is an error even with --app, not a silent ad-hoc', () => {
    const dir = tempDir();
    writeFiles(dir, { [CONFIG_FILE]: '{"ascAppId":' });
    expect(() => resolveContext({ app: '42' }, dir)).toThrow(AscCliError);
  });
});

describe('requireMetadataDir', () => {
  it('returns the dir or explains how to give one', () => {
    expect(requireMetadataDir({ config: defaultConfig, metadataDir: '/x' })).toBe('/x');
    expect(() => requireMetadataDir({ config: defaultConfig })).toThrow('this command needs a metadata directory');
  });
});
