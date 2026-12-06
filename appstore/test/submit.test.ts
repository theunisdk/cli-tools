import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createAscApi, WRITE_METHODS } from '../src/api';
import { AscApiError, AscCliError } from '../src/errors';
import { AscHttp } from '../src/http';
import { submit, type SubmitOptions } from '../src/commands/submit';
import { FakeAsc, type FakeSeed, IPHONE_GROUP } from './helpers/fakeAsc';
import { appRepo, runCli, session, standardSeed } from './helpers/fixtures';

const NOW = Date.parse('2026-12-06T00:00:00Z');
const BUILD = { id: 'b-11', version: '11', processingState: 'VALID', expired: false, buildAudienceType: 'APP_STORE_ELIGIBLE' };

/** standardSeed plus what a submission needs: build 11 attached and one en-US screenshot. */
function ready(over: Partial<FakeSeed> = {}): FakeAsc {
  const fake = new FakeAsc(
    standardSeed({ placements: { 'vl-edit-en': [{ group: IPHONE_GROUP.id, image: { fileName: '01.png' } }] }, ...over }),
  );
  if (fake.versions.some((v) => v.id === 'ver-edit')) fake.version('2.0.0').build = { ...BUILD };
  return fake;
}

const commit: SubmitOptions = { commit: true, now: () => NOW };
const validate: SubmitOptions = { commit: false, now: () => NOW };

const writesSince = (fake: FakeAsc, from: number) =>
  fake.calls.slice(from).map((c) => c.method).filter((m) => (WRITE_METHODS as readonly string[]).includes(m));

describe('submit: happy path', () => {
  it('validate-only describes the submission and writes nothing', async () => {
    const fake = ready();
    const s = session(fake);
    expect(await submit(s, validate)).toBe('validated');
    expect(s.cap.out).toContain('  version 2.0.0: submit for App Review (new review submission, releaseType AFTER_APPROVAL)');
    expect(fake.writes()).toEqual([]);
  });

  it('commit: create, add item, submit -> WAITING_FOR_REVIEW, verified by re-read', async () => {
    const fake = ready();
    const s = session(fake);
    expect(await submit(s, commit)).toBe('committed');
    expect(fake.writes()).toEqual(['createReviewSubmission', 'addReviewSubmissionItem', 'submitReviewSubmission']);
    const sub = fake.submissions[0]!;
    expect(fake.callsTo('addReviewSubmissionItem')[0]!.args).toEqual([sub.id, 'ver-edit']);
    expect(sub.state).toBe('WAITING_FOR_REVIEW');
    expect(fake.version('2.0.0').state).toBe('WAITING_FOR_REVIEW');
    expect(fake.methods().at(-1)).toBe('getReviewSubmission');
    expect(s.cap.out.at(-1)).toBe('COMMITTED 1 change(s); a re-read confirms App Store Connect matches.');
  });

  it('full write order: updateVersion, createPhasedRelease, create, add, submit', async () => {
    const fake = ready();
    await submit(session(fake), { ...commit, releaseType: 'MANUAL', phased: true });
    expect(fake.writes()).toEqual([
      'updateVersion',
      'createPhasedRelease',
      'createReviewSubmission',
      'addReviewSubmissionItem',
      'submitReviewSubmission',
    ]);
    expect(fake.callsTo('updateVersion')[0]!.args).toEqual(['ver-edit', { releaseType: 'MANUAL' }]);
    expect(fake.version('2.0.0').releaseType).toBe('MANUAL');
    expect(fake.version('2.0.0').phasedRelease?.state).toBe('INACTIVE');
    expect(fake.submissions[0]!.state).toBe('WAITING_FOR_REVIEW');
  });

  it('--release-type equal to the current one writes no updateVersion', async () => {
    const fake = ready();
    await submit(session(fake), { ...commit, releaseType: 'AFTER_APPROVAL' });
    expect(fake.writes()).not.toContain('updateVersion');
  });

  it('SCHEDULED with a future --release-date sets both in one updateVersion', async () => {
    const fake = ready();
    await submit(session(fake), { ...commit, releaseType: 'SCHEDULED', releaseDate: '2027-01-01T08:00:00Z' });
    expect(fake.callsTo('updateVersion').map((c) => c.args)).toEqual([
      ['ver-edit', { releaseType: 'SCHEDULED', earliestReleaseDate: '2027-01-01T08:00:00.000Z' }],
    ]);
    expect(fake.version('2.0.0').earliestReleaseDate).toBe('2027-01-01T08:00:00.000Z');
  });

  it('an ok submit response that did not submit is an error', async () => {
    const fake = ready();
    fake.submitReviewSubmission = async (id: string) => ({ id, state: 'READY_FOR_REVIEW' });
    await expect(submit(session(fake), commit)).rejects.toThrow(/review submission sub-\d+ is READY_FOR_REVIEW after submitting/);
  });

  it('a submission that reads back as not submitted fails the verify', async () => {
    const fake = ready();
    fake.getReviewSubmission = async (id: string) => ({ id, state: 'UNRESOLVED_ISSUES' });
    await expect(submit(session(fake), commit)).rejects.toThrow(/still differs:\n  - review submission sub-\d+ is UNRESOLVED_ISSUES/);
  });
});

