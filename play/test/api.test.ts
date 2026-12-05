import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: Record<string, unknown[]> = {};
const record = (name: string) =>
  vi.fn(async (params: unknown) => {
    (calls[name] ??= []).push(params);
    return { data: {} };
  });

vi.mock('@googleapis/androidpublisher', () => ({
  auth: { JWT: class {} },
  androidpublisher: () => ({
    edits: {
      commit: record('commit'),
      validate: record('validate'),
      insert: vi.fn(async () => ({ data: { id: 'E1' } })),
      delete: record('delete'),
    },
  }),
}));

const { createPlayApi } = await import('../src/api');
const sa = { type: 'service_account', client_email: 'a@b', private_key: 'k' };

describe('createPlayApi: the requests that reach androidpublisher', () => {
  beforeEach(() => {
    for (const k of Object.keys(calls)) delete calls[k];
  });

  it.each([false, true])('edits.commit carries ERROR_IF_IN_REVIEW and changesNotSentForReview=%s', async (flag) => {
    await createPlayApi('com.x', sa).commitEdit('E1', { changesNotSentForReview: flag });
    expect(calls.commit).toEqual([
      { packageName: 'com.x', editId: 'E1', changesNotSentForReview: flag, changesInReviewBehavior: 'ERROR_IF_IN_REVIEW' },
    ]);
  });

  it('edits.validate gets only packageName and editId (it rejects changesNotSentForReview)', async () => {
    await createPlayApi('com.x', sa).validateEdit('E1');
    expect(calls.validate).toEqual([{ packageName: 'com.x', editId: 'E1' }]);
  });

  it('insertEdit returns the edit id', async () => {
    expect(await createPlayApi('com.x', sa).insertEdit()).toBe('E1');
  });
});
