import type { Version } from '../api';
import { AscCliError } from '../errors';
import { type Change, type MutationOptions, type Outcome, runPlan } from '../plan';
import { openApp, type Session, VERSIONS_READ } from '../session';

export type ReleaseAction = 'release' | 'pause' | 'resume' | 'complete';
export const RELEASE_ACTIONS: ReleaseAction[] = ['release', 'pause', 'resume', 'complete'];

const PHASED_TARGET = { pause: 'PAUSED', resume: 'ACTIVE', complete: 'COMPLETE' } as const;
const PHASED_FROM: Record<keyof typeof PHASED_TARGET, string[]> = {
  pause: ['ACTIVE'],
  resume: ['PAUSED'],
  complete: ['ACTIVE', 'PAUSED'],
};

function pick(versions: Version[], wanted: string | undefined, match: (v: Version) => boolean, what: string): Version {
  if (wanted !== undefined) {
    const v = versions.find((x) => x.versionString === wanted);
    if (!v) throw new AscCliError(`no version ${wanted} among the ${versions.length} newest`);
    return v;
  }
  const found = versions.filter(match);
  if (found.length === 0) throw new AscCliError(`no version ${what}`);
  if (found.length > 1) throw new AscCliError(`more than one version ${what}: ${found.map((v) => v.versionString).join(', ')}`);
  return found[0]!;
}

/**
 * release: release a PENDING_DEVELOPER_RELEASE version (appStoreVersionReleaseRequests).
 * pause|resume|complete: change the phased release of the version that is rolling out.
 */
export async function release(s: Session, action: ReleaseAction, opts: MutationOptions & { version?: string }): Promise<Outcome> {
  await openApp(s);
  const versions = await s.api.listVersions(VERSIONS_READ);
  const changes: Change[] = [];

  if (action === 'release') {
    const v = pick(versions, opts.version, (x) => x.state === 'PENDING_DEVELOPER_RELEASE', 'in PENDING_DEVELOPER_RELEASE');
    if (v.state !== 'PENDING_DEVELOPER_RELEASE') {
      throw new AscCliError(`version ${v.versionString} is ${v.state}, not PENDING_DEVELOPER_RELEASE`);
    }
    changes.push({
      describe: `version ${v.versionString}: release to the App Store${v.phasedRelease ? ' (phased release starts)' : ''}`,
      apply: () => s.api.createReleaseRequest(v.id),
    });
    return runPlan(s.io, opts, changes, async () => {
      const after = await s.api.getVersion(v.id);
      return after.state === 'PENDING_DEVELOPER_RELEASE' ? [`version ${v.versionString} is still PENDING_DEVELOPER_RELEASE`] : [];
    });
  }

  const target = PHASED_TARGET[action];
  const done = opts.version === undefined ? versions.find((x) => x.phasedRelease?.state === target) : undefined;
  const rolling = versions.some((x) => x.phasedRelease && ['ACTIVE', 'PAUSED'].includes(x.phasedRelease.state));
  if (action === 'complete' && done && !rolling) {
    s.io.out(`version ${done.versionString}: phased release is already COMPLETE`);
    return runPlan(s.io, opts, []);
  }
  const v = pick(
    versions,
    opts.version,
    (x) => x.phasedRelease !== undefined && ['ACTIVE', 'PAUSED'].includes(x.phasedRelease.state),
    'with an ACTIVE or PAUSED phased release',
  );
  const phased = v.phasedRelease;
  if (!phased) throw new AscCliError(`version ${v.versionString} has no phased release`);
  if (phased.state === target) {
    return runPlan(s.io, opts, []);
  }
  if (!PHASED_FROM[action].includes(phased.state)) {
    throw new AscCliError(`version ${v.versionString}: cannot ${action} a phased release that is ${phased.state}`);
  }
  changes.push({
    describe: `version ${v.versionString}: phased release ${phased.state} -> ${target}`,
    apply: async () => {
      const after = await s.api.updatePhasedRelease(phased.id, target);
      if (after.state !== target) throw new AscCliError(`phased release is ${after.state} after the update, expected ${target}`);
    },
  });
  return runPlan(s.io, opts, changes, async () => {
    const after = await s.api.getVersion(v.id);
    return after.phasedRelease?.state === target ? [] : [`phased release is ${after.phasedRelease?.state ?? 'gone'}, expected ${target}`];
  });
}