describe('submit: draft reuse', () => {
  it('reuses an empty READY_FOR_REVIEW draft: no createReviewSubmission', async () => {
    const fake = ready({ submissions: [{ id: 'sub-d', state: 'READY_FOR_REVIEW', items: [] }] });
    const s = session(fake);
    await submit(s, commit);
    expect(s.cap.out).toContain('  version 2.0.0: submit for App Review (draft review submission sub-d, releaseType AFTER_APPROVAL)');
    expect(fake.writes()).toEqual(['addReviewSubmissionItem', 'submitReviewSubmission']);
    expect(fake.callsTo('addReviewSubmissionItem')[0]!.args).toEqual(['sub-d', 'ver-edit']);
    expect(fake.submissions.find((x) => x.id === 'sub-d')!.state).toBe('WAITING_FOR_REVIEW');
  });

  it('a draft that already holds the version gets no duplicate item', async () => {
    const fake = ready({ submissions: [{ id: 'sub-d', state: 'READY_FOR_REVIEW', items: [{ id: 'it-1', versionId: 'ver-edit' }] }] });
    await submit(session(fake), commit);
    expect(fake.writes()).toEqual(['submitReviewSubmission']);
    expect(fake.items.get('sub-d')).toHaveLength(1);
  });

  it('a draft holding other items -> error, nothing written', async () => {
    const fake = ready({ submissions: [{ id: 'sub-d', state: 'READY_FOR_REVIEW', items: [{ id: 'it-x', versionId: 'ver-other' }] }] });
    await expect(submit(session(fake), commit)).rejects.toThrow('draft review submission sub-d holds other items (it-x)');
    expect(fake.writes()).toEqual([]);
  });

  it('two drafts -> error', async () => {
    const fake = ready({
      submissions: [
        { id: 'sub-1', state: 'READY_FOR_REVIEW' },
        { id: 'sub-2', state: 'READY_FOR_REVIEW' },
      ],
    });
    await expect(submit(session(fake), commit)).rejects.toThrow('more than one draft review submission: sub-1, sub-2');
  });

  it.each([
    ['WAITING_FOR_REVIEW', 'wait for the review, or cancel it in App Store Connect'],
    ['IN_REVIEW', 'wait for the review, or cancel it in App Store Connect'],
    ['CANCELING', 'App Store Connect is still settling it; re-run in a few minutes'],
  ])('an open %s submission -> error with advice for that state, nothing written', async (state, advice) => {
    const fake = ready({ submissions: [{ id: 'sub-w', state }] });
    await expect(submit(session(fake), commit)).rejects.toThrow(`a review submission is already open:\n  sub-w [${state}]: ${advice}`);
    expect(fake.writes()).toEqual([]);
  });

  it('a COMPLETE old submission is ignored', async () => {
    const fake = ready({ submissions: [{ id: 'sub-old', state: 'COMPLETE' }] });
    await submit(session(fake), commit);
    expect(fake.writes()).toEqual(['createReviewSubmission', 'addReviewSubmissionItem', 'submitReviewSubmission']);
  });

  it('a failed submissions listing is an error, not "no draft"', async () => {
    const fake = ready().failOn('listReviewSubmissions', new Error('HTTP 500'));
    await expect(submit(session(fake), commit)).rejects.toThrow('HTTP 500');
    expect(fake.writes()).toEqual([]);
  });

  it('addReviewSubmissionItem failing leaves the draft; the next run reuses it', async () => {
    const fake = ready().failOn('addReviewSubmissionItem', new Error('HTTP 409 STATE_ERROR'), 1);
    await expect(submit(session(fake), commit)).rejects.toThrow(
      /HTTP 409 STATE_ERROR\n  \(draft review submission sub-\d+ was left for the next run to reuse\)/,
    );
    const draft = fake.submissions[0]!;
    expect(draft.state).toBe('READY_FOR_REVIEW');
    expect(fake.items.get(draft.id)).toEqual([]);

    const from = fake.calls.length;
    await submit(session(fake), commit);
    expect(writesSince(fake, from)).toEqual(['addReviewSubmissionItem', 'submitReviewSubmission']);
    expect(fake.submissions).toHaveLength(1);
    expect(fake.submissions[0]!.state).toBe('WAITING_FOR_REVIEW');
  });

  it('submitReviewSubmission failing: the next run submits the same draft without a duplicate item', async () => {
    const fake = ready().failOn('submitReviewSubmission', new Error('HTTP 500'), 1);
    await expect(submit(session(fake), commit)).rejects.toThrow('HTTP 500');
    const from = fake.calls.length;
    await submit(session(fake), commit);
    expect(writesSince(fake, from)).toEqual(['submitReviewSubmission']);
    expect(fake.items.get(fake.submissions[0]!.id)).toHaveLength(1);
  });
});

