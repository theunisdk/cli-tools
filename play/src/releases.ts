import { join } from 'node:path';
import type { LocalizedText, Release, Track } from './api';
import { PlayCliError } from './errors';
import { assertNoProblems, checkReleaseNotes } from './limits';
import { listLocales, readChangelog, readText } from './metadata';

export function maxVersionCode(r: Release): number {
  return Math.max(-1, ...(r.versionCodes ?? []).map(Number));
}

export function describeRelease(r: Release): string {
  const fraction = r.userFraction !== undefined ? ` userFraction=${r.userFraction}` : '';
  const name = r.name ? `"${r.name}" ` : '';
  return `${name}[${r.status ?? 'unknown'}] versionCodes=${(r.versionCodes ?? []).join(',') || '-'}${fraction}`;
}

export function findTrack(tracks: Track[], name: string): Track {
  const t = tracks.find((x) => x.track === name);
  if (!t) {
    throw new PlayCliError(`track "${name}" not found (tracks: ${tracks.map((x) => x.track).join(', ') || 'none'})`);
  }
  return t;
}

/** Play does not promise to keep a release's versionCodes in the order they were sent. */
export function sameVersionCodes(a: Release, b: Release): boolean {
  const key = (r: Release) => [...(r.versionCodes ?? [])].sort().join(',');
  return key(a) === key(b);
}

function sameRelease(a: Release, b: Release): boolean {
  return sameVersionCodes(a, b) && a.status === b.status;
}

/** tracks.update replaces the whole release list, so every update sends the full list. */
export function replaceRelease(releases: Release[], target: Release, next: Release): Release[] {
  return releases.map((r) => (sameRelease(r, target) ? next : r));
}

/**
 * The target track's release list after adding `release`: a completed release replaces the
 * serving completed one; an in-progress one keeps it as the fallback for everyone else.
 * Halted releases are superseded; drafts are kept.
 */
export function trackWithNewRelease(existing: Release[], release: Release): Release[] {
  const keep = existing.filter(
    (r) => r.status === 'draft' || (release.status === 'inProgress' && r.status === 'completed'),
  );
  return [...keep, release];
}

export function newestRelease(releases: Release[]): Release | undefined {
  return [...releases].sort((a, b) => maxVersionCode(b) - maxVersionCode(a))[0];
}

export function releaseWithVersionCode(releases: Release[], versionCode: string): Release | undefined {
  return releases.find((r) => (r.versionCodes ?? []).includes(versionCode));
}

/**
 * Before any API call: checks every locale's default.txt and, when known, <versionCode>.txt.
 * Older version files are history and are not checked.
 */
export function precheckChangelogs(root: string, versionCode?: string): void {
  const problems: string[] = [];
  const names = ['default.txt', ...(versionCode ? [`${versionCode}.txt`] : [])];
  for (const locale of listLocales(root)) {
    for (const name of names) {
      const file = join(root, locale, 'changelogs', name);
      const text = readText(file);
      if (text !== undefined) problems.push(...checkReleaseNotes(locale, text, file));
    }
  }
  assertNoProblems(problems, 'release notes');
}

/**
 * Notes for every locale folder in the metadata dir: <versionCode>.txt, else default.txt.
 * Fails when any locale has neither, when the default locale has no folder, or on a limit breach.
 */
export function buildReleaseNotes(root: string, versionCode: string, defaultLocale: string): LocalizedText[] {
  const locales = listLocales(root);
  if (locales.length === 0) throw new PlayCliError(`no locale folders under ${root}`);
  const problems: string[] = [];
  if (!locales.includes(defaultLocale)) {
    problems.push(`default locale ${defaultLocale} has no folder under ${root}`);
  }
  const notes: LocalizedText[] = [];
  for (const locale of locales) {
    const log = readChangelog(root, locale, versionCode);
    if (!log) {
      problems.push(`${locale}: no changelogs/${versionCode}.txt or changelogs/default.txt`);
      continue;
    }
    problems.push(...checkReleaseNotes(locale, log.text, log.file));
    notes.push({ language: locale, text: log.text });
  }
  assertNoProblems(problems, `release notes for versionCode ${versionCode}`);
  return notes;
}

export function notesEqual(a: LocalizedText[] | undefined, b: LocalizedText[] | undefined): boolean {
  const norm = (n: LocalizedText[] | undefined) =>
    JSON.stringify([...(n ?? [])].sort((x, y) => x.language.localeCompare(y.language)).map((x) => [x.language, x.text]));
  return norm(a) === norm(b);
}

export function describeNotesChange(before: LocalizedText[] | undefined, after: LocalizedText[]): string[] {
  const old = new Map((before ?? []).map((n) => [n.language, n.text]));
  const lines: string[] = [];
  for (const n of after) {
    const prev = old.get(n.language);
    if (prev === undefined) lines.push(`notes ${n.language}: added (${[...n.text].length} chars)`);
    else if (prev !== n.text) lines.push(`notes ${n.language}: changed (${[...prev].length} -> ${[...n.text].length} chars)`);
    old.delete(n.language);
  }
  for (const lang of old.keys()) lines.push(`notes ${lang}: removed`);
  return lines;
}

export function parseFraction(value: string): number {
  const f = Number(value);
  if (!Number.isFinite(f) || f <= 0 || f >= 1) {
    throw new PlayCliError(`rollout fraction "${value}" must be a number between 0 and 1 (exclusive); omit --rollout for a full release`);
  }
  return f;
}

export function parseVersionCode(value: string): string {
  if (!/^[1-9][0-9]*$/.test(value)) throw new PlayCliError(`--version-code "${value}" must be a positive integer`);
  return value;
}
