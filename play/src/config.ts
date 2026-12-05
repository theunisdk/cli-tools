import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { PlayCliError } from './errors';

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

/** Walks up from `start` looking for play.config.json or store/play/play.config.json. */
export function findConfig(start: string): string | undefined {
  let dir = resolve(start);
  for (;;) {
    for (const candidate of [join(dir, CONFIG_FILE), join(dir, 'store', 'play', CONFIG_FILE)]) {
      if (existsSync(candidate)) return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export function resolveContext(flags: ContextFlags, cwd: string = process.cwd()): ResolvedContext {
  let configPath: string | undefined;
  let metadataDir: string | undefined;

  if (flags.dir) {
    const dir = resolve(cwd, flags.dir);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) {
      throw new PlayCliError(`--dir ${flags.dir}: not a directory`);
    }
    metadataDir = dir;
    for (const candidate of [join(dir, CONFIG_FILE), join(dir, 'store', 'play', CONFIG_FILE)]) {
      if (existsSync(candidate)) {
        configPath = candidate;
        metadataDir = dirname(candidate);
        break;
      }
    }
  } else {
    configPath = findConfig(cwd);
    if (configPath) metadataDir = dirname(configPath);
  }

  let ignoredConfig: string | undefined;
  if (configPath && !flags.dir && flags.package) {
    // --package inside an app repo still honours that repo's config (e.g. promoteRequiresVersionCode);
    // a config for another app is set aside rather than applied to this one.
    const found = parseConfig(readFileSync(configPath, 'utf8'), configPath);
    if (found.packageName !== flags.package) {
      ignoredConfig = configPath;
      configPath = undefined;
      metadataDir = undefined;
    }
  }

  if (configPath) {
    const config = parseConfig(readFileSync(configPath, 'utf8'), configPath);
    if (flags.package && flags.package !== config.packageName) {
      throw new PlayCliError(
        `--package ${flags.package} does not match ${configPath} (packageName ${config.packageName})`,
      );
    }
    if (flags.key) config.key = flags.key;
    return { config, configPath, metadataDir };
  }

  if (!flags.package) {
    const where = flags.dir
      ? `in --dir ${metadataDir} (looked for ${CONFIG_FILE} and store/play/${CONFIG_FILE})`
      : `walking up from ${cwd} (looked for ${CONFIG_FILE} and store/play/${CONFIG_FILE})`;
    throw new PlayCliError(`no ${CONFIG_FILE} found ${where}; pass --package <id> --key <source> for ad-hoc mode`);
  }
  return {
    config: {
      packageName: flags.package,
      key: flags.key,
      changesNotSentForReview: false,
      promoteRequiresVersionCode: false,
      defaultLocale: 'en-US',
    },
    metadataDir,
    ignoredConfig,
  };
}

export function requireMetadataDir(ctx: ResolvedContext): string {
  if (!ctx.metadataDir) {
    throw new PlayCliError('this command needs a metadata directory: pass --dir <path> or run inside an app repo');
  }
  return ctx.metadataDir;
}