describe('submit: resubmit after App Review rejects the version', () => {
  type Item = { id: string; state?: string; versionId?: string };
  const REJECTED_ITEM: Item = { id: 'it-1', state: 'REJECTED', versionId: 'ver-edit' };

  /** 2.0.0 REJECTED, with its UNRESOLVED_ISSUES submission sub-r holding `items`, plus any `others`. */
  function rejected(items: Item[] = [REJECTED_ITEM], others: NonNullable<FakeSeed['submissions']> = []): FakeAsc {
    const fake = ready({
      submissions: [{ id: 'sub-r', state: 'UNRESOLVED_ISSUES', versionId: 'ver-edit', submittedDate: '2026-12-01T00:00:00Z', items }, ...others],
    });
    fake.version('2.0.0').state = 'REJECTED';
    return fake;
  }

  const STATE_ERROR = (path: string) => new AscApiError('PATCH', path, 409, [{ code: 'STATE_ERROR', detail: 'refused' }]);
  const BAD_GATEWAY = (path: string) => new AscApiError('PATCH', path, 502, []);
  const TIMEOUT = (path: string) => new AscCliError(`PATCH ${path}: no response after 30s; it may or may not have been applied, so re-run to see what is left`);

  const errorOf = async (fake: FakeAsc, opts: SubmitOptions = commit) =>
    ((await submit(session(fake), opts).catch((e: Error) => e)) as Error).message;

  it('validate-only plans resolve then resubmit on the same submission, and writes nothing', async () => {
    const fake = rejected();
    const s = session(fake);
    expect(await submit(s, validate)).toBe('validated');
    expect(s.cap.out).toEqual([
      'Changes (2):',
      '  review submission sub-r [UNRESOLVED_ISSUES]: mark rejected item it-1 (version 2.0.0) resolved',
      '  version 2.0.0: resubmit review submission sub-r for App Review (releaseType AFTER_APPROVAL)',
      'VALIDATE-ONLY: nothing written to App Store Connect. Re-run with --commit to apply.',
    ]);
    expect(fake.writes()).toEqual([]);
  });

  it('commit: resolved: true on the item, then submitted: true on the same submission, verified by re-read', async () => {
    const fake = rejected();
    const s = session(fake);
    expect(await submit(s, commit)).toBe('committed');
    expect(fake.writes()).toEqual(['resolveReviewSubmissionItem', 'submitReviewSubmission']);
    expect(fake.callsTo('resolveReviewSubmissionItem')[0]!.args).toEqual(['it-1']);
    expect(fake.callsTo('submitReviewSubmission')[0]!.args).toEqual(['sub-r']);
    expect(fake.submissions).toHaveLength(1);
    expect(fake.submissions[0]!.state).toBe('WAITING_FOR_REVIEW');
    expect(fake.callsTo('getReviewSubmission').at(-1)!.args).toEqual(['sub-r']);
    expect(s.cap.out.at(-1)).toBe('COMMITTED 2 change(s); a re-read confirms App Store Connect matches.');
  });

  it('release type and phased release still apply first, as on a first submission', async () => {
    const fake = rejected();
    await submit(session(fake), { ...commit, releaseType: 'SCHEDULED', releaseDate: '2027-01-01T08:00:00Z', phased: true });
    expect(fake.writes()).toEqual(['updateVersion', 'createPhasedRelease', 'resolveReviewSubmissionItem', 'submitReviewSubmission']);
    expect(fake.version('2.0.0').releaseType).toBe('SCHEDULED');
    expect(fake.version('2.0.0').phasedRelease?.state).toBe('INACTIVE');
  });

  it('every REJECTED item is resolved, in order; an item already READY_FOR_REVIEW is left alone', async () => {
    const fake = rejected([REJECTED_ITEM, { id: 'it-2', state: 'READY_FOR_REVIEW', versionId: 'ver-edit' }, { id: 'it-3', state: 'REJECTED', versionId: 'ver-edit' }]);
    const s = session(fake);
    await submit(s, commit);
    expect(s.cap.out).toContain('  review submission sub-r [UNRESOLVED_ISSUES]: mark rejected items it-1, it-3 (version 2.0.0) resolved');
    expect(fake.callsTo('resolveReviewSubmissionItem').map((c) => c.args)).toEqual([['it-1'], ['it-3']]);
    expect(fake.submissions[0]!.state).toBe('WAITING_FOR_REVIEW');
  });

  it('items already resolved (READY_FOR_REVIEW): only the resubmit is planned, and the plan says so', async () => {
    const fake = rejected([{ ...REJECTED_ITEM, state: 'READY_FOR_REVIEW' }]);
    const s = session(fake);
    await submit(s, commit);
    expect(s.cap.out).toContain('  version 2.0.0: resubmit review submission sub-r for App Review (no REJECTED items left to resolve, releaseType AFTER_APPROVAL)');
    expect(fake.writes()).toEqual(['submitReviewSubmission']);
  });

  it('the state App Store Connect reports after each resolve is printed', async () => {
    const fake = rejected();
    const s = session(fake);
    await submit(s, commit);
    expect(s.cap.err).toContain('review submission item it-1: resolved: true accepted, state now READY_FOR_REVIEW');
  });

  it('--no-phased removes an INACTIVE phased release before resolving', async () => {
    const fake = rejected();
    fake.version('2.0.0').phasedRelease = { id: 'pr-1', state: 'INACTIVE' };
    await submit(session(fake), { ...commit, phased: false });
    expect(fake.writes()).toEqual(['deletePhasedRelease', 'resolveReviewSubmissionItem', 'submitReviewSubmission']);
  });

  it('a submission with no appStoreVersionForReview is judged by its items', async () => {
    const fake = rejected([{ id: 'it-9', state: 'REJECTED', versionId: 'ver-live' }]);
    delete fake.submissions[0]!.versionId;
    expect(await errorOf(fake)).toBe(
      'review submission sub-r [UNRESOLVED_ISSUES] holds items other than version 2.0.0: it-9 (version 1.0.0); answer App Review and resubmit in App Store Connect',
    );
    const ok = rejected();
    delete ok.submissions[0]!.versionId;
    expect(await submit(session(ok), commit)).toBe('committed');
  });

  it('--version naming the rejected version works the same', async () => {
    const fake = rejected();
    await submit(session(fake), { ...commit, version: '2.0.0' });
    expect(fake.writes()).toEqual(['resolveReviewSubmissionItem', 'submitReviewSubmission']);
  });

  describe('refusals: nothing written', () => {
    const refuses = async (fake: FakeAsc, message: string, opts: SubmitOptions = commit) => {
      expect(await errorOf(fake, opts)).toBe(message);
      expect(fake.writes()).toEqual([]);
    };
    const BY_HAND = 'answer App Review and resubmit in App Store Connect';

    it('an UNRESOLVED_ISSUES submission with no items', async () => {
      await refuses(rejected([]), `review submission sub-r [UNRESOLVED_ISSUES] lists no items, so the CLI cannot tell what App Review rejected: ${BY_HAND}`);
    });

    it('an item for another version', async () => {
      await refuses(
        rejected([REJECTED_ITEM, { id: 'it-9', state: 'REJECTED', versionId: 'ver-live' }]),
        `review submission sub-r [UNRESOLVED_ISSUES] holds items other than version 2.0.0: it-9 (version 1.0.0); ${BY_HAND}`,
      );
    });

    it('another kind of item (no App Store version)', async () => {
      await refuses(
        rejected([REJECTED_ITEM, { id: 'it-e', state: 'REJECTED' }]),
        `review submission sub-r [UNRESOLVED_ISSUES] holds items other than version 2.0.0: it-e (not an App Store version); ${BY_HAND}`,
      );
    });

    it('a submission whose appStoreVersionForReview is another version', async () => {
      const fake = rejected();
      fake.submissions[0]!.versionId = 'ver-live';
      await refuses(fake, `review submission sub-r [UNRESOLVED_ISSUES] is for version 1.0.0, not version 2.0.0: ${BY_HAND}`);
    });

    it.each([['ACCEPTED'], ['REMOVED'], [undefined]])('an item in state %s', async (state) => {
      await refuses(
        rejected([{ ...REJECTED_ITEM, state }]),
        `review submission sub-r [UNRESOLVED_ISSUES]: item it-1 is ${state ?? 'in no state'}; the CLI resubmits only REJECTED items: ${BY_HAND}`,
      );
    });

    it('two UNRESOLVED_ISSUES submissions', async () => {
      await refuses(
        rejected([REJECTED_ITEM], [{ id: 'sub-r2', state: 'UNRESOLVED_ISSUES', items: [] }]),
        `more than one review submission has UNRESOLVED_ISSUES: sub-r, sub-r2; the CLI cannot tell which to resubmit: ${BY_HAND}`,
      );
    });

    it('an UNRESOLVED_ISSUES submission and a draft', async () => {
      await refuses(
        rejected([REJECTED_ITEM], [{ id: 'sub-d', state: 'READY_FOR_REVIEW', items: [] }]),
        `review submission sub-r [UNRESOLVED_ISSUES] and draft review submission sub-d are both open; the CLI cannot tell which to submit: ${BY_HAND}`,
      );
    });

    it('an UNRESOLVED_ISSUES submission next to one in review', async () => {
      await refuses(
        rejected([REJECTED_ITEM], [{ id: 'sub-w', state: 'IN_REVIEW', items: [] }]),
        'a review submission is already open:\n' +
          '  sub-r [UNRESOLVED_ISSUES]: App Review found issues; resubmit it in App Store Connect, or, if it holds only the version being submitted, re-run once the other submission is no longer open\n' +
          '  sub-w [IN_REVIEW]: wait for the review, or cancel it in App Store Connect',
      );
    });

    it('a version that is not editable', async () => {
      const fake = rejected();
      fake.version('2.0.0').state = 'WAITING_FOR_REVIEW';
      await refuses(fake, 'version 2.0.0 is WAITING_FOR_REVIEW; only an editable version can be submitted', { ...commit, version: '2.0.0' });
    });

    it('preflight still runs on a rejected version', async () => {
      const fake = rejected();
      fake.versionLocs.get('ver-edit')![0]!.description = '';
      await refuses(fake, 'version 2.0.0 is not ready for review:\n  - en-US: description is empty');
    });

    it('a failed item listing is an error, not "no items"', async () => {
      const fake = rejected().failOn('listReviewSubmissionItems', new Error('HTTP 503'));
      await refuses(fake, 'HTTP 503');
    });
  });

  describe('partial failure under --commit says what was left and how to finish', () => {
    const FINISH = 're-run `appstore submit --commit` to finish, or resubmit it from App Review in App Store Connect';
    const NOT_RESUBMITTED = 'review submission sub-r was not resubmitted and should still be UNRESOLVED_ISSUES';

    it('the first resolve is refused: nothing resolved, submission not resubmitted', async () => {
      const fake = rejected().failOn('resolveReviewSubmissionItem', STATE_ERROR('/v1/reviewSubmissionItems/it-1'));
      const msg = await errorOf(fake);
      expect(msg).toContain('change 1/2 failed: review submission sub-r [UNRESOLVED_ISSUES]: mark rejected item it-1 (version 2.0.0) resolved: PATCH /v1/reviewSubmissionItems/it-1 -> HTTP 409');
      expect(msg).toContain(`(${NOT_RESUBMITTED}; it-1 was not marked resolved; ${FINISH})`);
      expect(msg).toContain('not applied:\n    version 2.0.0: resubmit review submission sub-r for App Review (releaseType AFTER_APPROVAL)');
      expect(fake.writes()).toEqual(['resolveReviewSubmissionItem']);
    });

    it('a resolve that times out may have applied, and says so', async () => {
      const fake = rejected().failOn('resolveReviewSubmissionItem', TIMEOUT('/v1/reviewSubmissionItems/it-1'));
      expect(await errorOf(fake)).toContain(`(${NOT_RESUBMITTED}; it-1 may or may not have been marked resolved; ${FINISH})`);
    });

    it('a resolve answered 502 may have applied, and says so', async () => {
      const fake = rejected().failOn('resolveReviewSubmissionItem', BAD_GATEWAY('/v1/reviewSubmissionItems/it-1'));
      const msg = await errorOf(fake);
      expect(msg).toContain('PATCH /v1/reviewSubmissionItems/it-1 -> HTTP 502');
      expect(msg).toContain(`(${NOT_RESUBMITTED}; it-1 may or may not have been marked resolved; ${FINISH})`);
    });

    it('the second resolve fails: names the item that was accepted and the one that was not', async () => {
      const fake = rejected([REJECTED_ITEM, { id: 'it-2', state: 'REJECTED', versionId: 'ver-edit' }]);
      const real = fake.resolveReviewSubmissionItem.bind(fake);
      fake.resolveReviewSubmissionItem = async (id: string) => {
        if (id === 'it-2') throw STATE_ERROR('/v1/reviewSubmissionItems/it-2');
        return real(id);
      };
      expect(await errorOf(fake)).toContain(
        `(${NOT_RESUBMITTED}; resolved: true was accepted for it-1 (App Store Connect reports it READY_FOR_REVIEW); it-2 was not marked resolved; ${FINISH})`,
      );
    });

    it('items resolved but the submit PATCH refused: says so, and a re-run finishes with the submit alone', async () => {
      const fake = rejected().failOn('submitReviewSubmission', STATE_ERROR('/v1/reviewSubmissions/sub-r'), 1);
      const msg = await errorOf(fake);
      expect(msg).toContain('change 2/2 failed: version 2.0.0: resubmit review submission sub-r for App Review (releaseType AFTER_APPROVAL): PATCH /v1/reviewSubmissions/sub-r -> HTTP 409');
      expect(msg).toContain(`(${NOT_RESUBMITTED}; resolved: true was accepted for it-1 (App Store Connect reports it READY_FOR_REVIEW); ${FINISH})`);
      expect(msg).toContain('applied before the failure:\n    review submission sub-r [UNRESOLVED_ISSUES]: mark rejected item it-1 (version 2.0.0) resolved');
      expect(fake.submissions[0]!.state).toBe('UNRESOLVED_ISSUES');

      const from = fake.calls.length;
      expect(await submit(session(fake), commit)).toBe('committed');
      expect(writesSince(fake, from)).toEqual(['submitReviewSubmission']);
      expect(fake.submissions[0]!.state).toBe('WAITING_FOR_REVIEW');
    });

    it('a submit PATCH that times out may have resubmitted: says to check status first', async () => {
      const fake = rejected().failOn('submitReviewSubmission', TIMEOUT('/v1/reviewSubmissions/sub-r'));
      const msg = await errorOf(fake);
      expect(msg).toContain('review submission sub-r may or may not have been resubmitted; check `appstore status` before re-running;');
      expect(msg).not.toContain('should still be UNRESOLVED_ISSUES');
    });

    it('a submit PATCH answered 502 may have resubmitted: says to check status first', async () => {
      const fake = rejected().failOn('submitReviewSubmission', BAD_GATEWAY('/v1/reviewSubmissions/sub-r'));
      const msg = await errorOf(fake);
      expect(msg).toContain('PATCH /v1/reviewSubmissions/sub-r -> HTTP 502');
      expect(msg).toContain('review submission sub-r may or may not have been resubmitted; check `appstore status` before re-running;');
      expect(msg).not.toContain('should still be UNRESOLVED_ISSUES');
    });

    it('a resolve that answers ok but leaves the item REJECTED: the refused submit reports the state App Store Connect gave', async () => {
      const fake = rejected();
      fake.ignoreResolve = true;
      const msg = await errorOf(fake);
      expect(msg).toContain('items it-1 are still REJECTED');
      expect(msg).toContain(`(${NOT_RESUBMITTED}; resolved: true was accepted for it-1 (App Store Connect reports it REJECTED); ${FINISH})`);
      expect(fake.submissions[0]!.state).toBe('UNRESOLVED_ISSUES');
    });

    describe('the outcome of a PATCH whose answer could not be used comes from its status', () => {
      const KEY = { keyId: 'KEYID123', issuerId: 'issuer-uuid', privateKey: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey };
      type Reply = (signal: AbortSignal) => Response | Promise<Response>;
      const stalledBody = (status: number): Reply => (signal) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              c.enqueue(new TextEncoder().encode('{"da'));
              signal.addEventListener('abort', () => c.error(signal.reason), { once: true });
            },
          }),
          { status },
        );
      const noBody: Reply = () => new Response(null, { status: 204 });
      const notJson: Reply = () => new Response('<html>', { status: 200 });
      const resetBody = (status: number): Reply => () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              c.error(new TypeError('terminated'));
            },
          }),
          { status },
        );
      const noAnswer: Reply = (signal) =>
        new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      const stateless: Reply = () => new Response(JSON.stringify({ data: { type: 'reviewSubmissions', id: 'sub-r', attributes: {} } }), { status: 200 });

      /** The error the real HTTP and API layers throw when App Store Connect answers the PATCH with `reply`. */
      async function realError(call: 'resolve' | 'submit', reply: Reply): Promise<unknown> {
        const http = new AscHttp(KEY, { readOnly: false, timeoutMs: 50 }, { fetch: async (_input, init) => reply(init!.signal!), sleep: async () => {}, now: () => NOW });
        const api = createAscApi(http, 'app-1');
        const pending = call === 'resolve' ? api.resolveReviewSubmissionItem('it-1') : api.submitReviewSubmission('sub-r');
        return pending.then(
          () => {
            throw new Error('expected the PATCH to fail');
          },
          (err: unknown) => err,
        );
      }

      const RESOLVED_UNREAD = 'resolved: true was accepted for it-1, but its result was not read';
      const ACCEPTED = 'resolved: true was accepted for it-1 (App Store Connect reports it READY_FOR_REVIEW); ';
      const RESUBMITTED_UNREAD = `submitted: true was accepted for review submission sub-r, but its result was not read; ${ACCEPTED}check \`appstore status\`: WAITING_FOR_REVIEW or IN_REVIEW means it was resubmitted; UNRESOLVED_ISSUES means re-run \`appstore submit --commit\``;
      const MAYBE_RESUBMITTED = 'review submission sub-r may or may not have been resubmitted; check `appstore status` before re-running';

      it.each([
        ['a 2xx whose body stalls was applied', stalledBody(200), 'HTTP 200, but the response body was not complete', RESOLVED_UNREAD],
        ['a 2xx with no body was applied', noBody, 'PATCH /v1/reviewSubmissionItems/it-1 returned no item', RESOLVED_UNREAD],
        ['a 2xx whose body is not JSON was applied', notJson, 'HTTP 200 with a body that is not JSON', RESOLVED_UNREAD],
        ['a 2xx whose body read fails was applied', resetBody(200), 'terminated', RESOLVED_UNREAD],
        ['a 4xx whose body stalls was not applied', stalledBody(409), 'HTTP 409, but the response body was not complete', 'it-1 was not marked resolved'],
        ['a 4xx whose body read fails was not applied', resetBody(409), 'terminated', 'it-1 was not marked resolved'],
        ['a 5xx whose body stalls may or may not have applied', stalledBody(502), 'HTTP 502, but the response body was not complete', 'it-1 may or may not have been marked resolved'],
        ['no answer at all may or may not have applied', noAnswer, 'no response after 0.05s', 'it-1 may or may not have been marked resolved'],
      ])('resolve: %s', async (_name, reply, cause, self) => {
        const fake = rejected().failOn('resolveReviewSubmissionItem', await realError('resolve', reply));
        const msg = await errorOf(fake);
        expect(msg).toContain(cause);
        expect(msg).toContain(`(${NOT_RESUBMITTED}; ${self}; ${FINISH})`);
        expect(fake.writes()).toEqual(['resolveReviewSubmissionItem']);
      });

      it.each([
        ['a 2xx whose body stalls was applied', stalledBody(200), 'HTTP 200, but the response body was not complete', RESUBMITTED_UNREAD],
        ['a 2xx with no body was applied', noBody, 'PATCH /v1/reviewSubmissions/sub-r returned no submission', RESUBMITTED_UNREAD],
        ['a 2xx whose body lacks a state was applied', stateless, 'App Store Connect returned no state for review submission sub-r', RESUBMITTED_UNREAD],
        ['a 2xx whose body is not JSON was applied', notJson, 'HTTP 200 with a body that is not JSON', RESUBMITTED_UNREAD],
        ['a 2xx whose body read fails was applied', resetBody(200), 'terminated', RESUBMITTED_UNREAD],
        ['a 4xx whose body stalls was not applied', stalledBody(409), 'HTTP 409, but the response body was not complete', `${NOT_RESUBMITTED}; ${ACCEPTED}${FINISH}`],
        ['a 4xx whose body read fails was not applied', resetBody(409), 'terminated', `${NOT_RESUBMITTED}; ${ACCEPTED}${FINISH}`],
        ['a 5xx whose body stalls may or may not have applied', stalledBody(502), 'HTTP 502, but the response body was not complete', `${MAYBE_RESUBMITTED}; ${ACCEPTED}${FINISH}`],
        ['no answer at all may or may not have applied', noAnswer, 'no response after 0.05s', `${MAYBE_RESUBMITTED}; ${ACCEPTED}${FINISH}`],
      ])('submit: %s', async (_name, reply, cause, state) => {
        const fake = rejected().failOn('submitReviewSubmission', await realError('submit', reply));
        const msg = await errorOf(fake);
        expect(msg).toContain(cause);
        expect(msg).toContain(`(${state})`);
      });

      it('submit: a 2xx it could not read does not tell the user to submit again', async () => {
        const msg = await errorOf(rejected().failOn('submitReviewSubmission', await realError('submit', noBody)));
        expect(msg).not.toContain(FINISH);
        expect(msg).not.toContain('may or may not');
        expect(msg).not.toContain('should still be UNRESOLVED_ISSUES');
      });
    });

    it('an ok submit response that did not resubmit is an error', async () => {
      const fake = rejected();
      fake.submitReviewSubmission = async (id: string) => ({ id, state: 'UNRESOLVED_ISSUES' });
      expect(await errorOf(fake)).toContain(
        'review submission sub-r is UNRESOLVED_ISSUES after resubmitting, expected WAITING_FOR_REVIEW\n' +
          '  (resolved: true was accepted for it-1 (App Store Connect reports it READY_FOR_REVIEW); re-run `appstore submit --commit` to retry, or resubmit it from App Review in App Store Connect)',
      );
    });
  });

  it('validate-only via CLI uses a read-only session and writes nothing', async () => {
    const fake = rejected();
    const { repo } = appRepo();
    const { code, requests, cap } = await runCli(['submit'], fake, repo);
    expect(code).toBe(0);
    expect(requests[0]?.readOnly).toBe(true);
    expect(cap.text()).toContain('resubmit review submission sub-r');
    expect(fake.writes()).toEqual([]);
  });
});

