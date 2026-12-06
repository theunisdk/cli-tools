import type { LibraryImage, Placement, PreviewPlacement, ScreenshotGroup } from '../api';
import { AscCliError, describeError } from '../errors';
import { assertNoProblems, checkScreenshotSet } from '../limits';
import { type LocalImage, type LocalScreenshotSet, readLocalScreenshots } from '../metadata';
import { type Change, type MutationOptions, type Outcome, runPlan } from '../plan';
import { EDITABLE_STATES, openApp, requireEditable, type Session, targetVersion } from '../session';

/** Image states that mean processing finished and the image can be placed. Any other state is waited on. */
const READY_IMAGE_STATES = new Set(['COMPLETE', 'PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'IN_REVIEW', 'ACCEPTED', 'APPROVED']);
const FAILED_IMAGE_STATES = new Set(['FAILED', 'REJECTED', 'ARCHIVED']);

/** Tag kept in the image's referenceName so a later push can tell the exact bytes apart. */
export function shaTag(img: LocalImage): string {
  return `sha256:${img.sha256.slice(0, 16)}`;
}

/**
 * A live image is the local file when pull wrote these exact bytes for it (the group's pulled.json), or
 * when its fileName and fileSize match and, if its referenceName carries a sha256 tag (every image this
 * CLI uploads), the tag matches too.
 */
export function sameImage(live: LibraryImage, local: LocalImage): boolean {
  if (local.pulledFrom.includes(live.id)) return true;
  if (live.fileName !== local.name || live.fileSize !== local.data.length) return false;
  const tag = /sha256:([0-9a-f]{16})/.exec(live.referenceName)?.[1];
  return tag === undefined || tag === local.sha256.slice(0, 16);
}

export interface SetPlan {
  set: LocalScreenshotSet;
  locId: string;
  live: Placement[];
  /** For each local image, the live placement it keeps, or undefined to upload it. */
  keep: (Placement | undefined)[];
  remove: Placement[];
}

/** A live placement worth keeping: neither it nor its image failed, so re-pushing the same file repairs it. */
const healthy = (p: Placement) => p.state !== 'FAILED' && !FAILED_IMAGE_STATES.has(p.image.state);

export function planSet(set: LocalScreenshotSet, locId: string, live: Placement[]): SetPlan | undefined {
  const unused = [...live];
  const keep = set.images.map((img) => {
    const i = unused.findIndex((p) => healthy(p) && sameImage(p.image, img));
    return i === -1 ? undefined : unused.splice(i, 1)[0];
  });
  const sameOrder = keep.length === live.length && keep.every((p, i) => p?.id === live[i]!.id);
  if (sameOrder) return undefined;
  return { set, locId, live, keep, remove: unused };
}

/** Why a pulled rendition that planSet left to upload cannot keep its live image. */
function renditionProblem(img: LocalImage, p: SetPlan): string {
  const where = `${p.set.locale}/${p.set.group}`;
  const head = `${img.path}: is the rendition pull wrote for image ${img.pulledFrom.join(', ')}`;
  const own = p.live.filter((x) => img.pulledFrom.includes(x.image.id));
  const usedBy = p.set.images.find((other, i) => other !== img && own.some((x) => x.id === p.keep[i]?.id));
  if (usedBy) return `${head}, which is already used by ${usedBy.name}; a live image can be placed once: delete this copy or replace it with the original`;
  const failed = own.find((x) => !healthy(x));
  if (failed) {
    const why = failed.state === 'FAILED' ? 'placement FAILED' : `image ${failed.image.state}`;
    return `${head}, which is FAILED in ${where} (${why}); a rendition cannot be uploaded in its place: replace this file with the original image`;
  }
  return `${head}, which is no longer in ${where}; replace it with the original, or re-run pull --screenshots`;
}

/** App previews are not managed: a note for each locale that has some, or that could not be checked. Read-only. */
export async function previewNotes(s: Session, locs: { id: string; locale: string }[]): Promise<string[]> {
  const notes: string[] = [];
  for (const loc of [...locs].sort((a, b) => (a.locale < b.locale ? -1 : 1))) {
    let previews: PreviewPlacement[];
    try {
      previews = await s.api.listPreviewPlacements(loc.id);
    } catch (err) {
      notes.push(`note: could not check ${loc.locale} for app previews (${describeError(err)}); any there are not managed by appstore`);
      continue;
    }
    if (previews.length === 0) continue;
    const groups = [...new Set(previews.map((x) => x.group ?? 'no group'))].sort();
    notes.push(
      `note: ${loc.locale} has ${previews.length} live app preview(s) (${groups.join(', ')}); app previews are not managed by appstore and are left unchanged`,
    );
  }
  return notes;
}

export function describeSetPlan(p: SetPlan): string {
  const where = `${p.set.locale}/${p.set.group}`;
  const uploads = p.set.images.filter((_, i) => !p.keep[i]).map((img) => img.name);
  const parts: string[] = [];
  if (uploads.length) parts.push(`upload ${uploads.length} (${uploads.join(', ')})`);
  if (p.remove.length) parts.push(`remove ${p.remove.length} live (${p.remove.map((r) => r.image.fileName || r.image.id).join(', ')})`);
  parts.push(`order ${p.set.images.length}: ${p.set.images.map((i) => i.name).join(', ')}`);
  return `${where}: ${parts.join('; ')} (live now ${p.live.length})`;
}

export interface ScreenshotOptions extends MutationOptions {
  version?: string;
  sleep?: (ms: number) => Promise<void>;
  /** How long to wait for an uploaded image to finish processing. */
  timeoutMs?: number;
  pollMs?: number;
}

async function waitForImage(s: Session, image: LibraryImage, opts: ScreenshotOptions, name: string): Promise<void> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = opts.pollMs ?? 2000;
  const deadline = opts.timeoutMs ?? 300_000;
  let current = image;
  for (let waited = 0; !READY_IMAGE_STATES.has(current.state); waited += pollMs) {
    if (FAILED_IMAGE_STATES.has(current.state)) {
      throw new AscCliError(
        `${name}: App Store Connect could not process image ${image.id} (${current.state}): ${current.stateDetails.join('; ') || 'no details'}`,
      );
    }
    if (waited >= deadline) {
      throw new AscCliError(`${name}: image ${image.id} still ${current.state} after ${Math.round(deadline / 1000)}s`);
    }
    await sleep(pollMs);
    current = await s.api.getImage(image.id);
  }
}

/** Order: upload every new image, then delete removed placements, create new ones, order the group, re-read. */
async function applySet(s: Session, p: SetPlan, libraryId: string, opts: ScreenshotOptions): Promise<void> {
  const where = `${p.set.locale}/${p.set.group}`;
  const imageIds: string[] = [];
  for (const [i, img] of p.set.images.entries()) {
    const kept = p.keep[i];
    if (kept) {
      imageIds.push(kept.image.id);
      continue;
    }
    const uploaded = await s.api.uploadImage(libraryId, img.name, `${img.name} ${shaTag(img)}`, img.data);
    await waitForImage(s, uploaded, opts, `${where}/${img.name}`);
    imageIds.push(uploaded.id);
    s.io.out(`  uploaded ${where}/${img.name} as image ${uploaded.id}`);
  }
  for (const r of p.remove) await s.api.deletePlacement(r.id);
  const placementIds: string[] = [];
  for (const [i, imageId] of imageIds.entries()) {
    const kept = p.keep[i];
    placementIds.push(kept ? kept.id : (await s.api.createScreenshotPlacement(p.locId, p.set.group, imageId)).id);
  }
  await s.api.orderPlacements(p.locId, p.set.group, placementIds);
  const after = (await s.api.listScreenshotPlacements(p.locId)).filter((x) => x.group === p.set.group);
  if (after.map((x) => x.id).join(',') !== placementIds.join(',')) {
    throw new AscCliError(`${where}: after the push App Store Connect shows ${after.length} placement(s) in a different order than planned`);
  }
  const failed = after.filter((x) => x.state === 'FAILED');
  if (failed.length) throw new AscCliError(`${where}: placement(s) FAILED: ${failed.map((x) => x.image.fileName || x.id).join(', ')}`);
}

/**
 * Screenshots of the editable version, per locale and placement group, through the App Asset Library.
 * Local checks against the asset library's specs run before anything is written.
 */
export async function pushScreenshots(s: Session, root: string, opts: ScreenshotOptions): Promise<Outcome> {
  const sets = readLocalScreenshots(root);
  if (sets.length === 0) s.io.out(`note: no screenshot groups under ${root}/screenshots/: screenshots are not managed here`);

  await openApp(s);
  const refData = await s.api.getRefData();
  const groupOf = (name: string): ScreenshotGroup => {
    const g = refData.screenshotGroups.get(name);
    if (!g) {
      throw new AscCliError(
        `unknown placement group ${name}; App Store screenshot groups are: ${[...refData.screenshotGroups.keys()].sort().join(', ')}`,
      );
    }
    return g;
  };
  // A pulled rendition is never uploaded (plan() refuses it), so only the other files must meet the specs.
  const originals = (set: LocalScreenshotSet) => set.images.filter((img) => img.pulledFrom.length === 0);
  assertNoProblems(
    sets.flatMap((set) => checkScreenshotSet(`${set.locale}/${set.group}`, groupOf(set.group), set.images, originals(set))),
    'screenshots',
  );

  const writes = opts.commit && sets.length > 0;
  const version = targetVersion(await s.api.listVersions(), opts.version, { allowLive: !writes });
  if (writes) requireEditable(version, 'push-screenshots');
  else if (!opts.commit && !EDITABLE_STATES.has(version.state)) {
    s.io.out(`note: version ${version.versionString} is ${version.state}, not editable: diff only, --commit would refuse it`);
  }
  const libraryId = writes ? await s.api.getAssetLibraryId() : '';

  const plan = async () => {
    const locs = new Map((await s.api.listVersionLocalizations(version.id)).map((l) => [l.locale, l]));
    const missing = [...new Set(sets.map((x) => x.locale))].filter((l) => !locs.has(l));
    if (missing.length) {
      throw new AscCliError(`version ${version.versionString} has no localization for ${missing.join(', ')}; add it with push-listing first`);
    }
    const placementsByLocale = new Map<string, Placement[]>();
    for (const loc of [...locs.values()].sort((a, b) => (a.locale < b.locale ? -1 : 1))) {
      placementsByLocale.set(loc.locale, await s.api.listScreenshotPlacements(loc.id));
    }
    const plans: SetPlan[] = [];
    const problems: string[] = [];
    let unchanged = 0;
    for (const set of sets) {
      const live = placementsByLocale.get(set.locale)!.filter((p) => p.group === set.group);
      const p = planSet(set, locs.get(set.locale)!.id, live);
      const uploads = p ? set.images.filter((_, i) => !p.keep[i]) : [];
      for (const img of uploads.filter((x) => x.pulledFrom.length)) problems.push(renditionProblem(img, p!));
      if (p) plans.push(p);
      else unchanged += set.images.length;
    }
    if (problems.length) throw new AscCliError(`screenshots:\n  - ${problems.join('\n  - ')}`);
    const managed = new Set(sets.map((x) => `${x.locale}/${x.group}`));
    const unmanaged = new Set<string>();
    for (const [locale, placements] of placementsByLocale) {
      for (const p of placements) if (!managed.has(`${locale}/${p.group}`)) unmanaged.add(`${locale}/${p.group}`);
    }
    return { plans, unchanged, unmanaged, locs: [...locs.values()] };
  };

  const first = await plan();
  s.io.out(`version ${version.versionString} [${version.state}]: ${first.unchanged} screenshot(s) already match, skipped`);
  for (const u of first.unmanaged) s.io.out(`note: live group ${u} has no local folder; left unchanged`);
  for (const n of await previewNotes(s, first.locs)) s.io.out(n);
  const changes: Change[] = first.plans.map((p) => ({
    describe: describeSetPlan(p),
    apply: () => applySet(s, p, libraryId, opts),
  }));
  return runPlan(s.io, opts, changes, async () => (await plan()).plans.map(describeSetPlan));
}
