import { describe, expect, it } from 'vitest';
import { AscApiError } from '../src/errors';
import { FakeAsc } from './helpers/fakeAsc';
import { appRepo, fakeWith, matchingFiles, metadataDir, runCli, tempDir } from './helpers/fixtures';

const VALIDATE_BANNER = 'MODE: validate-only (no --commit)';
const COMMIT_BANNER = 'MODE: --commit (changes will be written to App Store Connect for app 1234567890)';

describe('main: exit codes and error prefixes', () => {
  it('--help returns 0 and prints usage', async () => {
    const { code, cap } = await runCli(['--help'], new FakeAsc(), tempDir());
    expect(code).toBe(0);
    expect(cap.text()).toContain('Usage: appstore');
  });

  it('an unknown command exits exactly 1 and calls nothing', async () => {
    const fake = new FakeAsc();
    const { code, cap, requests } = await runCli(['frobnicate'], fake, tempDir());
    expect(code).toBe(1);
    expect(cap.err.join('\n')).toContain("unknown command 'frobnicate'");
    expect(requests).toEqual([]);
    expect(fake.calls).toEqual([]);
  });

  it('--commit on a read-only command is a usage error, not a silent write', async () => {
    const fake = fakeWith();
    const { repo } = appRepo();
    const { code, cap } = await runCli(['pull', '--commit'], fake, repo);
    expect(code).toBe(1);
    expect(cap.err.join('\n')).toContain("unknown option '--commit'");
    expect(fake.calls).toEqual([]);
  });

  it('a CLI error exits 1 with the "appstore: error:" prefix', async () => {
    const { code, cap } = await runCli(['status'], new FakeAsc(), tempDir());
    expect(code).toBe(1);
    expect(cap.err.at(-1)).toMatch(/^appstore: error: no appstore\.config\.json found walking up from /);
  });

  it('an AscApiError exits 1 with the App Store Connect API prefix and its errors[]', async () => {
    const err = new AscApiError('GET', '/v1/apps/1234567890', 401, [{ code: 'NOT_AUTHORIZED', detail: 'Provide a properly configured token' }]);
    const fake = fakeWith().failOn('getApp', err);
    const { repo } = appRepo();
    const { code, cap } = await runCli(['status'], fake, repo);
    expect(code).toBe(1);
    expect(cap.err.at(-1)).toBe(
      'appstore: App Store Connect API error: GET /v1/apps/1234567890 -> HTTP 401: Provide a properly configured token [NOT_AUTHORIZED]',
    );
  });

  it('a non-API Error thrown by the client gets the plain error prefix', async () => {
    const fake = fakeWith().failOn('listVersions', new Error('socket hang up'));
    const { repo } = appRepo();
    const { code, cap } = await runCli(['status'], fake, repo);
    expect(code).toBe(1);
    expect(cap.err.at(-1)).toBe('appstore: error: socket hang up');
  });

  it('--limit out of range is a CLI error before any API call', async () => {
    const fake = fakeWith();
    const { repo } = appRepo();
    const { code, cap } = await runCli(['status', '--limit', '0'], fake, repo);
    expect(code).toBe(1);
    expect(cap.err.at(-1)).toBe('appstore: error: --limit 0: expected 1-200');
    expect(fake.calls).toEqual([]);
  });
});