describe('submit: preflight', () => {
  it('lists every problem in one error and writes nothing', async () => {
    const fake = ready({ placements: {} });
    const v = fake.version('2.0.0');
    v.build = { ...BUILD, expired: true };
    Object.assign(fake.versionLocs.get('ver-edit')![0]!, { description: ' ', keywords: '', supportUrl: '', whatsNew: '' });
    fake.appInfos.find((i) => i.id === 'info-edit')!.categories.primaryCategory = '';
    Object.assign(fake.reviewDetails.get('rd-edit')!, { contactFirstName: '', contactEmail: ' ', demoAccountPassword: '' });
    const err = (await submit(session(fake), commit).catch((e: Error) => e)) as Error;
    expect(err.message).toBe(
      [
        'version 2.0.0 is not ready for review:',
        'build 11 has expired',
        'en-US: description is empty',
        'en-US: keywords are empty',
        'en-US: support URL is empty',
        'en-US: release notes (whatsNew) are empty',
        'en-US: no screenshots',
        'no primary category',
        'App Review information: contactFirstName is empty',
        'App Review information: contactEmail is empty',
        'App Review information: a demo account is required but its user name or password is empty',
      ].join('\n  - '),
    );
    expect(fake.writes()).toEqual([]);
  });

  it('no build attached', async () => {
    const fake = ready();
    delete fake.version('2.0.0').build;
    await expect(submit(session(fake), commit)).rejects.toThrow('version 2.0.0 has no build attached (appstore version 2.0.0 --build <n> --commit)');
    expect(fake.writes()).toEqual([]);
  });

  it('a FAILED screenshot placement', async () => {
    const fake = ready();
    fake.placements.get('vl-edit-en')![0]!.state = 'FAILED';
    await expect(submit(session(fake), commit)).rejects.toThrow(`en-US/${IPHONE_GROUP.id}: screenshot 01.png FAILED processing`);
    expect(fake.writes()).toEqual([]);
  });

  it('a failed placement listing is an error, not "no screenshots"', async () => {
    const fake = ready().failOn('listScreenshotPlacements', new Error('HTTP 503'));
    const err = (await submit(session(fake), commit).catch((e: Error) => e)) as Error;
    expect(err.message).toBe('HTTP 503');
  });

  it('no App Review detail', async () => {
    const fake = ready();
    delete fake.version('2.0.0').reviewDetailId;
    await expect(submit(session(fake), commit)).rejects.toThrow('version 2.0.0 has no App Review information');
    expect(fake.writes()).toEqual([]);
  });

  it('missing last name and phone', async () => {
    const fake = ready();
    Object.assign(fake.reviewDetails.get('rd-edit')!, { contactLastName: '', contactPhone: '' });
    await expect(submit(session(fake), commit)).rejects.toThrow(
      'App Review information: contactLastName is empty\n  - App Review information: contactPhone is empty',
    );
  });

  it('demo account not required: an empty password is fine', async () => {
    const fake = ready();
    Object.assign(fake.reviewDetails.get('rd-edit')!, { demoAccountRequired: false, demoAccountPassword: '' });
    expect(await submit(session(fake), commit)).toBe('committed');
  });

  it('empty whatsNew is fine for a first-ever version', async () => {
    const fake = ready({ versions: [standardSeed().versions![0]!] });
    fake.version('2.0.0').build = { ...BUILD };
    fake.versionLocs.get('ver-edit')![0]!.whatsNew = '';
    expect(await submit(session(fake), commit)).toBe('committed');
  });

  it('no localization for the primary locale', async () => {
    const fake = ready();
    fake.versionLocs.get('ver-edit')![0]!.locale = 'de-DE';
    await expect(submit(session(fake), commit)).rejects.toThrow('version 2.0.0 has no localization for the primary locale en-US');
  });

  it('empty app name', async () => {
    const fake = ready();
    fake.appInfoLocs.get('info-edit')![0]!.name = '';
    await expect(submit(session(fake), commit)).rejects.toThrow('en-US: app name is empty');
  });

  it('no editable version -> error', async () => {
    const fake = ready({ versions: [standardSeed().versions![1]!] });
    await expect(submit(session(fake), commit)).rejects.toThrow('no editable version');
    expect(fake.writes()).toEqual([]);
  });
});

