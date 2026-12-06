import { describe, expect, it } from 'vitest';
import { type Change, runPlan } from '../src/plan';
import { captureIO } from './helpers/fixtures';

function changes(names: string[], failAt?: string): { list: Change[]; applied: string[] } {
  const applied: string[] = [];
  const list = names.map((n) => ({
    describe: n,
    apply: async () => {
      if (n === failAt) throw new Error(`boom in ${n}`);
      applied.push(n);
    },
  }));
  return { list, applied };
}

describe('runPlan', () => {
  it('no changes -> "No changes" line, no apply, no verify', async () => {
    const cap = captureIO();
    let verified = false;
    const outcome = await runPlan(cap.io, { commit: true }, [], async () => {
      verified = true;
      return [];
    });
    expect(outcome).toBe('no-changes');
    expect(cap.out).toEqual(['No changes: live App Store Connect already matches. Nothing to apply.']);
    expect(verified).toBe(false);
  });

  it('validate-only prints the changes and VALIDATE-ONLY, applies and verifies nothing', async () => {
    const cap = captureIO();
    const { list, applied } = changes(['A', 'B']);
    let verified = false;
    const outcome = await runPlan(cap.io, { commit: false }, list, async () => {
      verified = true;
      return [];
    });
    expect(outcome).toBe('validated');
    expect(cap.out).toEqual([
      'Changes (2):',
      '  A',
      '  B',
      'VALIDATE-ONLY: nothing written to App Store Connect. Re-run with --commit to apply.',
    ]);
    expect(applied).toEqual([]);
    expect(verified).toBe(false);
  });

  it('commit applies in order, then verify [] -> COMMITTED with re-read', async () => {
    const cap = captureIO();
    const { list, applied } = changes(['A', 'B', 'C']);
    const outcome = await runPlan(cap.io, { commit: true }, list, async () => {
      expect(applied).toEqual(['A', 'B', 'C']);
      return [];
    });
    expect(outcome).toBe('committed');
    expect(applied).toEqual(['A', 'B', 'C']);
    expect(cap.out.slice(4)).toEqual([
      'applied 1/3: A',
      'applied 2/3: B',
      'applied 3/3: C',
      'COMMITTED 3 change(s); a re-read confirms App Store Connect matches.',
    ]);
  });

  it('commit without verify -> plain COMMITTED line', async () => {
    const cap = captureIO();
    const { list } = changes(['A']);
    await runPlan(cap.io, { commit: true }, list);
    expect(cap.out.at(-1)).toBe('COMMITTED 1 change(s).');
  });

  it('a failure at change k names what was applied before and what was not applied', async () => {
    const cap = captureIO();
    const { list, applied } = changes(['A', 'B', 'C'], 'B');
    await expect(runPlan(cap.io, { commit: true }, list)).rejects.toThrow(
      'change 2/3 failed: B: boom in B\n  applied before the failure:\n    A\n  not applied:\n    C',
    );
    expect(applied).toEqual(['A']);
    expect(cap.out).not.toContain('applied 2/3: B');
  });

  it('a failure at the first change says none applied; at the last, none left', async () => {
    const first = changes(['A', 'B'], 'A');
    await expect(runPlan(captureIO().io, { commit: true }, first.list)).rejects.toThrow(
      'change 1/2 failed: A: boom in A\n  applied before the failure: none\n  not applied:\n    B',
    );
    const last = changes(['A', 'B'], 'B');
    await expect(runPlan(captureIO().io, { commit: true }, last.list)).rejects.toThrow(
      'change 2/2 failed: B: boom in B\n  applied before the failure:\n    A\n  not applied: none',
    );
  });

  it('a failed change stops the run: verify is not called', async () => {
    let verified = false;
    const { list } = changes(['A'], 'A');
    await expect(
      runPlan(captureIO().io, { commit: true }, list, async () => {
        verified = true;
        return [];
      }),
    ).rejects.toThrow('change 1/1 failed');
    expect(verified).toBe(false);
  });

  it('verify returning leftovers -> error "still differs" listing each, no COMMITTED line', async () => {
    const cap = captureIO();
    const { list } = changes(['A', 'B']);
    await expect(runPlan(cap.io, { commit: true }, list, async () => ['x is 1', 'y is 2'])).rejects.toThrow(
      'committed 2 change(s), but a re-read shows App Store Connect still differs:\n  - x is 1\n  - y is 2',
    );
    expect(cap.out.some((l) => l.startsWith('COMMITTED'))).toBe(false);
  });

  it('verify that throws (a failed re-read) is not mistaken for [] (matches)', async () => {
    const cap = captureIO();
    const { list } = changes(['A']);
    await expect(
      runPlan(cap.io, { commit: true }, list, async () => {
        throw new Error('re-read HTTP 500');
      }),
    ).rejects.toThrow('re-read HTTP 500');
    expect(cap.out).toContain('applied 1/1: A');
    expect(cap.out.some((l) => l.startsWith('COMMITTED'))).toBe(false);
  });
});
