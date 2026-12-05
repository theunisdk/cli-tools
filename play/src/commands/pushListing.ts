import type { Listing } from '../api';
import type { MutationOptions, MutationOutcome, Session } from '../edit';
import { runMutation } from '../edit';
import { PlayCliError } from '../errors';
import { assertNoProblems, charCount, checkListing } from '../limits';
import { listLocales, readListing } from '../metadata';

const FIELDS = ['title', 'shortDescription', 'fullDescription', 'video'] as const;

function describeFieldChange(field: string, before: string | undefined, after: string): string {
  if (charCount(after) <= 60 && charCount(before ?? '') <= 60) {
    return `${field}: ${JSON.stringify(before ?? '')} -> ${JSON.stringify(after)}`;
  }
  const a = before ?? '';
  let i = 0;
  while (i < a.length && i < after.length && a[i] === after[i]) i++;
  return `${field}: changed (${charCount(a)} -> ${charCount(after)} chars, first difference at char ${i})`;
}

export function readLocalListings(root: string): Listing[] {
  const listings = listLocales(root)
    .map((l) => readListing(root, l))
    .filter((l): l is Listing => l !== undefined);
  if (listings.length === 0) {
    throw new PlayCliError(`no listing files (title.txt, short_description.txt, full_description.txt) under ${root}`);
  }
  assertNoProblems(listings.flatMap(checkListing), 'store listing');
  return listings;
}

export async function pushListing(s: Session, root: string, opts: MutationOptions): Promise<MutationOutcome> {
  const local = readLocalListings(root);
  return runMutation(s, opts, async (editId) => {
    const live = new Map((await s.api.listListings(editId)).map((l) => [l.language, l]));
    const changes: string[] = [];
    for (const want of local) {
      const have = live.get(want.language);
      live.delete(want.language);
      const fieldChanges: string[] = [];
      for (const field of FIELDS) {
        const value = want[field];
        if (value === undefined) continue;
        if ((have?.[field] ?? '') !== value) fieldChanges.push(describeFieldChange(field, have?.[field], value));
      }
      if (fieldChanges.length === 0) continue;
      await s.api.updateListing(editId, {
        language: want.language,
        title: want.title,
        shortDescription: want.shortDescription,
        fullDescription: want.fullDescription,
        video: want.video ?? have?.video ?? '',
      });
      const verb = have ? 'update' : 'add';
      changes.push(...fieldChanges.map((c) => `${want.language} ${verb} ${c}`));
    }
    for (const lang of live.keys()) {
      s.io.out(`note: live locale ${lang} has no listing in ${root}; left unchanged`);
    }
    return changes;
  });
}
