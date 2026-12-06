import { describe, expect, it } from 'vitest';
import type { Version } from '../src/api';
import { noSuchVersion } from '../src/session';

const version = (n: number): Version => ({ id: `ver-${n}`, versionString: `1.${n}.0`, platform: 'IOS', state: 'READY_FOR_DISTRIBUTION', copyright: '' });

describe('noSuchVersion', () => {
  it('names every version when there are few', () => {
    expect(noSuchVersion('9.9.9', [version(2), version(1)]).message).toBe("no version 9.9.9 among the app's 2 iOS versions (1.2.0, 1.1.0)");
  });

  it('names only the 10 newest and counts the rest', () => {
    const many = Array.from({ length: 25 }, (_, i) => version(25 - i));
    expect(noSuchVersion('9.9.9', many).message).toBe(
      "no version 9.9.9 among the app's 25 iOS versions (1.25.0, 1.24.0, 1.23.0, 1.22.0, 1.21.0, 1.20.0, 1.19.0, 1.18.0, 1.17.0, 1.16.0, and 15 older)",
    );
  });

  it('says so when the app has no versions', () => {
    expect(noSuchVersion('9.9.9', []).message).toBe('no version 9.9.9: App Store Connect returned no iOS versions');
  });
});
