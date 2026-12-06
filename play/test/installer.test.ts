import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isRoot, tempDir } from './helpers/fixtures';

const INSTALLER = fileURLToPath(new URL('../../install-utils.sh', import.meta.url));

describe('install-utils.sh', () => {
  it.skipIf(isRoot)('without sudo, builds with the current PATH even when a login profile resets it', () => {
    const tmp = tempDir();
    const repo = join(tmp, 'repo');
    mkdirSync(join(repo, 'play'), { recursive: true });
    copyFileSync(INSTALLER, join(repo, 'install-utils.sh'));

    const bin = join(tmp, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'node'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(
      join(bin, 'pnpm'),
      '#!/bin/sh\n[ "$1" = build ] && mkdir -p dist && echo "#!/bin/sh" > dist/play.cjs\nexit 0\n',
      { mode: 0o755 },
    );
    const home = join(tmp, 'home');
    mkdirSync(home);
    for (const profile of ['.bash_profile', '.profile']) writeFileSync(join(home, profile), 'PATH=/nonexistent\n');

    const prefix = join(tmp, 'out');
    const run = spawnSync('/bin/bash', [join(repo, 'install-utils.sh'), 'play'], {
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, PREFIX: prefix },
      encoding: 'utf8',
    });
    expect(run.stderr).not.toContain('needs node and pnpm');
    expect(run.status).toBe(0);
    expect(existsSync(join(prefix, 'play'))).toBe(true);
  });
});
