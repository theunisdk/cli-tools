import type { ReleaseType, ReviewSubmission, Version } from '../api';
import { AscCliError } from '../errors';
import { type Change, type MutationOptions, type Outcome, runPlan } from '../plan';
import { EDITABLE_STATES, LIVE_STATE, openApp, type Session, targetVersion, RELEASED_STATES } from '../session';
import { appInfoFor } from './pull';
import { OPEN_SUBMISSION_STATES } from './status';
import { checkBuild } from './version';

export const RELEASE_TYPES: ReleaseType[] = ['MANUAL', 'AFTER_APPROVAL', 'SCHEDULED'];

const SUBMITTED_STATES = new Set(['WAITING_FOR_REVIEW', 'IN_REVIEW']);

export interface SubmitOptions extends MutationOptions {
  version?: string;
  releaseType?: ReleaseType;
  /** ISO 8601, for SCHEDULED. */
  releaseDate?: string;
  /** true: phased release over 7 days; false: release to everyone at once; undefined: leave as is. */
  phased?: boolean;
  now?: () => number;
}

export function parseReleaseDate(value: string, now: number): string {
  const ms = Date.parse(value);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || Number.isNaN(ms)) {
    throw new AscCliError(`--release-date "${value}": expected an ISO 8601 date-time, e.g. 2026-12-24T08:00:00Z`);
  }
  if (ms <= now) throw new AscCliError(`--release-date ${value} is in the past`);
  return new Date(ms).toISOString();
}

/** Everything App Store Connect would refuse at submission time that can be read without writing. */
async function preflight(s: Session, version: Version, primaryLocale: string): Promise<string[]> {
  const problems: string[] = [];
  const v = `version ${version.versionString}`;
  if (!version.build) problems.push(`${v} has no build attached (appstore version ${version.versionString} --build <n> --commit)`);
  else problems.push(...checkBuild(version.build));

  const locs = await s.api.listVersionLocalizations(version.id);
  if (locs.length === 0) problems.push(`${v} has no localizations`);
  const versions = await s.api.listVersions();
  const firstRelease = !versions.some((x) => x.id !== version.id && RELEASED_STATES.has(x.state));
  for (const l of locs) {
    if (!l.description.trim()) problems.push(`${l.locale}: description is empty`);
    if (!l.keywords.trim()) problems.push(`${l.locale}: keywords are empty`);
    if (!l.supportUrl.trim()) problems.push(`${l.locale}: support URL is empty`);
    if (!firstRelease && !l.whatsNew.trim()) problems.push(`${l.locale}: release notes (whatsNew) are empty`);
  }
  const primary = locs.find((l) => l.locale === primaryLocale);
  if (locs.length && !primary) problems.push(`${v} has no localization for the primary locale ${primaryLocale}`);
  if (primary) {
    const placements = await s.api.listScreenshotPlacements(primary.id);
    if (placements.length === 0) problems.push(`${primaryLocale}: no screenshots`);
    else if (!placements.some((p) => p.group.startsWith('IPHONE_'))) problems.push(`${primaryLocale}: no iPhone screenshots`);
    for (const p of placements.filter((x) => x.state === 'FAILED')) {
      problems.push(`${primaryLocale}/${p.group}: screenshot ${p.image.fileName} FAILED processing`);
    }
  }

  const info = appInfoFor(await s.api.listAppInfos(), version);
  const infoLocs = await s.api.listAppInfoLocalizations(info.id);
  if (!infoLocs.some((l) => l.locale === primaryLocale)) problems.push(`app info has no localization for the primary locale ${primaryLocale}`);
  for (const l of infoLocs) if (!l.name.trim()) problems.push(`${l.locale}: app name is empty`);
  if (!info.categories.primaryCategory) problems.push('no primary category');

  if (!version.reviewDetailId) {
    problems.push(`${v} has no App Review information (review_information/ + push-listing)`);
  } else {
    const d = await s.api.getReviewDetail(version.reviewDetailId);
    for (const [field, value] of Object.entries({
      contactFirstName: d.contactFirstName,
      contactLastName: d.contactLastName,
      contactPhone: d.contactPhone,
      contactEmail: d.contactEmail,
    })) {
      if (!value.trim()) problems.push(`App Review information: ${field} is empty`);
    }
    if (d.demoAccountRequired && (!d.demoAccountName.trim() || !d.demoAccountPassword)) {
      problems.push('App Review information: a demo account is required but its user name or password is empty');
    }
  }
  return problems;
}

/**
 * Submits the editable version for App Review: sets the release type and phased release, then
 * reviewSubmissions -> reviewSubmissionItems -> submitted: true. Reuses a draft submission if one exists.
 */
