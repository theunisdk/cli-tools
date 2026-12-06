import { AscCliError, describeError } from './errors';
import type { IO } from './io';

export interface Change {
  describe: string;
  apply: () => Promise<void>;
}

export interface MutationOptions {
  commit: boolean;
}

export type Outcome = 'no-changes' | 'validated' | 'committed';

/**
 * Prints the plan, then applies it only with --commit. App Store Connect has no edit transaction:
 * changes are applied one by one, a failure stops the run and names what was and was not applied,
 * and `verify` re-reads App Store Connect afterwards and returns whatever still differs.
 */
export async function runPlan(
  io: IO,
  opts: MutationOptions,
  changes: Change[],
  verify?: () => Promise<string[]>,
): Promise<Outcome> {
  if (changes.length === 0) {
    io.out('No changes: live App Store Connect already matches. Nothing to apply.');
    return 'no-changes';
  }
  io.out(`Changes (${changes.length}):`);
  for (const c of changes) io.out(`  ${c.describe}`);
  if (!opts.commit) {
    io.out('VALIDATE-ONLY: nothing written to App Store Connect. Re-run with --commit to apply.');
    return 'validated';
  }
  for (const [i, c] of changes.entries()) {
    try {
      await c.apply();
    } catch (err) {
      const done = changes.slice(0, i).map((x) => `\n    ${x.describe}`).join('') || ' none';
      const left = changes.slice(i + 1).map((x) => `\n    ${x.describe}`).join('') || ' none';
      throw new AscCliError(
        `change ${i + 1}/${changes.length} failed: ${c.describe}: ${describeError(err)}\n` +
          `  applied before the failure:${done}\n  not applied:${left}\n` +
          '  the failing change may be partly applied; re-run to see what is left',
      );
    }
    io.out(`applied ${i + 1}/${changes.length}: ${c.describe}`);
  }
  if (verify) {
    let remaining: string[];
    try {
      remaining = await verify();
    } catch (err) {
      throw new AscCliError(
        `committed ${changes.length} change(s), but the re-read to verify them failed: ${describeError(err)}; run the command again to check`,
      );
    }
    if (remaining.length) {
      throw new AscCliError(
        `committed ${changes.length} change(s), but a re-read shows App Store Connect still differs:\n  - ${remaining.join('\n  - ')}`,
      );
    }
    io.out(`COMMITTED ${changes.length} change(s); a re-read confirms App Store Connect matches.`);
  } else {
    io.out(`COMMITTED ${changes.length} change(s).`);
  }
  return 'committed';
}
