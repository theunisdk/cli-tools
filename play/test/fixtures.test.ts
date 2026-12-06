import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { probePermissionsIgnored, type ProbeFs } from './helpers/fixtures';

const errno = (code: string) => Object.assign(new Error(code), { code });

/** A probe fs whose chmod and readdir run the given handlers, recording the probe dir. */
function probeFs(handlers: { chmod?: (mode: number) => void; readdir?: () => void }) {
  const seen: { dir?: string } = {};
  const fs: ProbeFs = {
    chmodSync: (path, mode) => {
      seen.dir = path;
      handlers.chmod?.(mode);
    },
    readdirSync: () => handlers.readdir?.(),
  };
  return { fs, seen };
}

describe('probePermissionsIgnored', () => {
  it('EACCES from readdir means permissions are enforced', () => {
    const { fs, seen } = probeFs({ readdir: () => { throw errno('EACCES'); } });
    expect(probePermissionsIgnored(fs)).toBe(false);
    expect(existsSync(seen.dir!)).toBe(false);
  });

  it('a readable mode-0 dir means permissions are ignored', () => {
    const { fs, seen } = probeFs({});
    expect(probePermissionsIgnored(fs)).toBe(true);
    expect(existsSync(seen.dir!)).toBe(false);
  });

  it('a filesystem that refuses chmod is "ignored", not an import failure, and the probe dir is removed', () => {
    const { fs, seen } = probeFs({ chmod: () => { throw errno('EPERM'); } });
    expect(probePermissionsIgnored(fs)).toBe(true);
    expect(existsSync(seen.dir!)).toBe(false);
  });

  it('any other failure throws instead of skipping the permission tests, and the probe dir is removed', () => {
    const viaReaddir = probeFs({ readdir: () => { throw errno('EIO'); } });
    expect(() => probePermissionsIgnored(viaReaddir.fs)).toThrow('EIO');
    expect(existsSync(viaReaddir.seen.dir!)).toBe(false);
    const viaChmod = probeFs({ chmod: () => { throw errno('ENOENT'); } });
    expect(() => probePermissionsIgnored(viaChmod.fs)).toThrow('ENOENT');
    expect(existsSync(viaChmod.seen.dir!)).toBe(false);
  });

  it('a failing restore after EACCES still returns and removes the probe dir', () => {
    const { fs, seen } = probeFs({
      chmod: (mode) => { if (mode !== 0) throw errno('EPERM'); },
      readdir: () => { throw errno('EACCES'); },
    });
    expect(probePermissionsIgnored(fs)).toBe(false);
    expect(existsSync(seen.dir!)).toBe(false);
  });
});
