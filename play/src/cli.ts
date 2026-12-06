import { Command, CommanderError, Option } from 'commander';
import type { PlayApi } from './api';
import { createPlayApi } from './api';
import { notes } from './commands/notes';
import { promote } from './commands/promote';
import { pull } from './commands/pull';
import { pushImages } from './commands/pushImages';
import { pushListing } from './commands/pushListing';
import { rollout } from './commands/rollout';
import { status } from './commands/status';
import { type ContextFlags, requireMetadataDir, resolveContext, type ResolvedContext } from './config';
import type { MutationOptions, Session } from './edit';
import { describeError, PlayCliError } from './errors';
import { consoleIO, type IO } from './io';
import { loadServiceAccount } from './key';
import { parseFraction, parseVersionCode } from './releases';

export interface Deps {
  io: IO;
  cwd: string;
  makeApi: (packageName: string, keySource: string | undefined) => PlayApi;
}

const defaultDeps: Deps = {
  io: consoleIO,
  cwd: process.cwd(),
  makeApi: (packageName, keySource) => createPlayApi(packageName, loadServiceAccount(keySource)),
};

interface GlobalOpts extends ContextFlags {
  commit?: boolean;
  changesNotSentForReview?: boolean;
}

export function buildProgram(deps: Deps): Command {
  const program = new Command();
  program
    .name('play')
    .description(
      'Google Play Developer API for Expo/EAS apps: release notes, promote, staged rollout, store listing, images.\n' +
        'Mutating commands are validate-only unless --commit is given.',
    )
    .option('--dir <path>', 'metadata dir (store/play) or the app repo root; default: walk up from cwd for play.config.json')
    .option('--package <id>', 'package name (ad-hoc mode, no play.config.json needed)')
    .option('--key <source>', 'service-account key: doppler:<project>/<config>/<SECRET> or env:<VAR>')
    .option('--changes-not-sent-for-review', 'commit without sending changes for review (overrides play.config.json to true)')
    .showHelpAfterError()
    .exitOverride()
    .configureOutput({
      writeOut: (str) => deps.io.out(str.trimEnd()),
      writeErr: (str) => deps.io.err(str.trimEnd()),
    });

  const ctxOf = (cmd: Command): ResolvedContext => {
    const ctx = resolveContext(cmd.optsWithGlobals<GlobalOpts>(), deps.cwd);
    if (ctx.ignoredConfig) {
      deps.io.err(`note: ${ctx.ignoredConfig} is for another package; not used (ad-hoc mode)`);
    }
    return ctx;
  };
  /** The API, and so the key (doppler), is created on first use: local checks run without credentials. */
  const sessionOf = (ctx: ResolvedContext): Session => {
    let api: PlayApi | undefined;
    return {
      get api() {
        api ??= deps.makeApi(ctx.config.packageName, ctx.config.key);
        return api;
      },
      io: deps.io,
      packageName: ctx.config.packageName,
    };
  };
  const mutationOpts = (cmd: Command, ctx: ResolvedContext): MutationOptions => {
    const flags = cmd.optsWithGlobals<GlobalOpts>();
    const commit = Boolean(flags.commit);
    const changesNotSentForReview = Boolean(flags.changesNotSentForReview) || ctx.config.changesNotSentForReview;
    deps.io.err(
      `MODE: ${commit ? `--commit (changes will be committed to Play for ${ctx.config.packageName})` : 'validate-only (no --commit)'}, ` +
        `changesNotSentForReview=${changesNotSentForReview}`,
    );
    return { commit, changesNotSentForReview };
  };
  const commitOption = () => new Option('--commit', 'commit the edit to Play (default: validate, then delete the edit)');

  program
    .command('status')
    .description('every track and its releases: versionCodes, status, userFraction, notes per locale')
    .option('--full', 'print release notes in full')
    .action(async (opts: { full?: boolean }, cmd: Command) => {
      const ctx = ctxOf(cmd);
      await status(sessionOf(ctx), opts);
    });

  program
    .command('pull')
    .description('write the live listing (all locales), images and latest production release notes into the metadata dir')
    .action(async (_opts: unknown, cmd: Command) => {
      const ctx = ctxOf(cmd);
      const root = requireMetadataDir(ctx);
      await pull(sessionOf(ctx), root);
    });

  program
    .command('push-listing')
    .description('upload title/short/full description/video from the metadata dir')
    .addOption(commitOption())
    .action(async (_opts: unknown, cmd: Command) => {
      const ctx = ctxOf(cmd);
      const root = requireMetadataDir(ctx);
      await pushListing(sessionOf(ctx), root, mutationOpts(cmd, ctx));
    });

  program
    .command('push-images')
    .description('upload icon, feature graphic and screenshots; skips any set whose sha256 already matches Play')
    .addOption(commitOption())
    .action(async (_opts: unknown, cmd: Command) => {
      const ctx = ctxOf(cmd);
      const root = requireMetadataDir(ctx);
      await pushImages(sessionOf(ctx), root, mutationOpts(cmd, ctx));
    });

  program
    .command('notes')
    .description('set release notes on an existing release from <locale>/changelogs/<versionCode>.txt|default.txt')
    .requiredOption('--track <track>', 'track holding the release (internal, alpha, beta, production, ...)')
    .option('--version-code <n>', 'release to update (default: newest release on the track)')
    .addOption(commitOption())
    .action(async (opts: { track: string; versionCode?: string }, cmd: Command) => {
      const ctx = ctxOf(cmd);
      const root = requireMetadataDir(ctx);
      const versionCode = opts.versionCode !== undefined ? parseVersionCode(opts.versionCode) : undefined;
      await notes(sessionOf(ctx), root, { track: opts.track, versionCode, defaultLocale: ctx.config.defaultLocale }, mutationOpts(cmd, ctx));
    });

  program
    .command('promote')
    .description('copy a release from one track to another with notes from changelogs')
    .option('--from <track>', 'source track', 'internal')
    .option('--to <track>', 'target track', 'production')
    .option('--version-code <n>', 'version code to promote (required when promoteRequiresVersionCode is true)')
    .option('--rollout <fraction>', 'staged rollout fraction, e.g. 0.1 (omit for a full, completed release)')
    .addOption(commitOption())
    .action(async (opts: { from: string; to: string; versionCode?: string; rollout?: string }, cmd: Command) => {
      const ctx = ctxOf(cmd);
      const root = requireMetadataDir(ctx);
      const versionCode = opts.versionCode !== undefined ? parseVersionCode(opts.versionCode) : undefined;
      const fraction = opts.rollout !== undefined ? parseFraction(opts.rollout) : undefined;
      await promote(
        sessionOf(ctx),
        root,
        {
          from: opts.from,
          to: opts.to,
          versionCode,
          rollout: fraction,
          defaultLocale: ctx.config.defaultLocale,
          promoteRequiresVersionCode: ctx.config.promoteRequiresVersionCode,
          adHoc: ctx.configPath === undefined,
        },
        mutationOpts(cmd, ctx),
      );
    });

  const rolloutCmd = program
    .command('rollout')
    .description('manage the staged rollout on a track (default production)');
  const addRollout = (name: string, description: string, args: string, build: (arg?: string) => Parameters<typeof rollout>[2]) => {
    const c = rolloutCmd
      .command(`${name}${args}`)
      .description(description)
      .option('--track <track>', 'track', 'production')
      .addOption(commitOption());
    c.action(async (...a: unknown[]) => {
      const cmd = a[a.length - 1] as Command;
      const arg = args ? (a[0] as string) : undefined;
      const action = build(arg);
      const ctx = ctxOf(cmd);
      const opts = cmd.opts<{ track: string }>();
      await rollout(sessionOf(ctx), opts.track, action, mutationOpts(cmd, ctx));
    });
  };
  addRollout('raise', 'raise userFraction of the in-progress (or resume a halted) release', ' <fraction>', (f) => ({
    kind: 'raise',
    fraction: parseFraction(f!),
  }));
  addRollout('halt', 'halt the in-progress release', '', () => ({ kind: 'halt' }));
  addRollout('complete', 'roll the in-progress or halted release out to 100%', '', () => ({ kind: 'complete' }));

  return program;
}

/** Runs the CLI; resolves to the process exit code. */
export async function main(argv: string[], deps: Deps = defaultDeps): Promise<number> {
  const program = buildProgram(deps);
  try {
    await program.parseAsync(argv, { from: 'user' });
    return 0;
  } catch (err) {
    if (err instanceof CommanderError) {
      return err.exitCode;
    }
    const fromApi = typeof err === 'object' && err !== null && 'response' in err;
    const prefix = fromApi && !(err instanceof PlayCliError) ? 'play: Play API error:' : 'play: error:';
    deps.io.err(`${prefix} ${describeError(err)}`);
    return 1;
  }
}
