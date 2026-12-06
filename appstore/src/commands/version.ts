import type { Build } from '../api';
import { AscCliError } from '../errors';
import { type Change, type MutationOptions, type Outcome, runPlan } from '../plan';
import { EDITABLE_STATES, openApp, pickVersions, type Session, VERSIONS_READ } from '../session';

export const VERSION_STRING_RE = /^\d+(\.\d+){0,2}$/;

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function checkBuild(build: Build): string[] {
  const problems: string[] = [];
  if (build.processingState !== 'VALID') problems.push(`build ${build.version} is ${build.processingState ?? 'in an unknown processing state'}, not VALID`);
  if (build.expired) problems.push(`build ${build.version} has expired`);
  if (build.buildAudienceType === 'INTERNAL_ONLY') problems.push(`build ${build.version} is INTERNAL_ONLY (TestFlight internal), not App Store eligible`);
  return problems;
}

async function findBuild(s: Session, buildNumber: string, versionString: string): Promise<Build> {
  const builds = await s.api.findBuilds(buildNumber, versionString);
  if (builds.length === 0) {
    throw new AscCliError(`no build ${buildNumber} uploaded for version ${versionString} (has EAS finished uploading it?)`);
  }
  if (builds.length > 1) throw new AscCliError(`${builds.length} builds numbered ${buildNumber} for version ${versionString}`);
  const build = builds[0]!;
  const problems = checkBuild(build);
  if (problems.length) throw new AscCliError(problems.join('; '));
  return build;
}

/** Creates the App Store version if it does not exist, and attaches --build when given. */
export async function version(
  s: Session,
  versionString: string,
  opts: MutationOptions & { build?: string },
): Promise<Outcome> {
  if (!VERSION_STRING_RE.test(versionString)) throw new AscCliError(`version "${versionString}": expected e.g. 2.5.3`);
  if (opts.build !== undefined && !/^\d+(\.\d+){0,2}$/.test(opts.build)) {
    throw new AscCliError(`--build "${opts.build}": expected the build number (CFBundleVersion), e.g. 75`);
  }
  await openApp(s);
  const versions = await s.api.listVersions(VERSIONS_READ);
  const existing = versions.find((v) => v.versionString === versionString);
  const changes: Change[] = [];

  const build = opts.build !== undefined ? await findBuild(s, opts.build, versionString) : undefined;

  if (existing) {
    s.io.out(`version ${versionString} exists [${existing.state}]`);
    if (build && existing.build?.id !== build.id) {
      if (!EDITABLE_STATES.has(existing.state)) {
        throw new AscCliError(`version ${versionString} is ${existing.state}; its build can no longer change`);
      }
      changes.push({
        describe: `version ${versionString}: attach build ${build.version} (was ${existing.build ? existing.build.version : 'none'})`,
        apply: () => s.api.setVersionBuild(existing.id, build.id),
      });
    }
  } else {
    const { editable } = pickVersions(versions);
    if (editable) {
      throw new AscCliError(
        `version ${editable.versionString} is already ${editable.state}; App Store Connect allows one editable version. ` +
          'Ship or remove it in App Store Connect first',
      );
    }
    const newest = versions.find((v) => VERSION_STRING_RE.test(v.versionString));
    if (newest && compareVersions(versionString, newest.versionString) <= 0) {
      throw new AscCliError(`version ${versionString} is not higher than the newest version ${newest.versionString}`);
    }
    changes.push({
      describe: `create version ${versionString} (IOS)${build ? ` with build ${build.version}` : ''}`,
      apply: async () => {
        await s.api.createVersion(versionString, build?.id);
      },
    });
  }

  return runPlan(s.io, opts, changes, async () => {
    const after = (await s.api.listVersions(VERSIONS_READ)).find((v) => v.versionString === versionString);
    if (!after) return [`version ${versionString} does not exist`];
    if (build && after.build?.id !== build.id) return [`version ${versionString} has build ${after.build?.version ?? 'none'}, not ${build.version}`];
    return [];
  });
}
