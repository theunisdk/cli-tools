import { readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { PlayCliError } from './errors';
import { isDir, readFailure, statIfExists } from './fsinfo';

export const CONFIG_FILE = 'play.config.json';

export interface AppConfig {
  packageName: string;
  key?: string;
  changesNotSentForReview: boolean;
  promoteRequiresVersionCode: boolean;
  defaultLocale: string;
}

export interface ResolvedContext {
  config: AppConfig;
  /** Path of play.config.json, or undefined in ad-hoc (--package) mode. */
  configPath?: string;
  /** The fastlane-style metadata root (store/play/), or undefined when none is known. */
  metadataDir?: string;
  /** A config found walking up that belongs to a different package than --package, and was not used. */
  ignoredConfig?: string;
}

export interface ContextFlags {
  dir?: string;
  package?: string;
  key?: string;
}

const FIELDS: Record<string, 'string' | 'boolean'> = {
  packageName: 'string',
  key: 'string',
  changesNotSentForReview: 'boolean',
  promoteRequiresVersionCode: 'boolean',
  defaultLocale: 'string',
};

export function parseConfig(raw: string, path: string): AppConfig {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    throw new PlayCliError(`${path}: invalid JSON (${(err as Error).message})`);
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new PlayCliError(`${path}: expected a JSON object`);
  }
  const obj = data as Record<string, unknown>;
  for (const [k, v] of Object.entries(obj)) {
    const type = FIELDS[k];
    if (!type) {
      throw new PlayCliError(`${path}: unknown field "${k}" (allowed: ${Object.keys(FIELDS).join(', ')})`);
    }
    if (typeof v !== type) {
      throw new PlayCliError(`${path}: "${k}" must be a ${type}`);
    }
  }
  for (const k of ['packageName', 'changesNotSentForReview', 'promoteRequiresVersionCode', 'defaultLocale']) {
    if (!(k in obj)) {
      throw new PlayCliError(`${path}: missing required field "${k}"`);
    }
  }
  return obj as unknown as AppConfig;
}

/**
 * Walks up from `start` looking for play.config.json or store/play/play.config.json. A candidate that
 * cannot be checked stops the walk with an error: a config above it could otherwise be skipped.
 */
export function findConfig(start: string): string | undefined {
  let dir = resolve(start);
  for (;;) {
    for (const candidate of [join(dir, CONFIG_FILE), join(dir, 'store', 'play', CONFIG_FILE)]) {
      let found;
      try {
        found = statIfExists(candidate);
      } catch (err) {
        throw new PlayCliError(`${(err as Error).message}, looking for ${CONFIG_FILE} walking up from ${resolve(start)}`);
      }
      if (found) return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** True when existing folder `inner` is strictly below existing folder `outer`, symlinks resolved. */
function contains(outer: string, inner: string): boolean {
  const rel = relative(realpathSync.native(outer), realpathSync.native(inner));
  return rel !== '' && rel.split(sep)[0] !== '..' && !isAbsolute(rel);
}

/** Throws when existing folder `dir` is above or inside the folder of the config at `configPath`. */
function refuseNesting(flags: ContextFlags, dir: string, configPath: string): void {
  const configDir = dirname(configPath);
  const inside = contains(configDir, dir);
  if (!inside && !contains(dir, configDir)) return;
  const where = `--dir ${flags.dir} is ${inside ? 'inside' : 'above'} the metadata dir ${configDir}`;
  let owner: string | undefined;
  if (flags.package !== undefined) {
    try {
      owner = parseConfig(readFileSync(configPath, 'utf8'), configPath).packageName;
    } catch {}
  }
  throw new PlayCliError(
    owner !== undefined && owner !== flags.package
      ? `${where}, which is for ${owner}: pass a separate folder for ${flags.package}`
      : `${where}: pass that dir or the app repo root, or a separate folder for a scratch copy`,
  );
}

/**
 * Settings come from the nearest play.config.json walking up from --dir (else the cwd), or else from
 * --dir's real path. The metadata dir is the config's own folder, unless --dir names a separate one;
 * a --dir above or inside the folder of a config found on either walk is refused. A config for another
 * package than --package is set aside, and the real-path config is tried next; when neither is used,
 * ad-hoc mode always requires --version-code to promote.
 */
export function resolveContext(flags: ContextFlags, cwd: string = process.cwd()): ResolvedContext {
  for (const [name, value] of [
    ['--dir', flags.dir],
    ['--package', flags.package],
    ['--key', flags.key],
  ] as const) {
    if (value !== undefined && value.trim() === '') throw new PlayCliError(`${name} is empty`);
  }

  let dir: string | undefined;
  if (flags.dir !== undefined) {
    dir = resolve(cwd, flags.dir);
    if (!isDir(dir)) {
      throw new PlayCliError(`--dir ${flags.dir}: not a directory`);
    }
  }

  let realDir: string | undefined;
  if (dir !== undefined) {
    try {
      realDir = realpathSync.native(dir);
    } catch (err) {
      throw readFailure(dir, err);
    }
  }
  const ownSpots = (base: string) => [join(base, CONFIG_FILE), join(base, 'store', 'play', CONFIG_FILE)];
  const ownsDir = (path: string) => dir === undefined || ownSpots(dir).includes(path);
  const lexicalConfigPath = findConfig(dir ?? cwd);
  let realConfigPath: string | undefined;
  if (dir !== undefined && realDir !== undefined) {
    realConfigPath = realDir === dir ? undefined : findConfig(realDir);
    for (const found of [lexicalConfigPath, realConfigPath]) {
      if (found && !ownsDir(found) && !ownSpots(realDir).includes(found)) refuseNesting(flags, dir, found);
    }
  }

  let ignoredConfig: string | undefined;
  for (const configPath of [lexicalConfigPath, realConfigPath]) {
    if (!configPath || configPath === ignoredConfig) continue;
    const config = parseConfig(readFileSync(configPath, 'utf8'), configPath);
    if (flags.package !== undefined && config.packageName !== flags.package) {
      if (dir !== undefined && ownsDir(configPath)) {
        throw new PlayCliError(
          `--package ${flags.package} does not match ${configPath} (packageName ${config.packageName})`,
        );
      }
      ignoredConfig ??= configPath;
      continue;
    }
    if (flags.key !== undefined) config.key = flags.key;
    return { config, configPath, metadataDir: ownsDir(configPath) ? dirname(configPath) : dir };
  }

  if (flags.package === undefined) {
    const where =
      dir === undefined
        ? `walking up from ${cwd}`
        : `walking up from --dir ${dir}${realDir !== dir ? ` or its real path ${realDir}` : ''}`;
    throw new PlayCliError(
      `no ${CONFIG_FILE} found ${where} (looked for ${CONFIG_FILE} and store/play/${CONFIG_FILE}); ` +
        'pass --package <id> --key <source> for ad-hoc mode',
    );
  }
  return {
    config: {
      packageName: flags.package,
      key: flags.key,
      changesNotSentForReview: false,
      promoteRequiresVersionCode: true,
      defaultLocale: 'en-US',
    },
    metadataDir: dir,
    ignoredConfig,
  };
}

export function requireMetadataDir(ctx: ResolvedContext): string {
  if (!ctx.metadataDir) {
    throw new PlayCliError('this command needs a metadata directory: pass --dir <path> or run inside an app repo');
  }
  return ctx.metadataDir;
}
