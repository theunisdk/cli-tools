import { Command, CommanderError, Option } from 'commander';
import { type AscApi, createAscApi, type ReleaseType } from './api';
import { notes } from './commands/notes';
import { pull } from './commands/pull';
import { pushListing } from './commands/pushListing';
import { pushScreenshots } from './commands/pushScreenshots';
import { release, RELEASE_ACTIONS, type ReleaseAction } from './commands/release';
import { status } from './commands/status';
import { RELEASE_TYPES, submit } from './commands/submit';
import { version } from './commands/version';
import { type ContextFlags, requireMetadataDir, resolveContext, type ResolvedContext } from './config';
import { AscApiError, AscCliError, describeError } from './errors';
import { AscHttp } from './http';
import { consoleIO, type IO } from './io';
import { loadApiKey } from './key';
import type { MutationOptions } from './plan';
import type { Session } from './session';

export interface ApiRequest {
  appId: string;
  keySource: string | undefined;
  /** False only for a command run with --commit. */
  readOnly: boolean;
}

export interface Deps {
  io: IO;
  cwd: string;
  makeApi: (req: ApiRequest) => AscApi;
}

const defaultDeps: Deps = {
  io: consoleIO,
  cwd: process.cwd(),
  makeApi: ({ appId, keySource, readOnly }) => createAscApi(new AscHttp(loadApiKey(keySource), { readOnly }), appId),
};

interface GlobalOpts extends ContextFlags {
  commit?: boolean;
  version?: string;
}