export async function submit(s: Session, opts: SubmitOptions): Promise<Outcome> {
  const now = (opts.now ?? Date.now)();
  if (opts.releaseDate !== undefined && opts.releaseType !== 'SCHEDULED') {
    throw new AscCliError('--release-date needs --release-type SCHEDULED');
  }
  if (opts.releaseType === 'SCHEDULED' && opts.releaseDate === undefined) {
    throw new AscCliError('--release-type SCHEDULED needs --release-date <ISO 8601>');
  }
  const releaseDate = opts.releaseDate !== undefined ? parseReleaseDate(opts.releaseDate, now) : undefined;

  const app = await openApp(s);
  const version = targetVersion(await s.api.listVersions(), opts.version, { allowLive: false });
  if (!EDITABLE_STATES.has(version.state)) {
    throw new AscCliError(`version ${version.versionString} is ${version.state}; only an editable version can be submitted`);
  }
  const v = `version ${version.versionString}`;

  const submissions = await s.api.listReviewSubmissions();
  const submitted = submissions.filter((x) => OPEN_SUBMISSION_STATES.has(x.state) && x.state !== 'READY_FOR_REVIEW');
  if (submitted.length) {
    const advice = (x: ReviewSubmission) =>
      x.state === 'UNRESOLVED_ISSUES'
        ? 'App Review found issues; answer them and resubmit in App Store Connect (the CLI does not resubmit a rejected submission)'
        : x.state === 'WAITING_FOR_REVIEW' || x.state === 'IN_REVIEW'
          ? 'wait for the review, or cancel it in App Store Connect'
          : 'App Store Connect is still settling it; re-run in a few minutes';
    throw new AscCliError(
      `a review submission is already open:\n${submitted.map((x) => `  ${x.id} [${x.state}]: ${advice(x)}`).join('\n')}`,
    );
  }
  const drafts = submissions.filter((x) => x.state === 'READY_FOR_REVIEW');
  if (drafts.length > 1) throw new AscCliError(`more than one draft review submission: ${drafts.map((x) => x.id).join(', ')}`);
  const draft: ReviewSubmission | undefined = drafts[0];
  let draftHasVersion = false;
  if (draft) {
    const items = await s.api.listReviewSubmissionItems(draft.id);
    const others = items.filter((i) => i.versionId !== version.id);
    if (others.length) {
      throw new AscCliError(`draft review submission ${draft.id} holds other items (${others.map((i) => i.id).join(', ')}); clear it in App Store Connect`);
    }
    draftHasVersion = items.some((i) => i.versionId === version.id);
  }

  const problems = await preflight(s, version, app.primaryLocale);
  if (problems.length) throw new AscCliError(`${v} is not ready for review:\n  - ${problems.join('\n  - ')}`);

  const changes: Change[] = [];
  const attrs: { releaseType?: ReleaseType; earliestReleaseDate?: string | null } = {};
  if (opts.releaseType && opts.releaseType !== version.releaseType) attrs.releaseType = opts.releaseType;
  if (releaseDate && releaseDate !== (version.earliestReleaseDate && new Date(version.earliestReleaseDate).toISOString())) {
    attrs.earliestReleaseDate = releaseDate;
  }
  if (Object.keys(attrs).length) {
    changes.push({
      describe: `${v}: ${Object.entries(attrs).map(([k, x]) => `${k} ${k === 'releaseType' ? version.releaseType ?? '?' : version.earliestReleaseDate ?? 'none'} -> ${x}`).join(', ')}`,
      apply: () => s.api.updateVersion(version.id, attrs),
    });
  }

  const phased = version.phasedRelease;
  if (opts.phased === true && !phased) {
    changes.push({ describe: `${v}: turn on phased release (7 days, starts on release)`, apply: async () => void (await s.api.createPhasedRelease(version.id)) });
  } else if (opts.phased === false && phased) {
    if (phased.state !== 'INACTIVE') throw new AscCliError(`${v}: phased release is ${phased.state}; it can only be removed while INACTIVE`);
    changes.push({ describe: `${v}: turn off phased release (release to everyone at once)`, apply: () => s.api.deletePhasedRelease(phased.id) });
  }

  let submissionId = draft?.id;
  changes.push({
    describe:
      `${v}: submit for App Review (${draft ? `draft review submission ${draft.id}` : 'new review submission'}` +
      `, releaseType ${attrs.releaseType ?? version.releaseType ?? '?'}${opts.phased ?? phased ? ', phased' : ''})`,
    apply: async () => {
      if (!submissionId) submissionId = (await s.api.createReviewSubmission()).id;
      if (!draftHasVersion) {
        try {
          await s.api.addReviewSubmissionItem(submissionId, version.id);
        } catch (err) {
          throw new AscCliError(
            `${(err as Error).message}\n  (draft review submission ${submissionId} was left for the next run to reuse)`,
          );
        }
      }
      let result: ReviewSubmission;
      try {
        result = await s.api.submitReviewSubmission(submissionId);
      } catch (err) {
        throw new AscCliError(
          `${(err as Error).message}\n  (draft review submission ${submissionId} holds ${v} and was left for the next run to reuse)`,
        );
      }
      if (!SUBMITTED_STATES.has(result.state)) {
        throw new AscCliError(`review submission ${submissionId} is ${result.state} after submitting, expected WAITING_FOR_REVIEW`);
      }
    },
  });

  return runPlan(s.io, opts, changes, async () => {
    const after = await s.api.getReviewSubmission(submissionId!);
    return SUBMITTED_STATES.has(after.state) ? [] : [`review submission ${after.id} is ${after.state}`];
  });
}
