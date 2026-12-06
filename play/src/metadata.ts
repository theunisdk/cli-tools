import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { ImageType, Listing } from './api';
import { CONFIG_FILE } from './config';
import { PlayCliError } from './errors';
import { isDir, isFile, readFailure, statIfExists } from './fsinfo';

export const LOCALE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
export const SCREENSHOT_TYPES = ['phoneScreenshots', 'sevenInchScreenshots', 'tenInchScreenshots'] as const;
export const SINGLE_IMAGE_TYPES = ['icon', 'featureGraphic'] as const;
export const IMAGE_TYPES: ImageType[] = [...SINGLE_IMAGE_TYPES, ...SCREENSHOT_TYPES];
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg']);

export interface LocalImage {
  path: string;
  data: Buffer;
  sha256: string;
  mimeType: string;
}

export function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

const LOCALE_DIRS = new Set(['changelogs', 'images']);
const CHANGELOG_RE = /^([1-9]\d*|default)\.txt$/;
const LOCALE_ENTRIES = new Set([
  'title.txt',
  'short_description.txt',
  'full_description.txt',
  'video.txt',
  'changelogs',
  'images',
]);

/**
 * Locale folders under the metadata root, sorted. An unrecognised entry in the text layout is an
 * error, so a typo (en_US, defualt.txt, 01005.txt) is never read as "not managed". Names under
 * images/ are checked by readLocalImages (push-images).
 */
export function listLocales(root: string): string[] {
  if (!isDir(root)) throw new PlayCliError(`metadata dir ${root} does not exist`);
  const locales: string[] = [];
  const unknown: string[] = [];
  for (const name of readdirSync(root)) {
    if (name.startsWith('.')) continue;
    if (!isDir(join(root, name))) {
      if (name !== CONFIG_FILE) unknown.push(name);
      continue;
    }
    if (!LOCALE_RE.test(name)) {
      unknown.push(`${name}/`);
      continue;
    }
    locales.push(name);
    for (const entry of readdirSync(join(root, name))) {
      if (entry.startsWith('.')) continue;
      const path = join(root, name, entry);
      if (!LOCALE_ENTRIES.has(entry)) {
        unknown.push(`${name}/${entry}`);
      } else if (LOCALE_DIRS.has(entry) ? !isDir(path) : !isFile(path)) {
        unknown.push(`${name}/${entry} (expected a ${LOCALE_DIRS.has(entry) ? 'folder' : 'file'})`);
      } else if (entry === 'changelogs') {
        for (const log of readdirSync(path)) {
          if (log.startsWith('.')) continue;
          if (!CHANGELOG_RE.test(log)) unknown.push(`${name}/changelogs/${log}`);
          else if (!isFile(join(path, log))) unknown.push(`${name}/changelogs/${log} (expected a file)`);
        }
      }
    }
  }
  if (unknown.length) {
    throw new PlayCliError(`unrecognised entries in ${root} (see the play README for the layout): ${unknown.join(', ')}`);
  }
  return locales.sort();
}

/**
 * Reads a text file; strips one trailing newline. Undefined only when nothing is at `path`: a
 * folder, a broken symlink or an unreadable file is an error.
 */
export function readText(path: string): string | undefined {
  const stat = statIfExists(path);
  if (!stat) return undefined;
  if (!stat.isFile()) throw new PlayCliError(`${path}: expected a file`);
  try {
    return readFileSync(path, 'utf8').replace(/\r?\n$/, '');
  } catch (err) {
    throw readFailure(path, err);
  }
}

/** Writes text with one trailing newline, the inverse of readText. */
export function writeText(path: string, text: string): void {
  writeFileSync(path, `${text}\n`);
}

/**
 * The listing text for a locale. Undefined when the locale has none of title/short/full
 * (e.g. a changelog-only locale); an error when it has some but not all of them.
 * video is undefined when video.txt is absent (meaning: leave the live value alone).
 */
export function readListing(root: string, locale: string): Listing | undefined {
  const dir = join(root, locale);
  const title = readText(join(dir, 'title.txt'));
  const shortDescription = readText(join(dir, 'short_description.txt'));
  const fullDescription = readText(join(dir, 'full_description.txt'));
  const present = [title, shortDescription, fullDescription].filter((v) => v !== undefined).length;
  if (present === 0) return undefined;
  if (present !== 3) {
    throw new PlayCliError(
      `${dir}: incomplete listing — title.txt, short_description.txt and full_description.txt must all exist`,
    );
  }
  return {
    language: locale,
    title,
    shortDescription,
    fullDescription,
    video: readText(join(dir, 'video.txt')),
  };
}

