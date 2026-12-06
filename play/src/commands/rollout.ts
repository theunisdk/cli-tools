import type { Release } from '../api';
import type { MutationOptions, MutationOutcome, Session } from '../edit';
import { runMutation } from '../edit';
import { PlayCliError } from '../errors';
import { describeRelease, findTrack, replaceRelease, sameVersionCodes } from '../releases';

export type RolloutAction = { kind: 'raise'; fraction: number } | { kind: 'halt' } | { kind: 'complete' };

export async function rollout(
  s: Session,
  trackName: string,
  action: RolloutAction,
  opts: MutationOptions,
): Promise<MutationOutcome> {
  return runMutation(s, opts, async (editId) => {
    const track = findTrack(await s.api.listTracks(editId), trackName);
    const releases = track.releases ?? [];
    const allowed = action.kind === 'halt' ? ['inProgress'] : ['inProgress', 'halted'];
    const candidates = releases.filter((r) => allowed.includes(r.status ?? ''));
    if (candidates.length === 0) {
      throw new PlayCliError(
        `${trackName} has no ${allowed.join(' or ')} release to ${action.kind} (releases: ${releases.map(describeRelease).join('; ') || 'none'})`,
      );
    }
    if (candidates.length > 1) {
      throw new PlayCliError(`${trackName} has several ${allowed.join('/')} releases: ${candidates.map(describeRelease).join('; ')}`);
    }
    const current = candidates[0]!;
    let next: Release;
    if (action.kind === 'raise') {
      const prev = current.userFraction ?? 0;
      if (action.fraction <= prev && current.status === 'inProgress') {
        throw new PlayCliError(`rollout raise ${action.fraction}: must be above the current userFraction ${prev}`);
      }
      next = { ...current, status: 'inProgress', userFraction: action.fraction };
    } else if (action.kind === 'halt') {
      next = { ...current, status: 'halted' };
    } else {
      const { userFraction: _drop, ...rest } = current;
      next = { ...rest, status: 'completed' };
    }
    const others = action.kind === 'complete' ? releases.filter((r) => r === current || r.status !== 'completed') : releases;
    const after = await s.api.updateTrack(editId, { track: trackName, releases: replaceRelease(others, current, next) });
    const codes = (next.versionCodes ?? []).join(',');
    const landed = (after.releases ?? []).find((r) => sameVersionCodes(r, next));
    if (landed?.status !== next.status) {
      throw new PlayCliError(
        `Play's ${trackName} track after the update does not hold versionCodes ${codes} as ${next.status} ` +
          `(got: ${(after.releases ?? []).map(describeRelease).join('; ') || 'no releases'})`,
      );
    }
    for (const r of after.releases ?? []) s.io.out(`${trackName} after: ${describeRelease(r)}`);
    return [`${trackName}: ${describeRelease(current)} -> ${describeRelease(next)}`];
  });
}
