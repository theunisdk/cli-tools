import type { ReviewSubmission, Version } from '../api';
import { openApp, pickVersions, type Session } from '../session';

const day = (iso: string | undefined) => (iso ? iso.slice(0, 10) : '?');

function describeVersion(v: Version): string[] {
  const head =
    `version ${v.versionString} [${v.state}] releaseType=${v.releaseType ?? '?'}` +
    (v.earliestReleaseDate ? ` earliestReleaseDate=${v.earliestReleaseDate}` : '') +
    ` created ${day(v.createdDate)}`;
  const b = v.build;
  const build = b
    ? `  build ${b.version} (${b.processingState ?? '?'}${b.expired ? ', expired' : ''}, uploaded ${day(b.uploadedDate)})`
    : '  build: none attached';
  const p = v.phasedRelease;
  const phased = p
    ? `  phased release: ${p.state}${p.currentDayNumber !== undefined ? ` day ${p.currentDayNumber}` : ''}` +
      `${p.startDate ? ` started ${day(p.startDate)}` : ''}${p.totalPauseDuration ? ` paused ${p.totalPauseDuration}d total` : ''}`
    : '  phased release: none';
  return [head, build, phased];
}

export const OPEN_SUBMISSION_STATES = new Set(['READY_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'IN_REVIEW', 'UNRESOLVED_ISSUES', 'CANCELING', 'COMPLETING']);

export async function status(s: Session, opts: { limit: number }): Promise<void> {
  await openApp(s);
  const versions = await s.api.listVersions();
  const submissions = await s.api.listReviewSubmissions();
  const { editable, live } = pickVersions(versions);

  s.io.out(`editable version: ${editable ? editable.versionString : 'none'}; live version: ${live ? live.versionString : 'none'}`);
  if (versions.length === 0) s.io.out('  (App Store Connect returned no iOS versions)');
  const byId = new Map(versions.map((v) => [v.id, v.versionString]));
  for (const v of versions.slice(0, opts.limit)) {
    for (const line of describeVersion(v)) s.io.out(line);
    const subs = submissions.filter((x) => x.versionId === v.id);
    for (const sub of subs) s.io.out(`  review submission ${sub.id} [${sub.state}] submitted ${day(sub.submittedDate)}`);
  }
  const hidden = versions.length - opts.limit;
  if (hidden > 0) s.io.out(`  (${hidden} older version${hidden === 1 ? '' : 's'} not shown)`);
  const open = submissions.filter((x) => OPEN_SUBMISSION_STATES.has(x.state));
  const describe = (x: ReviewSubmission) =>
    `${x.id} [${x.state}] ${x.versionId ? `version ${byId.get(x.versionId) ?? x.versionId}` : 'no version'} submitted ${day(x.submittedDate)}`;
  s.io.out(`open review submissions: ${open.length === 0 ? 'none' : ''}`.trimEnd());
  for (const x of open) s.io.out(`  ${describe(x)}`);
}