export function buildProgram(deps: Deps): Command {
  const program = new Command();
  program
    .name('appstore')
    .description(
      'App Store Connect API for Expo/EAS apps: listing, release notes, screenshots, versions, review submission, release.\n' +
        'Mutating commands are validate-only unless --commit is given.',
    )
    .option('--dir <path>', 'metadata dir (store/appstore) or the app repo root; default: walk up from cwd for appstore.config.json')
    .option('--app <ascAppId>', 'numeric Apple ID of the app (ad-hoc mode, no appstore.config.json needed)')
    .option('--key <source>', 'API key: doppler:<project>/<config>/<SECRET> or env:<VAR>')
    .showHelpAfterError()
    .exitOverride()
    .configureOutput({
      writeOut: (str) => deps.io.out(str.trimEnd()),
      writeErr: (str) => deps.io.err(str.trimEnd()),
    });

  const ctxOf = (cmd: Command): ResolvedContext => {
    const ctx = resolveContext(cmd.optsWithGlobals<GlobalOpts>(), deps.cwd);
    if (ctx.ignoredConfig) deps.io.err(`note: ${ctx.ignoredConfig} is for another app; not used (ad-hoc mode)`);
    return ctx;
  };
  const sessionOf = (ctx: ResolvedContext, commit: boolean): Session => ({
    api: deps.makeApi({ appId: ctx.config.ascAppId, keySource: ctx.config.key, readOnly: !commit }),
    io: deps.io,
    config: ctx.config,
  });
  const mutationOpts = (cmd: Command, ctx: ResolvedContext): MutationOptions => {
    const commit = Boolean(cmd.optsWithGlobals<GlobalOpts>().commit);
    deps.io.err(
      `MODE: ${commit ? `--commit (changes will be written to App Store Connect for app ${ctx.config.ascAppId})` : 'validate-only (no --commit)'}`,
    );
    return { commit };
  };
  const commitOption = () => new Option('--commit', 'write the changes to App Store Connect (default: validate and diff only)');
  const versionOption = () => new Option('--version <versionString>', 'App Store version to use (default: the editable one)');

  /** A mutating command: resolve, announce the mode, then build a session that may write only with --commit. */
  const mutating = (cmd: Command) => {
    const ctx = ctxOf(cmd);
    const opts = mutationOpts(cmd, ctx);
    return { ctx, opts, s: sessionOf(ctx, opts.commit) };
  };

  program
    .command('status')
    .description('versions and their states, attached build, phased release, review submissions')
    .option('--limit <n>', 'how many of the newest versions to show', '5')
    .action(async (opts: { limit: string }, cmd: Command) => {
      const limit = Number(opts.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new AscCliError(`--limit ${opts.limit}: expected 1-200`);
      await status(sessionOf(ctxOf(cmd), false), { limit });
    });

  program
    .command('pull')
    .description('write the live listing (editable version, else live) into the metadata dir')
    .addOption(versionOption())
    .option('--screenshots', 'also download screenshot renditions (re-encoded, not the uploaded files)')
    .action(async (opts: { version?: string; screenshots?: boolean }, cmd: Command) => {
      const ctx = ctxOf(cmd);
      await pull(sessionOf(ctx, false), requireMetadataDir(ctx), opts);
    });

  program
    .command('push-listing')
    .description('name, subtitle, privacy URL, description, keywords, promotional text, URLs, copyright, categories, review info')
    .addOption(versionOption())
    .addOption(commitOption())
    .action(async (o: { version?: string }, cmd: Command) => {
      const { ctx, opts, s } = mutating(cmd);
      await pushListing(s, requireMetadataDir(ctx), { ...opts, version: o.version });
    });

  program
    .command('notes')
    .description("set What's New on the editable version from <locale>/release_notes.txt")
    .addOption(versionOption())
    .addOption(commitOption())
    .action(async (o: { version?: string }, cmd: Command) => {
      const { ctx, opts, s } = mutating(cmd);
      await notes(s, requireMetadataDir(ctx), { ...opts, version: o.version });
    });

  program
    .command('push-screenshots')
    .description('screenshots/<locale>/<PLACEMENT_GROUP>/ to the editable version via the App Asset Library')
    .addOption(versionOption())
    .addOption(commitOption())
    .action(async (o: { version?: string }, cmd: Command) => {
      const { ctx, opts, s } = mutating(cmd);
      await pushScreenshots(s, requireMetadataDir(ctx), { ...opts, version: o.version });
    });

  program
    .command('version <versionString>')
    .description('create the App Store version if missing, and attach a build')
    .option('--build <number>', 'build number (CFBundleVersion) to attach')
    .addOption(commitOption())
    .action(async (versionString: string, o: { build?: string }, cmd: Command) => {
      const { opts, s } = mutating(cmd);
      await version(s, versionString, { ...opts, build: o.build });
    });

  program
    .command('submit')
    .description('submit the editable version for App Review')
    .addOption(versionOption())
    .addOption(new Option('--release-type <type>', 'how to release once approved').choices(RELEASE_TYPES))
    .option('--release-date <iso>', 'earliest release date for SCHEDULED, ISO 8601')
    .option('--phased', 'release over 7 days (phased release)')
    .option('--no-phased', 'release to everyone at once')
    .addOption(commitOption())
    .action(async (o: { version?: string; releaseType?: ReleaseType; releaseDate?: string; phased?: boolean }, cmd: Command) => {
      const { opts, s } = mutating(cmd);
      const raw = cmd.getOptionValueSource('phased');
      await submit(s, { ...opts, version: o.version, releaseType: o.releaseType, releaseDate: o.releaseDate, phased: raw === 'cli' ? o.phased : undefined });
    });

  program
    .command('release [action]')
    .description('release a PENDING_DEVELOPER_RELEASE version; or pause|resume|complete its phased release')
    .addOption(versionOption())
    .addOption(commitOption())
    .action(async (action: string | undefined, o: { version?: string }, cmd: Command) => {
      const a = (action ?? 'release') as ReleaseAction;
      if (!RELEASE_ACTIONS.includes(a)) throw new AscCliError(`release ${action}: expected one of ${RELEASE_ACTIONS.join(', ')}`);
      const { opts, s } = mutating(cmd);
      await release(s, a, { ...opts, version: o.version });
    });

  return program;
}

/** Runs the CLI; resolves to the process exit code. */
export async function main(argv: string[], deps: Deps = defaultDeps): Promise<number> {
  const program = buildProgram(deps);
  try {
    await program.parseAsync(argv, { from: 'user' });
    return 0;
  } catch (err) {
    if (err instanceof CommanderError) return err.exitCode;
    const prefix = err instanceof AscApiError ? 'appstore: App Store Connect API error:' : 'appstore: error:';
    deps.io.err(`${prefix} ${describeError(err)}`);
    return 1;
  }
}
