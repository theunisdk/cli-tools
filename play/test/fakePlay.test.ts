import { describe, expect, it } from 'vitest';
import { FakePlay } from './helpers/fakePlay';

describe('FakePlay (test double sanity)', () => {
  it('keeps edit changes out of committed state until commitEdit', async () => {
    const fake = new FakePlay({ listings: [{ language: 'en-US', title: 'Old' }] });
    const id = await fake.insertEdit();
    await fake.updateListing(id, { language: 'en-US', title: 'New' });
    expect(fake.committed.listings.get('en-US')?.title).toBe('Old');
    await fake.commitEdit(id, { changesNotSentForReview: false });
    expect(fake.committed.listings.get('en-US')?.title).toBe('New');
  });

  it('discards edit changes on deleteEdit', async () => {
    const fake = new FakePlay({ listings: [{ language: 'en-US', title: 'Old' }] });
    const id = await fake.insertEdit();
    await fake.updateListing(id, { language: 'en-US', title: 'New' });
    await fake.deleteEdit(id);
    expect(fake.committed.listings.get('en-US')?.title).toBe('Old');
    expect(fake.openEdits()).toEqual([]);
  });

  it('updateTrack replaces the whole release list', async () => {
    const fake = new FakePlay({
      tracks: [
        {
          track: 'production',
          releases: [
            { versionCodes: ['10'], status: 'completed' },
            { versionCodes: ['11'], status: 'inProgress', userFraction: 0.1 },
          ],
        },
      ],
    });
    const id = await fake.insertEdit();
    const after = await fake.updateTrack(id, {
      track: 'production',
      releases: [{ versionCodes: ['11'], status: 'inProgress', userFraction: 0.5 }],
    });
    expect(after.releases).toEqual([{ versionCodes: ['11'], status: 'inProgress', userFraction: 0.5 }]);
  });

  it('records the call before throwing an injected failure', async () => {
    const boom = new Error('boom');
    const fake = new FakePlay().failOn('insertEdit', boom);
    await expect(fake.insertEdit()).rejects.toBe(boom);
    expect(fake.methods()).toEqual(['insertEdit']);
  });
});