describe('validate-only vs --commit', () => {
  const changed = () => ({ ...matchingFiles(), 'en-US/description.txt': 'New desc\n' });

  it('push-listing without --commit announces validate-only, opens a read-only client and writes nothing', async () => {
    const fake = fakeWith();
    const { repo } = appRepo({}, changed());
    const { code, cap, requests } = await runCli(['push-listing'], fake, repo);
    expect(code).toBe(0);
    expect(cap.err[0]).toBe(VALIDATE_BANNER);
    expect(requests).toEqual([{ appId: '1234567890', keySource: undefined, readOnly: true }]);
    expect(cap.out).toEqual([
      'Changes (1):',
      '  en-US version 2.0.0 update description: "Desc" -> "New desc"',
      'VALIDATE-ONLY: nothing written to App Store Connect. Re-run with --commit to apply.',
    ]);
    expect(fake.writes()).toEqual([]);
  });

  it('push-listing --commit announces the app, opens a writable client and writes', async () => {
    const fake = fakeWith();
    const { repo } = appRepo({}, changed());
    const { code, cap, requests } = await runCli(['push-listing', '--commit'], fake, repo);
    expect(code).toBe(0);
    expect(cap.err[0]).toBe(COMMIT_BANNER);
    expect(requests.map((r) => r.readOnly)).toEqual([false]);
    expect(fake.writes()).toEqual(['updateVersionLocalization']);
    expect(cap.out.at(-1)).toBe('COMMITTED 1 change(s); a re-read confirms App Store Connect matches.');
  });

  it('notes without --commit writes nothing', async () => {
    const fake = fakeWith();
    const { repo } = appRepo({}, { 'en-US/release_notes.txt': 'New fixes\n' });
    const { code, cap, requests } = await runCli(['notes'], fake, repo);
    expect(code).toBe(0);
    expect(cap.err[0]).toBe(VALIDATE_BANNER);
    expect(requests[0]?.readOnly).toBe(true);
    expect(fake.writes()).toEqual([]);
  });

  it('notes --commit writes', async () => {
    const fake = fakeWith();
    const { repo } = appRepo({}, { 'en-US/release_notes.txt': 'New fixes\n' });
    const { code, cap, requests } = await runCli(['notes', '--commit'], fake, repo);
    expect(code).toBe(0);
    expect(cap.err[0]).toBe(COMMIT_BANNER);
    expect(requests[0]?.readOnly).toBe(false);
    expect(fake.writes()).toEqual(['updateVersionLocalization']);
  });

  it('the MODE banner is printed even when the command then fails', async () => {
    const fake = fakeWith();
    const { repo } = appRepo({}, { ...matchingFiles(), 'en-US/name.txt': `${'x'.repeat(31)}\n` });
    const { code, cap } = await runCli(['push-listing', '--commit'], fake, repo);
    expect(code).toBe(1);
    expect(cap.err[0]).toBe(COMMIT_BANNER);
    expect(cap.err.at(-1)).toBe('appstore: error: store listing failed local checks:\n  - en-US: name is 31 chars (max 30)');
    expect(fake.calls).toEqual([]);
  });

  it('status and pull open a read-only client and print no MODE banner', async () => {
    for (const argv of [['status'], ['pull']]) {
      const fake = fakeWith();
      const { repo } = appRepo();
      const { code, cap, requests } = await runCli(argv, fake, repo);
      expect(code).toBe(0);
      expect(requests.map((r) => r.readOnly)).toEqual([true]);
      expect(cap.err.some((l) => l.startsWith('MODE:'))).toBe(false);
      expect(fake.writes()).toEqual([]);
    }
  });

  it('--key reaches the client factory as the key source', async () => {
    const { repo } = appRepo();
    const { requests } = await runCli(['--key', 'env:MY_KEY', 'status'], fakeWith(), repo);
    expect(requests[0]?.keySource).toBe('env:MY_KEY');
  });
});

describe('bundleId guard and ad-hoc mode', () => {
  it('a config bundleId that is not the app\'s fails right after getApp, before any other read', async () => {
    const fake = fakeWith();
    const { repo } = appRepo({ bundleId: 'com.other.app' }, matchingFiles());
    const { code, cap } = await runCli(['push-listing', '--commit'], fake, repo);
    expect(code).toBe(1);
    expect(cap.err.at(-1)).toBe(
      'appstore: error: ascAppId 1234567890 is Example (com.example.app), not bundleId com.other.app from the config',
    );
    expect(fake.methods()).toEqual(['getApp']);
  });

  it('the guard runs for status too', async () => {
    const fake = fakeWith();
    const { repo } = appRepo({ bundleId: 'com.other.app' });
    const { code } = await runCli(['status'], fake, repo);
    expect(code).toBe(1);
    expect(fake.methods()).toEqual(['getApp']);
  });

  it('ad-hoc --app fills defaultLocale from the app primaryLocale and skips the bundleId guard', async () => {
    const fake = fakeWith({ app: { bundleId: 'com.anything' } });
    const dir = metadataDir(matchingFiles());
    const { code, cap, requests } = await runCli(['--app', '1234567890', '--dir', dir, 'push-listing'], fake, tempDir());
    expect(code).toBe(0);
    expect(requests[0]?.appId).toBe('1234567890');
    expect(cap.err).toContain('app: Example (com.anything, ascAppId 1234567890, primary locale en-US)');
    expect(cap.out).toEqual(['No changes: live App Store Connect already matches. Nothing to apply.']);
  });

  it('ad-hoc defaultLocale is the app primaryLocale, so a missing folder for it is an error', async () => {
    const fake = fakeWith({ app: { primaryLocale: 'de-DE' } });
    const dir = metadataDir(matchingFiles());
    const { code, cap } = await runCli(['--app', '1234567890', '--dir', dir, 'push-listing'], fake, tempDir());
    expect(code).toBe(1);
    expect(cap.err.at(-1)).toBe(`appstore: error: no folder for defaultLocale de-DE in ${dir}`);
    expect(fake.writes()).toEqual([]);
  });

  it('a config for another app found walking up is set aside with a note', async () => {
    const { repo, root } = appRepo({ ascAppId: '999' });
    const { code, cap } = await runCli(['--app', '1234567890', 'status'], fakeWith(), repo);
    expect(code).toBe(0);
    expect(cap.err[0]).toBe(`note: ${root}/appstore.config.json is for another app; not used (ad-hoc mode)`);
  });

  it('push-listing in ad-hoc mode without --dir needs a metadata dir', async () => {
    const fake = fakeWith();
    const { code, cap } = await runCli(['--app', '1234567890', 'push-listing'], fake, tempDir());
    expect(code).toBe(1);
    expect(cap.err.at(-1)).toBe(
      'appstore: error: this command needs a metadata directory: pass --dir <path> or run inside an app repo',
    );
    expect(fake.writes()).toEqual([]);
  });
});
