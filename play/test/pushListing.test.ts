import { describe, expect, it } from 'vitest';
import { pushListing } from '../src/commands/pushListing';
import { FakePlay } from './helpers/fakePlay';
import { listingFiles, metadataDir, session } from './helpers/fixtures';

const opts = { commit: true, changesNotSentForReview: false };
const live = { language: 'en-US', title: 'T', shortDescription: 'S', fullDescription: 'F', video: 'https://youtu.be/x' };

describe('push-listing', () => {
  it('keeps the live video when video.txt is absent', async () => {
    const fake = new FakePlay({ listings: [live] });
    await pushListing(session(fake), metadataDir(listingFiles('en-US', { title: 'T2', short: 'S', full: 'F' })), opts);
    expect(fake.committed.listings.get('en-US')).toEqual({ ...live, title: 'T2' });
  });

  it('adds a locale that is not live yet', async () => {
    const fake = new FakePlay({ listings: [live] });
    const s = session(fake);
    await pushListing(s, metadataDir(listingFiles('de-DE', { title: 'DT', short: 'DS', full: 'DF' })), opts);
    expect(s.cap.out).toContain('  de-DE add title: "" -> "DT"');
    expect(fake.committed.listings.get('de-DE')?.title).toBe('DT');
  });

  it('notes a live locale without local files and leaves it alone', async () => {
    const fake = new FakePlay({ listings: [live, { ...live, language: 'fr-FR' }] });
    const s = session(fake);
    await pushListing(s, metadataDir(listingFiles('en-US', { title: 'T', short: 'S', full: 'F' })), opts);
    expect(s.cap.out.some((l) => l.startsWith('note: live locale fr-FR'))).toBe(true);
    expect(fake.methods()).not.toContain('updateListing');
  });

  it('an over-limit title fails before any API call', async () => {
    const fake = new FakePlay({ listings: [live] });
    const root = metadataDir(listingFiles('en-US', { title: 'x'.repeat(31), short: 'S', full: 'F' }));
    await expect(pushListing(session(fake), root, opts)).rejects.toThrow('store listing failed local checks');
    expect(fake.calls).toEqual([]);
  });

  it('listListings throwing fails the push and deletes the edit', async () => {
    const fake = new FakePlay({ listings: [live] }).failOn('listListings', new Error('500 backend'));
    const root = metadataDir(listingFiles('en-US', { title: 'T2', short: 'S', full: 'F' }));
    await expect(pushListing(session(fake), root, opts)).rejects.toThrow('500 backend');
    expect(fake.methods()).toEqual(['insertEdit', 'listListings', 'deleteEdit']);
  });
});

describe('push-listing: video', () => {
  it('an empty video.txt clears the live video', async () => {
    const fake = new FakePlay({ listings: [live] });
    const root = metadataDir({ ...listingFiles('en-US', { title: 'T', short: 'S', full: 'F' }), 'en-US/video.txt': '\n' });
    await pushListing(session(fake), root, opts);
    expect(fake.committed.listings.get('en-US')?.video).toBe('');
  });
});
