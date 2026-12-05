import { describe, expect, it } from 'vitest';
import { CHANGES_IN_REVIEW_BEHAVIOR } from '../src/api';
import { pushListing } from '../src/commands/pushListing';
import { runMutation, withReadEdit } from '../src/edit';
import { FakePlay } from './helpers/fakePlay';
import { appRepo, listingFiles, metadataDir, PKG, runCli, session } from './helpers/fixtures';

const REVIEW_SEND = 'Changes cannot be sent for review automatically. Please set changesNotSentForReview=true';

const live = { language: 'en-US', title: 'Old title', shortDescription: 'Short', fullDescription: 'Full' };
const local = listingFiles('en-US', { title: 'New title', short: 'Short', full: 'Full' });

const fakeWithLive = () => new FakePlay({ listings: [live] });

describe('runMutation: validate-only (default)', () => {
  it('runs insert -> apply -> validate -> delete and never commits', async () => {
    const fake = fakeWithLive();
    await pushListing(session(fake), metadataDir(local), { commit: false, changesNotSentForReview: false });
    expect(fake.methods()).toEqual(['insertEdit', 'listListings', 'updateListing', 'validateEdit', 'deleteEdit']);
  });

  it('returns outcome "validated"', async () => {
    const outcome = await pushListing(session(fakeWithLive()), metadataDir(local), {
      commit: false,
      changesNotSentForReview: false,
    });
    expect(outcome).toBe('validated');
  });

  it('prints VALIDATE-ONLY with the edit id', async () => {
    const s = session(fakeWithLive());
    await pushListing(s, metadataDir(local), { commit: false, changesNotSentForReview: false });
    expect(s.cap.out.some((l) => l.includes('VALIDATE-ONLY') && l.includes('edit-1'))).toBe(true);
  });

  it('leaves live Play unchanged', async () => {
    const fake = fakeWithLive();
    await pushListing(session(fake), metadataDir(local), { commit: false, changesNotSentForReview: false });
    expect(fake.committed.listings.get('en-US')?.title).toBe('Old title');
    expect(fake.openEdits()).toEqual([]);
  });
});

describe('runMutation: --commit', () => {
  it('uses ERROR_IF_IN_REVIEW as the changesInReviewBehavior constant', () => {
    expect(CHANGES_IN_REVIEW_BEHAVIOR).toBe('ERROR_IF_IN_REVIEW');
  });

  it('validates, then commits; no delete', async () => {
    const fake = fakeWithLive();
    const outcome = await pushListing(session(fake), metadataDir(local), { commit: true, changesNotSentForReview: false });
    expect(outcome).toBe('committed');
    expect(fake.methods()).toEqual(['insertEdit', 'listListings', 'updateListing', 'validateEdit', 'commitEdit']);
    expect(fake.committed.listings.get('en-US')?.title).toBe('New title');
  });

  it.each([false, true])('passes changesNotSentForReview=%s from play.config.json to commitEdit', async (flag) => {
    const fake = fakeWithLive();
    const { repo } = appRepo({ changesNotSentForReview: flag }, local);
    const { code, cap } = await runCli(['push-listing', '--commit'], fake, repo);
    expect(code).toBe(0);
    expect(fake.callsTo('commitEdit')[0]?.args).toEqual(['edit-1', { changesNotSentForReview: flag }]);
    expect(cap.text()).toContain(`changesInReviewBehavior=${CHANGES_IN_REVIEW_BEHAVIOR}`);
  });

  it('--changes-not-sent-for-review overrides a false config value', async () => {
    const fake = fakeWithLive();
    const { repo } = appRepo({ changesNotSentForReview: false }, local);
    await runCli(['--changes-not-sent-for-review', 'push-listing', '--commit'], fake, repo);
    expect(fake.callsTo('commitEdit')[0]?.args[1]).toEqual({ changesNotSentForReview: true });
  });

  it('a failing commit exits 1 and deletes the edit', async () => {
    const fake = fakeWithLive().failOn('commitEdit', new Error('commit exploded'));
    const { repo } = appRepo({}, local);
    const { code, cap } = await runCli(['push-listing', '--commit'], fake, repo);
    expect(code).toBe(1);
    expect(cap.text()).toContain('commit exploded');
    expect(fake.methods().at(-1)).toBe('deleteEdit');
  });
});

describe('runMutation: no changes', () => {
  const same = listingFiles('en-US', { title: 'Old title', short: 'Short', full: 'Full' });

  it('prints "No changes" and returns outcome no-changes', async () => {
    const s = session(fakeWithLive());
    const outcome = await pushListing(s, metadataDir(same), { commit: true, changesNotSentForReview: false });
    expect(outcome).toBe('no-changes');
    expect(outcome).not.toBe('validated');
    expect(s.cap.out.some((l) => l.startsWith('No changes'))).toBe(true);
    expect(s.cap.text()).not.toContain('VALIDATE-ONLY');
  });

  it('never validates or commits, and deletes the edit', async () => {
    const fake = fakeWithLive();
    await pushListing(session(fake), metadataDir(same), { commit: true, changesNotSentForReview: false });
    expect(fake.methods()).toEqual(['insertEdit', 'listListings', 'deleteEdit']);
  });

  it('exits 0 through the CLI', async () => {
    const { repo } = appRepo({}, same);
    const { code, cap } = await runCli(['push-listing', '--commit'], fakeWithLive(), repo);
    expect(code).toBe(0);
    expect(cap.out.some((l) => l.startsWith('No changes'))).toBe(true);
  });
});