describe('submit: release type and date', () => {
  it('SCHEDULED without --release-date -> error before any API call', async () => {
    const fake = ready();
    await expect(submit(session(fake), { ...commit, releaseType: 'SCHEDULED' })).rejects.toThrow(
      '--release-type SCHEDULED needs --release-date <ISO 8601>',
    );
    expect(fake.calls).toEqual([]);
  });

  it.each([undefined, 'MANUAL'] as const)('--release-date with release type %s -> error', async (releaseType) => {
    const fake = ready();
    await expect(submit(session(fake), { ...commit, releaseType, releaseDate: '2027-01-01T08:00:00Z' })).rejects.toThrow(
      '--release-date needs --release-type SCHEDULED',
    );
    expect(fake.calls).toEqual([]);
  });

  it('a past --release-date -> error', async () => {
    const fake = ready();
    await expect(submit(session(fake), { ...commit, releaseType: 'SCHEDULED', releaseDate: '2026-12-05T08:00:00Z' })).rejects.toThrow(
      '--release-date 2026-12-05T08:00:00Z is in the past',
    );
    expect(fake.calls).toEqual([]);
  });

  it.each(['2027-01-01', 'tomorrow', '2027-13-45T00:00:00Z'])('a non-ISO --release-date %j -> error', async (d) => {
    const fake = ready();
    await expect(submit(session(fake), { ...commit, releaseType: 'SCHEDULED', releaseDate: d })).rejects.toThrow(
      `--release-date "${d}": expected an ISO 8601 date-time`,
    );
    expect(fake.calls).toEqual([]);
  });
});

