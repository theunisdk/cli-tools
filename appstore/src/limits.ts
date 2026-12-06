import { extname } from 'node:path';
import type { AppInfoFields, ScreenshotGroup, VersionLocalizationFields } from './api';
import { AscCliError } from './errors';
import { inspectImage } from './imageinfo';
import type { LocaleMetadata, LocalImage } from './metadata';

export const LIMITS = {
  name: 30,
  subtitle: 30,
  keywords: 100,
  description: 4000,
  promotionalText: 170,
  whatsNew: 4000,
} as const satisfies Partial<Record<keyof AppInfoFields | keyof VersionLocalizationFields, number>>;

const URL_FIELDS = ['privacyPolicyUrl', 'marketingUrl', 'supportUrl'] as const;

/** Length as App Store Connect counts it: Unicode code points, not UTF-16 units. */
export function charCount(text: string): number {
  return [...text].length;
}

export function checkUrl(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'is not a URL';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'must be an http(s) URL';
  if (value !== value.trim()) return 'has leading or trailing whitespace';
  return undefined;
}

/** Length and format checks on the fields a locale manages. Empty values are allowed (they clear). */
export function checkLocale(meta: LocaleMetadata): string[] {
  const problems: string[] = [];
  const fields: Record<string, string | undefined> = { ...meta.appInfo, ...meta.version };
  for (const [field, max] of Object.entries(LIMITS)) {
    const value = fields[field];
    if (value !== undefined && charCount(value) > max) {
      problems.push(`${meta.locale}: ${field} is ${charCount(value)} chars (max ${max})`);
    }
  }
  for (const field of URL_FIELDS) {
    const value = fields[field];
    if (value === undefined || value === '') continue;
    const problem = checkUrl(value);
    if (problem) problems.push(`${meta.locale}: ${field} ${JSON.stringify(value)} ${problem}`);
  }
  if (meta.appInfo.name !== undefined && meta.appInfo.name.trim() === '') {
    problems.push(`${meta.locale}: name is empty`);
  }
  return problems;
}

export function checkReleaseNotes(locale: string, text: string, file: string): string[] {
  if (text.trim() === '') return [`${locale}: release notes are empty (${file})`];
  const n = charCount(text);
  return n > LIMITS.whatsNew ? [`${locale}: release notes are ${n} chars (max ${LIMITS.whatsNew}) (${file})`] : [];
}

/**
 * Checks a set against its placement group: count, and each image against one of the group's specs.
 * The count is checked over `images`; the specs over `toCheck`.
 */
export function checkScreenshotSet(where: string, group: ScreenshotGroup, images: LocalImage[], toCheck: LocalImage[] = images): string[] {
  const problems: string[] = [];
  if (images.length > group.maxCount) {
    problems.push(`${where}: ${images.length} screenshots (max ${group.maxCount} for ${group.id})`);
  }
  const allowed = group.specs.map((s) => `${s.minWidth === s.maxWidth ? s.minWidth : `${s.minWidth}-${s.maxWidth}`}x${s.minHeight === s.maxHeight ? s.minHeight : `${s.minHeight}-${s.maxHeight}`}`);
  for (const img of toCheck) {
    const info = inspectImage(img.data);
    if (!info) {
      problems.push(`${img.path}: not a readable PNG or JPEG`);
      continue;
    }
    const ext = extname(img.name).toLowerCase();
    const bare = (e: string) => e.toLowerCase().replace(/^\./, '');
    const sized = group.specs.filter(
      (s) => info.width >= s.minWidth && info.width <= s.maxWidth && info.height >= s.minHeight && info.height <= s.maxHeight,
    );
    const fits = sized.filter((s) => s.fileExtensions.length === 0 || s.fileExtensions.some((e) => bare(e) === bare(ext)));
    if (sized.length && fits.length === 0) {
      const exts = [...new Set(sized.flatMap((s) => s.fileExtensions.map(bare)))];
      problems.push(`${img.path}: ${ext || 'no extension'} is not allowed for ${group.id} (allowed: ${exts.join(', ')})`);
      continue;
    }
    if (fits.length === 0) {
      problems.push(`${img.path}: ${info.width}x${info.height} ${ext} fits no ${group.id} spec (allowed: ${[...new Set(allowed)].join(', ')})`);
      continue;
    }
    if (info.hasAlpha && !fits.some((s) => s.alphaAllowed)) {
      problems.push(`${img.path}: has transparent pixels (${group.id} screenshots must be opaque)`);
    }
    const maxSize = Math.max(...fits.map((s) => s.maxFileSize ?? Infinity));
    if (img.data.length > maxSize) problems.push(`${img.path}: ${img.data.length} bytes (max ${maxSize})`);
  }
  return problems;
}

/** Throws one error listing every problem, so a single run shows them all. */
export function assertNoProblems(problems: string[], what: string): void {
  if (problems.length) {
    throw new AscCliError(`${what} failed local checks:\n  - ${problems.join('\n  - ')}`);
  }
}