describe('runMutation: partial validation', () => {
  it('changesNotSentForReview=true + review-send error -> validated-partial', async () => {
    const fake = fakeWithLive().failOn('validateEdit', new Error(REVIEW_SEND));
    const s = session(fake);
    const outcome = await pushListing(s, metadataDir(local), { commit: false, changesNotSentForReview: true });
    expect(outcome).toBe('validated-partial');
    expect(s.cap.text()).toContain('PARTIAL');
  });

  it('changesNotSentForReview=true + review-send error exits 0 through the CLI', async () => {
    const fake = fakeWithLive().failOn('validateEdit', new Error(REVIEW_SEND));
    const { repo } = appRepo({ changesNotSentForReview: true }, local);
    const { code, cap } = await runCli(['push-listing'], fake, repo);
    expect(code).toBe(0);
    expect(cap.text()).toContain('PARTIAL');
    expect(fake.methods().at(-1)).toBe('deleteEdit');
  });

  it('reads the review-send message from a googleapis-style response body', async () => {
    const err = Object.assign(new Error('Request failed'), {
      response: { data: { error: { message: REVIEW_SEND, status: 'FAILED_PRECONDITION' } } },
    });
    const fake = fakeWithLive().failOn('validateEdit', err);
    const outcome = await pushListing(session(fake), metadataDir(local), { commit: false, changesNotSentForReview: true });
    expect(outcome).toBe('validated-partial');
  });

  it('a partial validation still commits with --commit', async () => {
    const fake = fakeWithLive().failOn('validateEdit', new Error(REVIEW_SEND));
    const outcome = await pushListing(session(fake), metadataDir(local), { commit: true, changesNotSentForReview: true });
    expect(outcome).toBe('committed');
    expect(fake.callsTo('commitEdit')[0]?.args[1]).toEqual({ changesNotSentForReview: true });
  });

  it('changesNotSentForReview=false + review-send error exits 1 with the play.config.json hint', async () => {
    const fake = fakeWithLive().failOn('validateEdit', new Error(REVIEW_SEND));
    const { repo } = appRepo({ changesNotSentForReview: false }, local);
    const { code, cap } = await runCli(['push-listing'], fake, repo);
    expect(code).toBe(1);
    expect(cap.text()).toContain('"changesNotSentForReview": true in play.config.json');
    expect(fake.methods()).not.toContain('commitEdit');
  });

  it('any other validate error exits 1 and deletes the edit', async () => {
    const fake = fakeWithLive().failOn('validateEdit', new Error('APK not found'));
    const { repo } = appRepo({ changesNotSentForReview: true }, local);
    const { code, cap } = await runCli(['push-listing', '--commit'], fake, repo);
    expect(code).toBe(1);
    expect(cap.text()).toContain('edits.validate rejected the changes: APK not found');
    expect(cap.text()).not.toContain('play.config.json');
    expect(fake.methods().slice(-2)).toEqual(['validateEdit', 'deleteEdit']);
    expect(fake.methods()).not.toContain('commitEdit');
  });
});

describe('runMutation: edit cleanup failures', () => {
  it('a deleteEdit failure after a validate-only run exits 1', async () => {
    const fake = fakeWithLive().failOn('deleteEdit', new Error('delete refused'));
    const { repo } = appRepo({}, local);
    const { code, cap } = await runCli(['push-listing'], fake, repo);
    expect(code).toBe(1);
    expect(cap.text()).toContain('could not be deleted: delete refused');
    expect(cap.text()).not.toContain('VALIDATE-ONLY');
  });

  it('a deleteEdit failure after a no-changes run exits 1', async () => {
    const fake = fakeWithLive().failOn('deleteEdit', new Error('delete refused'));
    const s = session(fake);
    await expect(
      runMutation(s, { commit: false, changesNotSentForReview: false }, async () => []),
    ).rejects.toThrow(/could not be deleted/);
  });

  it('an apply error deletes the edit and rethrows the original error', async () => {
    const fake = new FakePlay();
    const err = new Error('apply failed');
    await expect(
      runMutation(session(fake), { commit: false, changesNotSentForReview: false }, async () => {
        throw err;
      }),
    ).rejects.toBe(err);
    expect(fake.methods()).toEqual(['insertEdit', 'deleteEdit']);
  });

  it('withReadEdit fails when the read edit cannot be deleted', async () => {
    const fake = new FakePlay().failOn('deleteEdit', new Error('nope'));
    await expect(withReadEdit(session(fake), async () => 42)).rejects.toThrow(/could not be deleted: nope/);
  });

  it('uses the package name in the opened-edit line', async () => {
    const s = session(fakeWithLive());
    await pushListing(s, metadataDir(local), { commit: false, changesNotSentForReview: false });
    expect(s.cap.err).toContain(`edit edit-1 opened for ${PKG}`);
  });
});
