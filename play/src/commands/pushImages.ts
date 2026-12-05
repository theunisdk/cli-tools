import type { ImageType, LiveImage } from '../api';
import type { MutationOptions, MutationOutcome, Session } from '../edit';
import { runMutation } from '../edit';
import { PlayCliError } from '../errors';
import { assertNoProblems, checkImages } from '../limits';
import { listLocales, readLocalImages, type LocalImage } from '../metadata';

interface ImageSet {
  locale: string;
  type: ImageType;
  images: LocalImage[];
  problems: string[];
}

/**
 * Local checks run on every set before any API call. A set with problems blocks the push only if
 * it would be uploaded: a set byte-identical to what Play already serves is skipped with a warning.
 * All live sets are read before the first write, so a blocked push changes nothing.
 */
export async function pushImages(s: Session, root: string, opts: MutationOptions): Promise<MutationOutcome> {
  const sets: ImageSet[] = [];
  for (const locale of listLocales(root)) {
    for (const [type, images] of readLocalImages(root, locale)) {
      sets.push({ locale, type, images, problems: checkImages(locale, type, images) });
    }
  }
  if (sets.length === 0) {
    throw new PlayCliError(`no images under ${root}/<locale>/images/`);
  }
  const flagged = sets.filter((set) => set.problems.length);
  if (flagged.length) {
    s.io.err(`local image checks flagged ${flagged.length} set(s); they block the push unless identical to live:`);
    for (const p of flagged.flatMap((set) => set.problems)) s.io.err(`  - ${p}`);
  }

  return runMutation(s, opts, async (editId) => {
    const plan: { set: ImageSet; live: LiveImage[] }[] = [];
    let unchanged = 0;
    for (const set of sets) {
      const live = await s.api.listImages(editId, set.locale, set.type);
      const same = live.length === set.images.length && live.every((img, i) => img.sha256 === set.images[i]!.sha256);
      if (same) {
        unchanged += set.images.length;
        if (set.problems.length) {
          s.io.err(`warning: ${set.locale}/${set.type} fails local checks but matches live exactly: not uploaded`);
        }
      } else {
        plan.push({ set, live });
      }
    }
    assertNoProblems(plan.flatMap(({ set }) => set.problems), 'images to upload');
    s.io.out(`${unchanged} image(s) already match Play (sha256), skipped`);

    const changes: string[] = [];
    for (const { set, live } of plan) {
      if (live.length) await s.api.deleteAllImages(editId, set.locale, set.type);
      for (const img of set.images) {
        const uploaded = await s.api.uploadImage(editId, set.locale, set.type, img.data, img.mimeType);
        if (uploaded.sha256 !== img.sha256) {
          s.io.err(`warning: Play stored ${img.path} with a different sha256; the next push will re-upload it`);
        }
      }
      const names = set.images.map((i) => i.path.split('/').pop()).join(', ');
      changes.push(`${set.locale}/${set.type}: replace ${live.length} live image(s) with ${set.images.length} local (${names})`);
    }
    return changes;
  });
}
