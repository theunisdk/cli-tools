import type { App, AscApi, Version } from './api';
import type { AppConfig } from './config';
import { AscCliError } from './errors';
import type { IO } from './io';

export interface Session {
  api: AscApi;
  io: IO;
  config: AppConfig;
}

/** Reads the app and checks it is the one the config names. Fills defaultLocale in ad-hoc mode. */
export async function openApp(s: Session): Promise<App> {
  const app = await s.api.getApp();
  if (s.config.bundleId !== undefined && app.bundleId !== s.config.bundleId) {
    throw new AscCliError(
      `ascAppId ${s.config.ascAppId} is ${app.name} (${app.bundleId}), not bundleId ${s.config.bundleId} from the config`,
    );
  }
  if (!s.config.defaultLocale) s.config.defaultLocale = app.primaryLocale;
  s.io.err(`app: ${app.name} (${app.bundleId}, ascAppId ${app.id}, primary locale ${app.primaryLocale})`);
  return app;
}

/** States in which a version's metadata, build and screenshots can still be edited. */
export const EDITABLE_STATES = new Set([
  'PREPARE_FOR_SUBMISSION',
  'READY_FOR_REVIEW',
  'DEVELOPER_REJECTED',
  'REJECTED',
  'METADATA_REJECTED',
  'INVALID_BINARY',
]);
export const LIVE_STATE = 'READY_FOR_DISTRIBUTION';
/** A version in one of these states was released at some point, so later versions need What's New. */
export const RELEASED_STATES = new Set([
  LIVE_STATE,
  'REPLACED_WITH_NEW_VERSION',
  'PROCESSING_FOR_DISTRIBUTION',
  'READY_FOR_SALE',
  'DEVELOPER_REMOVED_FROM_SALE',
  'REMOVED_FROM_SALE',
]);

export interface VersionPick {
  editable?: Version;
  live?: Version;
}

export function pickVersions(versions: Version[]): VersionPick {
  const editable = versions.filter((v) => EDITABLE_STATES.has(v.state));
  if (editable.length > 1) {
    throw new AscCliError(`more than one editable version: ${editable.map((v) => `${v.versionString} [${v.state}]`).join(', ')}`);
  }
  return { editable: editable[0], live: versions.find((v) => v.state === LIVE_STATE) };
}

const NAMED_VERSIONS_SHOWN = 10;

/** The error for a --version that names none of the app's versions; lists the newest few that exist. */
export function noSuchVersion(wanted: string, versions: Version[]): AscCliError {
  if (versions.length === 0) return new AscCliError(`no version ${wanted}: App Store Connect returned no iOS versions`);
  const shown = versions.slice(0, NAMED_VERSIONS_SHOWN).map((v) => v.versionString);
  const more = versions.length - shown.length;
  const list = shown.join(', ') + (more > 0 ? `, and ${more} older` : '');
  return new AscCliError(`no version ${wanted} among the app's ${versions.length} iOS versions (${list})`);
}

/** The version named by --version, else the editable one, else (when allowed) the live one. */
export function targetVersion(versions: Version[], wanted: string | undefined, opts: { allowLive: boolean }): Version {
  if (wanted !== undefined) {
    const v = versions.find((x) => x.versionString === wanted);
    if (!v) throw noSuchVersion(wanted, versions);
    return v;
  }
  const { editable, live } = pickVersions(versions);
  if (editable) return editable;
  if (opts.allowLive && live) return live;
  throw new AscCliError(
    `no editable version (one of ${[...EDITABLE_STATES].join(', ')}); create one with: appstore version <versionString> --commit`,
  );
}

export function requireEditable(v: Version, what: string): void {
  if (!EDITABLE_STATES.has(v.state)) {
    throw new AscCliError(`${what}: version ${v.versionString} is ${v.state}, not editable`);
  }
}
