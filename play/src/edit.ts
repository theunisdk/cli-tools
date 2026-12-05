import type { PlayApi } from './api';
import { CHANGES_IN_REVIEW_BEHAVIOR } from './api';
import { describeError, PlayCliError } from './errors';
import type { IO } from './io';

export interface Session {
  api: PlayApi;
  io: IO;
  packageName: string;
}

async function deleteQuietly(s: Session, editId: string): Promise<void> {
  try {
    await s.api.deleteEdit(editId);
    s.io.err(`edit ${editId} deleted`);
  } catch (err) {
    s.io.err(`warning: could not delete edit ${editId}: ${describeError(err)} (it was not committed and will expire)`);
  }
}

/** Opens an edit for reads, always deletes it. A failed delete fails the command. */
export async function withReadEdit<T>(s: Session, fn: (editId: string) => Promise<T>): Promise<T> {
  const editId = await s.api.insertEdit();
  let result: T;
  try {
    result = await fn(editId);
  } catch (err) {
    await deleteQuietly(s, editId);
    throw err;
  }
  try {
    await s.api.deleteEdit(editId);
  } catch (err) {
    throw new PlayCliError(`read finished but edit ${editId} could not be deleted: ${describeError(err)}`);
  }
  return result;
}

export interface MutationOptions {
  commit: boolean;
  changesNotSentForReview: boolean;
}

export type MutationOutcome = 'no-changes' | 'validated' | 'validated-partial' | 'committed';

const REVIEW_SEND_ERROR = 'Changes cannot be sent for review automatically';

/**
 * edits.validate takes no changesNotSentForReview parameter, so for an app that needs it Play
 * answers every validate with this error and checks nothing else.
 */
export function isReviewSendError(err: unknown): boolean {
  return describeError(err).includes(REVIEW_SEND_ERROR);
}

/**
 * insert -> apply -> validate -> delete (default) or commit (--commit).
 * `apply` makes its API changes inside the edit and returns a line per change it made.
 * Zero changes is reported as such and never validated or committed.
 */
export async function runMutation(
  s: Session,
  opts: MutationOptions,
  apply: (editId: string) => Promise<string[]>,
): Promise<MutationOutcome> {
  const editId = await s.api.insertEdit();
  s.io.err(`edit ${editId} opened for ${s.packageName}`);
  let changes: string[];
  try {
    changes = await apply(editId);
  } catch (err) {
    await deleteQuietly(s, editId);
    throw err;
  }

  if (changes.length === 0) {
    s.io.out('No changes: live Play already matches. Nothing applied, nothing to validate or commit.');
    await deleteOrFail(s, editId);
    return 'no-changes';
  }

  s.io.out(`Changes (${changes.length}):`);
  for (const c of changes) s.io.out(`  ${c}`);

  let partial = false;
  try {
    await s.api.validateEdit(editId);
    s.io.out(`edits.validate: OK (${changes.length} change(s) accepted by Play)`);
  } catch (err) {
    if (opts.changesNotSentForReview && isReviewSendError(err)) {
      partial = true;
      s.io.out(
        'edits.validate: PARTIAL. This app needs changesNotSentForReview, which edits.validate cannot take, ' +
          'so Play stopped at the review-send check and did not check the content. Local checks passed and ' +
          'Play accepted every change call; anything else Play objects to will only show at --commit.',
      );
    } else {
      await deleteQuietly(s, editId);
      const hint = isReviewSendError(err)
        ? '\n  (this app needs "changesNotSentForReview": true in play.config.json, or --changes-not-sent-for-review)'
        : '';
      throw new PlayCliError(`edits.validate rejected the changes: ${describeError(err)}${hint}`);
    }
  }

  if (!opts.commit) {
    await deleteOrFail(s, editId);
    s.io.out(`VALIDATE-ONLY: edit ${editId} deleted, nothing committed. Re-run with --commit to apply.`);
    return partial ? 'validated-partial' : 'validated';
  }

  try {
    await s.api.commitEdit(editId, { changesNotSentForReview: opts.changesNotSentForReview });
  } catch (err) {
    await deleteQuietly(s, editId);
    throw new PlayCliError(
      `edits.commit failed (changesInReviewBehavior=${CHANGES_IN_REVIEW_BEHAVIOR}, ` +
        `changesNotSentForReview=${opts.changesNotSentForReview}): ${describeError(err)}`,
    );
  }
  s.io.out(
    `COMMITTED edit ${editId} (changesNotSentForReview=${opts.changesNotSentForReview}, ` +
      `changesInReviewBehavior=${CHANGES_IN_REVIEW_BEHAVIOR}).`,
  );
  return 'committed';
}

async function deleteOrFail(s: Session, editId: string): Promise<void> {
  try {
    await s.api.deleteEdit(editId);
  } catch (err) {
    throw new PlayCliError(`edit ${editId} could not be deleted: ${describeError(err)} (it was not committed and will expire)`);
  }
  s.io.err(`edit ${editId} deleted`);
}
