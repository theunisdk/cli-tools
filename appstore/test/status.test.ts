import { describe, expect, it } from 'vitest';
import type { Version } from '../src/api';
import { status } from '../src/commands/status';
import { fakeWith, session, standardSeed } from './helpers/fixtures';

const [EDIT, LIVE] = standardSeed().versions as [Version, Version];

describe('status', () => {
  it('prints the app, the editable/live summary, and each version newest first with build, phased release and submissions', async () => {
    const fake = fakeWith({
      versions: [EDIT, { ...LIVE, phasedRelease: { id: 'pr-1', state: 'ACTIVE', currentDayNumber: 3, startDate: '2026-06-05T00:00:00Z' } }],
      submissions: [
        { id: 'sub-2', state: 'WAITING_FOR_REVIEW', submittedDate: '2026-12-02T10:00:00Z', versionId: 'ver-edit' },
        { id: 'sub-1', state: 'COMPLETE', submittedDate: '2026-06-02T00:00:00Z', versionId: 'ver-live' },
      ],
    });
    const s = session(fake);
    await status(s, { limit: 5 });
    expect(s.cap.out).toEqual([
      'editable version: 2.0.0; live version: 1.0.0',
      'version 2.0.0 [PREPARE_FOR_SUBMISSION] releaseType=AFTER_APPROVAL created 2026-12-01',
      '  build: none attached',
      '  phased release: none',
      '  review submission sub-2 [WAITING_FOR_REVIEW] submitted 2026-12-02',
      'version 1.0.0 [READY_FOR_DISTRIBUTION] releaseType=AFTER_APPROVAL created 2026-06-01',
      '  build 10 (VALID, uploaded ?)',
      '  phased release: ACTIVE day 3 started 2026-06-05',
      '  review submission sub-1 [COMPLETE] submitted 2026-06-02',
      'open review submissions:',
      '  sub-2 [WAITING_FOR_REVIEW] version 2.0.0 submitted 2026-12-02',
    ]);
    expect(s.cap.err).toEqual(['app: Example (com.example.app, ascAppId 1234567890, primary locale en-US)']);
    expect(fake.writes()).toEqual([]);
  });

  it('shows only the --limit newest versions', async () => {
    const s = session(fakeWith());
    await status(s, { limit: 1 });
    expect(s.cap.out.filter((l: string) => l.startsWith('version ')).length).toBe(1);
  });

  it('--limit trims the list, not the summary or the version names of open submissions', async () => {
    const fake = fakeWith({
      submissions: [{ id: 'sub-1', state: 'WAITING_FOR_REVIEW', submittedDate: '2026-12-02T10:00:00Z', versionId: 'ver-live' }],
    });
    const s = session(fake);
    await status(s, { limit: 1 });
    expect(s.cap.out).toEqual([
      'editable version: 2.0.0; live version: 1.0.0',
      'version 2.0.0 [PREPARE_FOR_SUBMISSION] releaseType=AFTER_APPROVAL created 2026-12-01',
      '  build: none attached',
      '  phased release: none',
      '  (1 older version not shown)',
      'open review submissions:',
      '  sub-1 [WAITING_FOR_REVIEW] version 1.0.0 submitted 2026-12-02',
    ]);
  });

  it('counts two editable versions even when --limit hides one', async () => {
    const fake = fakeWith({ versions: [EDIT, { ...EDIT, id: 'ver-x', versionString: '1.9.0', state: 'REJECTED', createdDate: '2026-11-01T00:00:00Z' }] });
    await expect(status(session(fake), { limit: 1 })).rejects.toThrow('more than one editable version');
  });

  it('shows an expired build with its upload date, a scheduled release date and a paused phased release', async () => {
    const fake = fakeWith({
      versions: [
        {
          ...EDIT,
          state: 'PENDING_DEVELOPER_RELEASE',
          releaseType: 'SCHEDULED',
          earliestReleaseDate: '2027-01-01T08:00:00Z',
          build: { id: 'b-11', version: '11', processingState: 'VALID', expired: true, uploadedDate: '2026-11-30T12:00:00Z' },
          phasedRelease: { id: 'pr-2', state: 'PAUSED', totalPauseDuration: 2 },
        },
      ],
    });
    const s = session(fake);
    await status(s, { limit: 5 });
    expect(s.cap.out).toEqual([
      'editable version: none; live version: none',
      'version 2.0.0 [PENDING_DEVELOPER_RELEASE] releaseType=SCHEDULED earliestReleaseDate=2027-01-01T08:00:00Z created 2026-12-01',
      '  build 11 (VALID, expired, uploaded 2026-11-30)',
      '  phased release: PAUSED paused 2d total',
      'open review submissions: none',
    ]);
  });

  it('says so when App Store Connect returns no versions, rather than printing an empty list', async () => {
    const fake = fakeWith({ versions: [] });
    const s = session(fake);
    await status(s, { limit: 5 });
    expect(s.cap.out).toEqual([
      'editable version: none; live version: none',
      '  (App Store Connect returned no iOS versions)',
      'open review submissions: none',
    ]);
  });

  it('a failing listVersions is an error, not "no versions"', async () => {
    const fake = fakeWith().failOn('listVersions', new Error('HTTP 500'));
    const s = session(fake);
    await expect(status(s, { limit: 5 })).rejects.toThrow('HTTP 500');
    expect(s.cap.out).toEqual([]);
  });

  it('a failing listReviewSubmissions is an error, not "open review submissions: none"', async () => {
    const fake = fakeWith().failOn('listReviewSubmissions', new Error('HTTP 503'));
    const s = session(fake);
    await expect(status(s, { limit: 5 })).rejects.toThrow('HTTP 503');
    expect(s.cap.out).toEqual([]);
  });

  it('lists only open submissions, naming an unknown version by id and a versionless one as such', async () => {
    const fake = fakeWith({
      submissions: [
        { id: 'sub-3', state: 'READY_FOR_REVIEW' },
        { id: 'sub-2', state: 'IN_REVIEW', submittedDate: '2026-12-03T00:00:00Z', versionId: 'ver-old' },
        { id: 'sub-1', state: 'COMPLETE', versionId: 'ver-live' },
      ],
    });
    const s = session(fake);
    await status(s, { limit: 5 });
    const open = s.cap.out.slice(s.cap.out.indexOf('open review submissions:'));
    expect(open).toEqual([
      'open review submissions:',
      '  sub-3 [READY_FOR_REVIEW] no version submitted ?',
      '  sub-2 [IN_REVIEW] version ver-old submitted 2026-12-03',
    ]);
  });

  it('fails when more than one version is editable', async () => {
    const fake = fakeWith({ versions: [EDIT, { ...EDIT, id: 'ver-x', versionString: '2.1.0', state: 'REJECTED' }] });
    await expect(status(session(fake), { limit: 5 })).rejects.toThrow(
      'more than one editable version: 2.0.0 [PREPARE_FOR_SUBMISSION], 2.1.0 [REJECTED]',
    );
  });

  it('a bundleId mismatch fails before listing versions', async () => {
    const fake = fakeWith();
    await expect(status(session(fake, { bundleId: 'com.other' }), { limit: 5 })).rejects.toThrow('not bundleId com.other from the config');
    expect(fake.methods()).toEqual(['getApp']);
  });
});
