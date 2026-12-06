import { describe, expect, it } from 'vitest';
import { appRepo, fakeWith, matchingFiles, runCli } from './helpers/fixtures';

describe('smoke', () => {
  it('push-listing of matching metadata reports No changes and writes nothing', async () => {
    const fake = fakeWith();
    const { repo } = appRepo({}, matchingFiles());
    const { code, cap, requests } = await runCli(['push-listing'], fake, repo);
    expect(cap.text()).toContain('No changes');
    expect(code).toBe(0);
    expect(fake.writes()).toEqual([]);
    expect(requests[0]?.readOnly).toBe(true);
  });
});
