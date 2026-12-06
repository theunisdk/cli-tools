import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { AscCliError } from './errors';

export const CONFIG_FILE = 'appstore.config.json';
const STORE_DIR = join('store', 'appstore');

export interface AppConfig {
  ascAppId: string;
  /** The app's bundle id; every command checks App Store Connect agrees. Undefined in ad-hoc mode. */
  bundleId?: string;
  defaultLocale: string;
  key?: string;
  /** Key source (doppler:/env:) of the App Review demo account password. */
  demoPasswordKey?: string;
}

export interface ResolvedContext {
  config: AppConfig;
  /** Path of appstore.config.json, or undefined in ad-hoc (--app) mode. */
  configPath?: string;
  /** The metadata root (store/appstore/), or undefined when none is known. */
  metadataDir?: string;
  /** A config found walking up that belongs to a different app than --app, and was not used. */
  ignoredConfig?: string;
}

export interface ContextFlags {
  dir?: string;
  app?: string;
  key?: string;
}

const FIELDS: Record<string, 'string'> = {
  ascAppId: 'string',
  bundleId: 'string',
  defaultLocale: 'string',
  key: 'string',
  demoPasswordKey: 'string',
};
const REQUIRED = ['ascAppId', 'bundleId', 'defaultLocale'];

export const APP_ID_RE = /^\d+$/;

export function parseConfig(raw: string, path: string): AppConfig {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    throw new AscCliError(`${path}: invalid JSON (${(err as Error).message})`);
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new AscCliError(`${path}: expected a JSON object`);
  }
  const obj = data as Record<string, unknown>;
  for (const [k, v] of Object.entries(obj)) {
    const type = FIELDS[k];
    if (!type) {
      throw new AscCliError(`${path}: unknown field "${k}" (allowed: ${Object.keys(FIELDS).join(', ')})`);
    }
    if (typeof v !== type || (v as string).trim() === '') {
      throw new AscCliError(`${path}: "${k}" must be a non-empty ${type}`);
    }
  }
  for (const k of REQUIRED) {
    if (!(k in obj)) throw new AscCliError(`${path}: missing required field "${k}"`);
  }
  if (!APP_ID_RE.test(obj.ascAppId as string)) {
    throw new AscCliError(`${path}: "ascAppId" must be the numeric Apple ID of the app (App Information > Apple ID)`);
  }
  return obj as unknown as AppConfig;
}

/** Walks up from `start` looking for appstore.config.json or store/appstore/appstore.config.json. */
export function findConfig(start: string): string | undefined {
  let dir = resolve(start);
  for (;;) {
    for (const candidate of [join(dir, CONFIG_FILE), join(dir, STORE_DIR, CONFIG_FILE)]) {
      if (existsSync(candidate)) return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * Settings come from the nearest appstore.config.json walking up from --dir (else the cwd). The
 * metadata dir is the config's own folder, unless --dir names a different one. A config for another
 * app than --app is set aside (ad-hoc mode).
 */
export function resolveContext(flags: ContextFlags, cwd: string = process.cwd()): ResolvedContext {
  for (const [name, value] of [
    ['--dir', flags.dir],
    ['--app', flags.app],
    ['--key', flags.key],
  ] as const) {
    if (value !== undefined && value.trim() === '') throw new AscCliError(`${name} is empty`);
  }
  if (flags.app !== undefined && !APP_ID_RE.test(flags.app)) {
    throw new AscCliError(`--app ${flags.app}: expected the numeric Apple ID of the app`);
  }

  let dir: string | undefined;
  if (flags.dir !== undefined) {
    dir = resolve(cwd, flags.dir);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) {
      throw new AscCliError(`--dir ${flags.dir}: not a directory`);
    }
  }

  let configPath = findConfig(dir ?? cwd);
  const ownsDir = (path: string) =>
    dir === undefined || path === join(dir, CONFIG_FILE) || path === join(dir, STORE_DIR, CONFIG_FILE);

  let ignoredConfig: string | undefined;
  if (configPath && flags.app !== undefined) {
    const found = parseConfig(readFileSync(configPath, 'utf8'), configPath);
    if (found.ascAppId !== flags.app) {
      if (dir !== undefined && ownsDir(configPath)) {
        throw new AscCliError(`--app ${flags.app} does not match ${configPath} (ascAppId ${found.ascAppId})`);
      }
      ignoredConfig = configPath;
      configPath = undefined;
    }
  }

  if (configPath) {
    const config = parseConfig(readFileSync(configPath, 'utf8'), configPath);
    if (flags.key !== undefined) config.key = flags.key;
    return { config, configPath, metadataDir: ownsDir(configPath) ? dirname(configPath) : dir, ignoredConfig };
  }

  if (flags.app === undefined) {
    const where = dir !== undefined ? `walking up from --dir ${dir}` : `walking up from ${cwd}`;
    throw new AscCliError(
      `no ${CONFIG_FILE} found ${where} (looked for ${CONFIG_FILE} and store/appstore/${CONFIG_FILE}); ` +
        'pass --app <ascAppId> --key <source> for ad-hoc mode',
    );
  }
  return {
    // Ad-hoc: defaultLocale is filled in from the app's primary locale once the app is read.
    config: { ascAppId: flags.app, key: flags.key, defaultLocale: '' },
    metadataDir: dir,
    ignoredConfig,
  };
}

export function requireMetadataDir(ctx: ResolvedContext): string {
  if (!ctx.metadataDir) {
    throw new AscCliError('this command needs a metadata directory: pass --dir <path> or run inside an app repo');
  }
  return ctx.metadataDir;
}
