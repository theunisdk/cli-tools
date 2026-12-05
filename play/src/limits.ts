import type { ImageType, Listing } from './api';
import { PlayCliError } from './errors';
import { inspectImage } from './imageinfo';
import type { LocalImage } from './metadata';

export const LIMITS = {
  title: 30,
  shortDescription: 80,
  fullDescription: 4000,
  releaseNotes: 500,
  screenshotBytes: 8 * 1024 * 1024,
  screenshotMinSide: 320,
  screenshotMaxSide: 3840,
  screenshotMaxRatio: 2.3,
  phoneScreenshotsMin: 2,
  screenshotsMax: 8,
  featureGraphic: { width: 1024, height: 500 },
  icon: { width: 512, height: 512 },
} as const;

/** Length as Play counts it: Unicode code points, not UTF-16 units. */
export function charCount(text: string): number {
  return [...text].length;
}

export function checkListing(listing: Listing): string[] {
  const problems: string[] = [];
  const where = `${listing.language}`;
  const fields: [keyof typeof LIMITS & keyof Listing, string | undefined][] = [
    ['title', listing.title],
    ['shortDescription', listing.shortDescription],
    ['fullDescription', listing.fullDescription],
  ];
  for (const [field, value] of fields) {
    const max = LIMITS[field] as number;
    if (value === undefined || value.trim() === '') {
      problems.push(`${where}: ${field} is empty`);
    } else if (charCount(value) > max) {
      problems.push(`${where}: ${field} is ${charCount(value)} chars (max ${max})`);
    }
  }
  return problems;
}

export function checkReleaseNotes(locale: string, text: string, file: string): string[] {
  if (text.trim() === '') return [`${locale}: release notes are empty (${file})`];
  const n = charCount(text);
  return n > LIMITS.releaseNotes ? [`${locale}: release notes are ${n} chars (max ${LIMITS.releaseNotes}) (${file})`] : [];
}

export function checkImages(locale: string, type: ImageType, images: LocalImage[]): string[] {
  const problems: string[] = [];
  const isScreenshot = type.endsWith('Screenshots');
  if (isScreenshot) {
    const min = type === 'phoneScreenshots' ? LIMITS.phoneScreenshotsMin : 1;
    if (images.length < min || images.length > LIMITS.screenshotsMax) {
      problems.push(`${locale}/${type}: ${images.length} screenshots (need ${min}-${LIMITS.screenshotsMax})`);
    }
  }
  for (const img of images) {
    const info = inspectImage(img.data);
    if (!info) {
      problems.push(`${img.path}: not a readable PNG or JPEG`);
      continue;
    }
    const { width, height } = info;
    if (isScreenshot) {
      if (img.data.length > LIMITS.screenshotBytes) {
        problems.push(`${img.path}: ${img.data.length} bytes (max 8MB)`);
      }
      const short = Math.min(width, height);
      const long = Math.max(width, height);
      if (short < LIMITS.screenshotMinSide || long > LIMITS.screenshotMaxSide) {
        problems.push(`${img.path}: ${width}x${height} (sides must be ${LIMITS.screenshotMinSide}-${LIMITS.screenshotMaxSide}px)`);
      }
      if (long > short * LIMITS.screenshotMaxRatio) {
        problems.push(`${img.path}: ${width}x${height} (long side may be at most ${LIMITS.screenshotMaxRatio}x the short side)`);
      }
    } else if (type === 'featureGraphic') {
      const { width: w, height: h } = LIMITS.featureGraphic;
      if (width !== w || height !== h) problems.push(`${img.path}: ${width}x${height} (must be ${w}x${h})`);
      if (info.hasAlpha) problems.push(`${img.path}: has transparent pixels (feature graphic must be opaque)`);
    } else if (type === 'icon') {
      const { width: w, height: h } = LIMITS.icon;
      if (width !== w || height !== h) problems.push(`${img.path}: ${width}x${height} (must be ${w}x${h})`);
    }
  }
  return problems;
}

/** Throws one error listing every problem, so a single run shows them all. */
export function assertNoProblems(problems: string[], what: string): void {
  if (problems.length) {
    throw new PlayCliError(`${what} failed local checks:\n  - ${problems.join('\n  - ')}`);
  }
}
