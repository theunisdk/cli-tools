import type { Release } from '../api';
import type { MutationOptions, MutationOutcome, Session } from '../edit';
import { runMutation } from '../edit';
import { PlayCliError } from '../errors';
import {
  buildReleaseNotes,
  describeRelease,
  findTrack,
  newestRelease,
  precheckChangelogs,
  releaseWithVersionCode,
  trackWithNewRelease,
} from '../releases';

export interface PromoteArgs {
  from: string;
  to: string;
  versionCode?: string;
  rollout?: number;
  defaultLocale: string;
  promoteRequiresVersionCode: boolean;
  /** True when no play.config.json applies; ad-hoc mode always requires --version-code. */
  adHoc?: boolean;
}

export async function promote(s: Session, root: string, args: PromoteArgs, opts: MutationOptions): Promise<MutationOutcome> {
  if (args.from === args.to) throw new PlayCliError('--from and --to must differ');
  if (args.promoteRequiresVersionCode && !args.versionCode) {
    throw new PlayCliError(
      args.adHoc
        ? 'ad-hoc mode (no play.config.json applies) requires --version-code N to promote'
        : 'this app sets promoteRequiresVersionCode: pass --version-code N (its internal track can carry builds that must never be promoted)',
    );
  }
  precheckChangelogs(root, args.versionCode);
  const prebuilt = args.versionCode ? buildReleaseNotes(root, args.versionCode, args.defaultLocale) : undefined;

  return runMutation(s, opts, async (editId) => {
    const tracks = await s.api.listTracks(editId);
    const from = findTrack(tracks, args.from);
    const to = findTrack(tracks, args.to);
    const fromReleases = from.releases ?? [];

    let source: Release | undefined;
    let vc: string;
    if (args.versionCode) {
      vc = args.versionCode;
      source = releaseWithVersionCode(fromReleases, vc);
      if (!source) {
        throw new PlayCliError(
          `${args.from} has no release with versionCode ${vc} (${args.from} releases: ${fromReleases.map(describeRelease).join('; ') || 'none'})`,
        );
      }
    } else {
      source = newestRelease(fromReleases);
      if (!source) throw new PlayCliError(`${args.from} track has no releases to promote`);
      const codes = source.versionCodes ?? [];
      if (codes.length !== 1) {
        throw new PlayCliError(
          `newest ${args.from} release ${describeRelease(source)} has ${codes.length} version codes: pass --version-code`,
        );
      }
      vc = codes[0]!;
      s.io.out(`no --version-code: promoting newest ${args.from} release ${describeRelease(source)}`);
    }

    const toReleases = to.releases ?? [];
    const already = releaseWithVersionCode(toReleases, vc);
    if (already) throw new PlayCliError(`versionCode ${vc} is already on ${args.to}: ${describeRelease(already)}`);
    const rolling = toReleases.find((r) => r.status === 'inProgress');
    if (rolling) {
      throw new PlayCliError(
        `${args.to} has a staged rollout in progress (${describeRelease(rolling)}): run "play rollout complete" or "play rollout halt" first`,
      );
    }

    const releaseNotes = prebuilt ?? buildReleaseNotes(root, vc, args.defaultLocale);
    const release: Release = {
      ...(source.name ? { name: source.name } : {}),
      versionCodes: [vc],
      status: args.rollout !== undefined ? 'inProgress' : 'completed',
      ...(args.rollout !== undefined ? { userFraction: args.rollout } : {}),
      releaseNotes,
    };
    const after = await s.api.updateTrack(editId, { track: args.to, releases: trackWithNewRelease(toReleases, release) });
    const landed = (after.releases ?? []).find((r) => (r.versionCodes ?? []).includes(vc));
    if (landed?.status !== release.status) {
      throw new PlayCliError(
        `Play's ${args.to} track after the update does not hold versionCode ${vc} as ${release.status} ` +
          `(got: ${(after.releases ?? []).map(describeRelease).join('; ') || 'no releases'})`,
      );
    }
    for (const r of toReleases) s.io.out(`${args.to} before: ${describeRelease(r)}`);
    for (const r of after.releases ?? []) s.io.out(`${args.to} after:  ${describeRelease(r)}`);
    return [`${args.to}: add ${describeRelease(release)} with notes for ${releaseNotes.map((n) => n.language).join(', ')}`];
  });
}
