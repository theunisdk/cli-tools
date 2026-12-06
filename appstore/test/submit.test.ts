import { describe, expect, it } from 'vitest';
import { WRITE_METHODS } from '../src/api';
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
    ['UNRESOLVED_ISSUES', 'App Review found issues; answer them and resubmit in App Store Connect'],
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
