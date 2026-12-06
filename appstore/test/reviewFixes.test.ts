import { describe, expect, it } from 'vitest';
import { pushScreenshots } from '../src/commands/pushScreenshots';
import { release } from '../src/commands/release';
import { submit, type SubmitOptions } from '../src/commands/submit';
import { runPlan } from '../src/plan';
import { FakeAsc, IPAD_GROUP, IPHONE_GROUP } from './helpers/fakeAsc';
import { captureIO, metadataDir, session, standardSeed } from './helpers/fixtures';
import { jpeg } from './helpers/images';

const NOW = Date.parse('2026-12-06T00:00:00Z');
const validate: SubmitOptions = { commit: false, now: () => NOW };
const BUILD = { id: 'b-11', version: '11', processingState: 'VALID', expired: false };

function ready(group = IPHONE_GROUP.id): FakeAsc {
  const fake = new FakeAsc(standardSeed({ placements: { 'vl-edit-en': [{ group, image: { fileName: '01.png' } }] } }));
  fake.version('2.0.0').build = { ...BUILD };
  return fake;
}

describe('submit preflight', () => {
  it('screenshots only for iPad are not enough', async () => {
    await expect(submit(session(ready(IPAD_GROUP.id)), validate)).rejects.toThrow('en-US: no iPhone screenshots');
  });

  it('no app info localizations at all is a problem, not a pass', async () => {
    const fake = ready();
    fake.appInfoLocs.set('info-edit', []);
    await expect(submit(session(fake), validate)).rejects.toThrow('app info has no localization for the primary locale en-US');
  });

  it('an earlier version removed from sale still makes What\'s New required', async () => {
    const fake = ready();
    fake.version('1.0.0').state = 'DEVELOPER_REMOVED_FROM_SALE';
    fake.versionLocs.get('ver-edit')![0]!.whatsNew = '';
    await expect(submit(session(fake), validate)).rejects.toThrow("en-US: release notes (whatsNew) are empty");
  });

  it('a failed submit says the draft holding the version is left for reuse', async () => {
    const fake = ready().failOn('submitReviewSubmission', new Error('409 conflict'));
    await expect(submit(session(fake), { ...validate, commit: true })).rejects.toThrow(
      /409 conflict\n {2}\(draft review submission sub-\d+ holds version 2\.0\.0 and was left for the next run to reuse\)/,
    );
  });
});

describe('release complete', () => {
  it('re-running after the rollout completed reports No changes', async () => {
    const fake = new FakeAsc(standardSeed());
    fake.version('1.0.0').phasedRelease = { id: 'pr-1', state: 'COMPLETE' };
    const s = session(fake);
    expect(await release(s, 'complete', { commit: true })).toBe('no-changes');
    expect(fake.writes()).toEqual([]);
  });
});

describe('runPlan verify', () => {
  it('a re-read that throws after a commit says the changes were committed but not verified', async () => {
    const cap = captureIO();
    await expect(
      runPlan(cap.io, { commit: true }, [{ describe: 'x', apply: async () => {} }], async () => {
        throw new Error('503 backend');
      }),
    ).rejects.toThrow('committed 1 change(s), but the re-read to verify them failed: 503 backend');
  });
});

describe('push-screenshots image states', () => {
  const files = { [`screenshots/en-US/${IPHONE_GROUP.id}/01.jpg`]: jpeg({ width: 1290, height: 2796, tag: 'a' }) };
  const opts = { commit: true, sleep: async () => {}, pollMs: 1 };

  it('a REJECTED image fails the run before any placement is created', async () => {
    const fake = new FakeAsc(standardSeed());
    fake.processedState = 'REJECTED';
    await expect(pushScreenshots(session(fake), metadataDir(files), opts)).rejects.toThrow(/could not process image img-\d+ \(REJECTED\)/);
    expect(fake.callsTo('createScreenshotPlacement')).toEqual([]);
  });

  it('an unknown state is waited on, not treated as processed', async () => {
    const fake = new FakeAsc(standardSeed());
    fake.processedState = 'SOMETHING_NEW';
    await expect(pushScreenshots(session(fake), metadataDir(files), { ...opts, timeoutMs: 3 })).rejects.toThrow(
      /image img-\d+ still SOMETHING_NEW after 0s/,
    );
    expect(fake.callsTo('createScreenshotPlacement')).toEqual([]);
  });
});

describe('pull', () => {
  it('names a local locale folder that is not live instead of silently keeping it', async () => {
    const { pull } = await import('../src/commands/pull');
    const root = metadataDir({ 'de-DE/name.txt': 'Beispiel\n' });
    const s = session(new FakeAsc(standardSeed()));
    await pull(s, root, {});
    expect(s.cap.err).toContain('note: local locale de-DE/ is not live on version 2.0.0; left in place (push-listing would add it)');
  });
});
