import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach } from 'vitest';
import { main } from '../../src/cli';
import type { AppConfig } from '../../src/config';
import type { Session } from '../../src/edit';
import type { IO } from '../../src/io';
import type { FakePlay } from './fakePlay';

export const PKG = 'com.example.app';

export interface CapturedIO {
  io: IO;
  out: string[];
  err: string[];
  /** stdout and stderr interleaved in call order. */
  all: string[];
  text(): string;
}

export function captureIO(): CapturedIO {
  const out: string[] = [];
  const err: string[] = [];
  const all: string[] = [];
  return {
    io: {
      out: (l) => {
        out.push(l);
        all.push(l);
      },
      err: (l) => {
        err.push(l);
        all.push(l);
      },
    },
    out,
    err,
    all,
    text: () => all.join('\n'),
  };
}

export function session(api: FakePlay, cap: CapturedIO = captureIO()): Session & { cap: CapturedIO } {
  return { api, io: cap.io, packageName: PKG, cap };
}

const tempDirs: string[] = [];
const modes: [string, number][] = [];
afterEach(() => {
  while (modes.length) chmodSync(...modes.pop()!);
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

export const isRoot = process.getuid?.() === 0;

export interface ProbeFs {
  chmodSync: (path: string, mode: number) => void;
  readdirSync: (path: string) => unknown;
}

const MODES_REFUSED = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP']);

/**
 * True when chmod cannot provoke EACCES: root, CAP_DAC_OVERRIDE, or a filesystem that ignores or
 * refuses modes. Only EACCES counts as denied; any other failure throws.
 */
export function probePermissionsIgnored(fs: ProbeFs = { chmodSync, readdirSync }): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'play-cli-probe-'));
  try {
    try {
      fs.chmodSync(dir, 0);
    } catch (err) {
      if (MODES_REFUSED.has((err as NodeJS.ErrnoException).code ?? '')) return true;
      throw err;
    }
    try {
      fs.readdirSync(dir);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EACCES') return false;
      throw err;
    }
  } finally {
    try {
      fs.chmodSync(dir, 0o700);
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
}

export const permissionsIgnored = probePermissionsIgnored();

/** chmods `path` for one test; the old mode is restored before the temp dirs are removed. */
export function chmodForTest(path: string, mode: number): void {
  modes.push([path, statSync(path).mode & 0o7777]);
  chmodSync(path, mode);
}

/** A fresh dir under os.tmpdir(), removed after the test. */
export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'play-cli-test-'));
  tempDirs.push(dir);
  return dir;
}

export type Files = Record<string, string | Buffer>;

export function writeFiles(root: string, files: Files): void {
  for (const [rel, content] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
}

/** A metadata root (no config) holding the given files. */
export function metadataDir(files: Files = {}): string {
  const root = tempDir();
  writeFiles(root, files);
  return root;
}

export const defaultConfig: AppConfig = {
  packageName: PKG,
  changesNotSentForReview: false,
  promoteRequiresVersionCode: false,
  defaultLocale: 'en-US',
};

/** An app repo whose store/play holds play.config.json plus `files`. Returns repo and metadata dir. */
export function appRepo(config: Partial<AppConfig> = {}, files: Files = {}): { repo: string; root: string } {
  const repo = tempDir();
  const root = join(repo, 'store', 'play');
  writeFiles(root, { 'play.config.json': JSON.stringify({ ...defaultConfig, ...config }), ...files });
  return { repo, root };
}

export const listingFiles = (locale: string, l: { title: string; short: string; full: string }): Files => ({
  [`${locale}/title.txt`]: `${l.title}\n`,
  [`${locale}/short_description.txt`]: `${l.short}\n`,
  [`${locale}/full_description.txt`]: `${l.full}\n`,
});

export interface CliRun {
  code: number;
  cap: CapturedIO;
}

export async function runCli(argv: string[], api: FakePlay, cwd: string): Promise<CliRun> {
  const cap = captureIO();
  const code = await main(argv, { io: cap.io, cwd, makeApi: () => api });
  return { code, cap };
}