export function writeListing(root: string, listing: Listing): void {
  const dir = join(root, listing.language);
  mkdirSync(dir, { recursive: true });
  writeText(join(dir, 'title.txt'), listing.title ?? '');
  writeText(join(dir, 'short_description.txt'), listing.shortDescription ?? '');
  writeText(join(dir, 'full_description.txt'), listing.fullDescription ?? '');
  writeText(join(dir, 'video.txt'), listing.video ?? '');
}

export interface Changelog {
  text: string;
  file: string;
}

/** <locale>/changelogs/<versionCode>.txt, else default.txt; undefined when neither exists. */
export function readChangelog(root: string, locale: string, versionCode: string): Changelog | undefined {
  const dir = join(root, locale, 'changelogs');
  for (const name of [`${versionCode}.txt`, 'default.txt']) {
    const file = join(dir, name);
    const text = readText(file);
    if (text !== undefined) return { text, file };
  }
  return undefined;
}

export function writeChangelog(root: string, locale: string, versionCode: string, text: string): string {
  const dir = join(root, locale, 'changelogs');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${versionCode}.txt`);
  writeText(file, text);
  return file;
}

function loadImage(path: string): LocalImage {
  const data = readFileSync(path);
  return { path, data, sha256: sha256(data), mimeType: imageExtFor(data) === 'png' ? 'image/png' : 'image/jpeg' };
}

/**
 * The images a locale manages, by type. A type is absent from the map when the locale has
 * no file/folder for it (not managed: the live images are left alone). Screenshot order is
 * filename order (plain byte order, like `ls` and fastlane: zero-pad numbers).
 */
export function readLocalImages(root: string, locale: string): Map<ImageType, LocalImage[]> {
  const imagesDir = join(root, locale, 'images');
  const out = new Map<ImageType, LocalImage[]>();
  if (!isDir(imagesDir)) return out;
  const unknown = readdirSync(imagesDir).filter((f) => {
    if (f.startsWith('.')) return false;
    if ((SCREENSHOT_TYPES as readonly string[]).includes(f)) return !isDir(join(imagesDir, f));
    const base = f.replace(/\.[^.]+$/, '');
    return !(SINGLE_IMAGE_TYPES as readonly string[]).includes(base) || !IMAGE_EXTS.has(extname(f).toLowerCase());
  });
  if (unknown.length) {
    throw new PlayCliError(`${imagesDir}: unrecognised entries: ${unknown.join(', ')}`);
  }
  for (const type of SINGLE_IMAGE_TYPES) {
    const matches = readdirSync(imagesDir).filter(
      (f) => f.replace(/\.[^.]+$/, '') === type && IMAGE_EXTS.has(extname(f).toLowerCase()),
    );
    if (matches.length > 1) {
      throw new PlayCliError(`${imagesDir}: more than one ${type} file (${matches.join(', ')})`);
    }
    if (matches.length === 1) out.set(type, [loadImage(join(imagesDir, matches[0]!))]);
  }
  for (const type of SCREENSHOT_TYPES) {
    const dir = join(imagesDir, type);
    if (!isDir(dir)) continue;
    const files = readdirSync(dir)
      .filter((f) => !f.startsWith('.'))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const bad = files.filter((f) => !IMAGE_EXTS.has(extname(f).toLowerCase()));
    if (bad.length) {
      throw new PlayCliError(`${dir}: not a PNG/JPEG: ${bad.join(', ')}`);
    }
    if (files.length === 0) continue;
    out.set(
      type,
      files.map((f) => loadImage(join(dir, f))),
    );
  }
  return out;
}

export function imageExtFor(data: Buffer): string {
  return data[0] === 0x89 ? 'png' : 'jpg';
}

/** Mirrors live images of one type into the metadata dir, removing local files of that type first. */
export function writeImages(root: string, locale: string, type: ImageType, images: Buffer[]): string[] {
  const imagesDir = join(root, locale, 'images');
  const written: string[] = [];
  if ((SINGLE_IMAGE_TYPES as readonly string[]).includes(type)) {
    mkdirSync(imagesDir, { recursive: true });
    for (const f of readdirSync(imagesDir)) {
      if (f.replace(/\.[^.]+$/, '') === type && IMAGE_EXTS.has(extname(f).toLowerCase())) {
        rmSync(join(imagesDir, f));
      }
    }
    const [img] = images;
    if (img) {
      const file = join(imagesDir, `${type}.${imageExtFor(img)}`);
      writeFileSync(file, img);
      written.push(file);
    }
    return written;
  }
  const dir = join(imagesDir, type);
  if (isDir(dir)) {
    for (const f of readdirSync(dir)) {
      if (IMAGE_EXTS.has(extname(f).toLowerCase())) rmSync(join(dir, f));
    }
  }
  if (images.length === 0) return written;
  mkdirSync(dir, { recursive: true });
  images.forEach((img, i) => {
    const file = join(dir, `${String(i + 1).padStart(2, '0')}.${imageExtFor(img)}`);
    writeFileSync(file, img);
    written.push(file);
  });
  return written;
}
