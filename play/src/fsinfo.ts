import { lstatSync, type Stats, statSync } from 'node:fs';
import { PlayCliError } from './errors';

const ABSENT = new Set(['ENOENT', 'ENOTDIR']);

export function readFailure(path: string, err: unknown): PlayCliError {
  const code = (err as NodeJS.ErrnoException).code;
  return new PlayCliError(`${path}: cannot read (${code ?? (err as Error).message})`);
}

/**
 * Undefined only when nothing is at `path`. A permission error or any other failure throws, so it
 * is never read as "absent"; so does a symlink whose target is missing.
 */
export function statIfExists(path: string): Stats | undefined {
  try {
    return statSync(path);
  } catch (err) {
    if (!ABSENT.has((err as NodeJS.ErrnoException).code ?? '')) throw readFailure(path, err);
  }
  let link: Stats;
  try {
    link = lstatSync(path);
  } catch (err) {
    if (ABSENT.has((err as NodeJS.ErrnoException).code ?? '')) return undefined;
    throw readFailure(path, err);
  }
  if (link.isSymbolicLink()) throw new PlayCliError(`${path}: broken symlink`);
  return undefined;
}

export function isDir(path: string): boolean {
  return statIfExists(path)?.isDirectory() ?? false;
}

export function isFile(path: string): boolean {
  return statIfExists(path)?.isFile() ?? false;
}