describe('submit: phased release', () => {
  it('--phased creates an INACTIVE phased release', async () => {
    const fake = ready();
    await submit(session(fake), { ...commit, phased: true });
    expect(fake.callsTo('createPhasedRelease')[0]!.args).toEqual(['ver-edit']);
    expect(fake.version('2.0.0').phasedRelease?.state).toBe('INACTIVE');
  });

  it('--phased when one exists writes no createPhasedRelease', async () => {
    const fake = ready();
    fake.version('2.0.0').phasedRelease = { id: 'pr-1', state: 'INACTIVE' };
    await submit(session(fake), { ...commit, phased: true });
    expect(fake.writes()).not.toContain('createPhasedRelease');
  });

  it('--no-phased deletes an INACTIVE phased release', async () => {
    const fake = ready();
    fake.version('2.0.0').phasedRelease = { id: 'pr-1', state: 'INACTIVE' };
    await submit(session(fake), { ...commit, phased: false });
    expect(fake.callsTo('deletePhasedRelease')[0]!.args).toEqual(['pr-1']);
    expect(fake.version('2.0.0').phasedRelease).toBeUndefined();
    expect(fake.writes()[0]).toBe('deletePhasedRelease');
  });

  it('--no-phased refuses a non-INACTIVE phased release, nothing written', async () => {
    const fake = ready();
    fake.version('2.0.0').phasedRelease = { id: 'pr-1', state: 'ACTIVE' };
    await expect(submit(session(fake), { ...commit, phased: false })).rejects.toThrow(
      'version 2.0.0: phased release is ACTIVE; it can only be removed while INACTIVE',
    );
    expect(fake.writes()).toEqual([]);
  });

  describe('CLI flag mapping', () => {
    const run = async (flags: string[], phased?: { id: string; state: string }) => {
      const fake = ready();
      if (phased) fake.version('2.0.0').phasedRelease = phased;
      const { repo } = appRepo();
      const r = await runCli(['submit', ...flags, '--commit'], fake, repo);
      return { fake, ...r };
    };

    it('--phased -> true (creates)', async () => {
      const { fake, code, requests } = await run(['--phased']);
      expect(code).toBe(0);
      expect(requests[0]?.readOnly).toBe(false);
      expect(fake.writes()).toEqual(['createPhasedRelease', 'createReviewSubmission', 'addReviewSubmissionItem', 'submitReviewSubmission']);
    });

    it('--no-phased -> false (deletes)', async () => {
      const { fake, code } = await run(['--no-phased'], { id: 'pr-1', state: 'INACTIVE' });
      expect(code).toBe(0);
      expect(fake.writes()[0]).toBe('deletePhasedRelease');
    });

    it('absent -> undefined (neither creates nor deletes)', async () => {
      const without = await run([]);
      expect(without.code).toBe(0);
      expect(without.fake.writes()).toEqual(['createReviewSubmission', 'addReviewSubmissionItem', 'submitReviewSubmission']);
      const withExisting = await run([], { id: 'pr-1', state: 'INACTIVE' });
      expect(withExisting.code).toBe(0);
      expect(withExisting.fake.writes()).not.toContain('deletePhasedRelease');
      expect(withExisting.fake.version('2.0.0').phasedRelease?.state).toBe('INACTIVE');
    });

    it('validate-only via CLI writes nothing and uses a read-only session', async () => {
      const fake = ready();
      const { repo } = appRepo();
      const { code, requests, cap } = await runCli(['submit', '--phased'], fake, repo);
      expect(code).toBe(0);
      expect(requests[0]?.readOnly).toBe(true);
      expect(cap.text()).toContain('VALIDATE-ONLY');
      expect(fake.writes()).toEqual([]);
    });
  });
});
