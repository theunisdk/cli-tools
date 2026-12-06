import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { AppInfoFields, Categories, CategorySlot, ReviewDetailFields, VersionLocalizationFields } from './api';
import { CONFIG_FILE } from './config';
import { AscCliError } from './errors';

export const LOCALE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
export const SCREENSHOTS_DIR = 'screenshots';
export const REVIEW_DIR = 'review_information';
export const COPYRIGHT_FILE = 'copyright.txt';

/** fastlane deliver file names, per locale. */
export const APP_INFO_FILES = {
  'name.txt': 'name',
  'subtitle.txt': 'subtitle',
  'privacy_url.txt': 'privacyPolicyUrl',
} as const satisfies Record<string, keyof AppInfoFields>;

export const VERSION_FILES = {
  'description.txt': 'description',
  'keywords.txt': 'keywords',
  'promotional_text.txt': 'promotionalText',
  'marketing_url.txt': 'marketingUrl',
  'support_url.txt': 'supportUrl',
  'release_notes.txt': 'whatsNew',
} as const satisfies Record<string, keyof VersionLocalizationFields>;

export const CATEGORY_FILES = {
  'primary_category.txt': 'primaryCategory',
  'primary_first_sub_category.txt': 'primarySubcategoryOne',
  'primary_second_sub_category.txt': 'primarySubcategoryTwo',
  'secondary_category.txt': 'secondaryCategory',
  'secondary_first_sub_category.txt': 'secondarySubcategoryOne',
  'secondary_second_sub_category.txt': 'secondarySubcategoryTwo',
} as const satisfies Record<string, CategorySlot>;

/** review_information/ files; the demo password is never one of them. */
export const REVIEW_FILES = {
  'first_name.txt': 'contactFirstName',
  'last_name.txt': 'contactLastName',
  'phone_number.txt': 'contactPhone',
  'email_address.txt': 'contactEmail',
  'demo_user.txt': 'demoAccountName',
  'notes.txt': 'notes',
} as const satisfies Record<string, keyof ReviewDetailFields>;
const FORBIDDEN_REVIEW_FILE = 'demo_password.txt';

export type ReviewTextFields = Pick<ReviewDetailFields, (typeof REVIEW_FILES)[keyof typeof REVIEW_FILES]>;

export interface LocaleMetadata {
  locale: string;
  /** Only the fields whose file exists: an absent file leaves the live value alone. */
  appInfo: Partial<AppInfoFields>;
  version: Partial<VersionLocalizationFields>;
}

export interface LocalMetadata {
  locales: LocaleMetadata[];
  copyright?: string;
  categories: Partial<Categories>;
  /** Undefined when review_information/ does not exist. */
  review?: Partial<ReviewTextFields>;
}

function isDir(p: string): boolean {
  return existsSync(p) && statSync(p).isDirectory();
}

function isFile(p: string): boolean {
  return existsSync(p) && statSync(p).isFile();
}

/** Dot-entries tools leave behind. Any other dot-entry is reported like any unknown entry. */
const IGNORED_DOT_ENTRIES = new Set(['.DS_Store', '.gitignore', '.gitkeep', '.keep']);
const ignored = (name: string) => IGNORED_DOT_ENTRIES.has(name);

/** Reads a text file; strips one trailing newline. Undefined when there is no file (the layout check reports a folder there). */
export function readText(path: string): string | undefined {
  if (!isFile(path)) return undefined;
  return readFileSync(path, 'utf8').replace(/\r?\n$/, '');
}

/** Writes text with one trailing newline, the inverse of readText. */
export function writeText(path: string, text: string): void {
  writeFileSync(path, `${text}\n`);
}

const ROOT_FILES = new Set<string>([CONFIG_FILE, COPYRIGHT_FILE, ...Object.keys(CATEGORY_FILES)]);
const ROOT_DIRS = new Set<string>([SCREENSHOTS_DIR, REVIEW_DIR]);
const LOCALE_FILES = new Set<string>([...Object.keys(APP_INFO_FILES), ...Object.keys(VERSION_FILES)]);

/**
 * Reads the metadata root. An unrecognised entry anywhere in the layout is an error, so a typo
 * (en_US/, decription.txt, primary_categroy.txt) is never read as "not managed".
 */
export function readMetadata(root: string): LocalMetadata {
  if (!isDir(root)) throw new AscCliError(`metadata dir ${root} does not exist`);
  const unknown: string[] = [];
  const localeNames: string[] = [];
  for (const name of readdirSync(root)) {
    if (ignored(name)) continue;
    const path = join(root, name);
    if (isDir(path)) {
      if (ROOT_DIRS.has(name)) continue;
      if (LOCALE_RE.test(name)) localeNames.push(name);
      else unknown.push(`${name}/`);
    } else if (!ROOT_FILES.has(name)) {
      unknown.push(name);
    }
  }

  const locales: LocaleMetadata[] = [];
  for (const locale of localeNames.sort()) {
    const dir = join(root, locale);
    const appInfo: Partial<AppInfoFields> = {};
    const version: Partial<VersionLocalizationFields> = {};
    for (const entry of readdirSync(dir)) {
      if (ignored(entry)) continue;
      if (!LOCALE_FILES.has(entry) || !isFile(join(dir, entry))) unknown.push(`${locale}/${entry}`);
    }
    for (const [file, field] of Object.entries(APP_INFO_FILES)) {
      const v = readText(join(dir, file));
      if (v !== undefined) appInfo[field] = v;
    }
    for (const [file, field] of Object.entries(VERSION_FILES)) {
      const v = readText(join(dir, file));
      if (v !== undefined) version[field] = v;
    }
    locales.push({ locale, appInfo, version });
  }

  const categories: Partial<Categories> = {};
  for (const [file, slot] of Object.entries(CATEGORY_FILES)) {
    const v = readText(join(root, file));
    if (v !== undefined) categories[slot] = v.trim();
  }

  let review: Partial<ReviewTextFields> | undefined;
  const reviewDir = join(root, REVIEW_DIR);
  if (isDir(reviewDir)) {
    review = {};
    for (const entry of readdirSync(reviewDir)) {
      if (ignored(entry)) continue;
      if (entry.replace(/^\.+/, '') === FORBIDDEN_REVIEW_FILE) {
        throw new AscCliError(
          `${join(reviewDir, entry)}: the demo password must not be stored in the repo; delete it and set ` +
            '"demoPasswordKey" (doppler:<project>/<config>/<SECRET> or env:<VAR>) in appstore.config.json',
        );
      }
      if (!(entry in REVIEW_FILES) || !isFile(join(reviewDir, entry))) unknown.push(`${REVIEW_DIR}/${entry}`);
    }
    for (const [file, field] of Object.entries(REVIEW_FILES)) {
      const v = readText(join(reviewDir, file));
      if (v !== undefined) review[field] = v;
    }
  }

  if (unknown.length) {
    throw new AscCliError(`unrecognised entries in ${root} (see the appstore README for the layout): ${unknown.join(', ')}`);
  }
  return { locales, copyright: readText(join(root, COPYRIGHT_FILE)), categories, review };
}

export interface MetadataSnapshot {
  locales: { locale: string; appInfo?: AppInfoFields; version?: VersionLocalizationFields }[];
  copyright: string;
  categories: Categories;
  /** demoAccountName undefined: no demo_user.txt, so push-listing leaves the demo account alone. */
  review?: Omit<ReviewTextFields, 'demoAccountName'> & { demoAccountName?: string };
}

/**
 * Writes what pull read. Every field gets its file, an empty one when App Store Connect has no value,
 * except release_notes.txt, written only when the version has notes, and demo_user.txt, written only
 * when the snapshot has a demoAccountName.
 */
export function writeMetadata(root: string, snap: MetadataSnapshot): string[] {
  const written: string[] = [];
  const put = (path: string, text: string) => {
    writeText(path, text);
    written.push(path);
  };
  mkdirSync(root, { recursive: true });
  for (const { locale, appInfo, version } of snap.locales) {
    const dir = join(root, locale);
    mkdirSync(dir, { recursive: true });
    if (appInfo) for (const [file, field] of Object.entries(APP_INFO_FILES)) put(join(dir, file), appInfo[field]);
    if (version) {
      for (const [file, field] of Object.entries(VERSION_FILES)) {
        if (field === 'whatsNew' && version.whatsNew === '') {
          rmSync(join(dir, file), { force: true });
          continue;
        }
        put(join(dir, file), version[field]);
      }
    }
  }
  put(join(root, COPYRIGHT_FILE), snap.copyright);
  for (const [file, slot] of Object.entries(CATEGORY_FILES)) put(join(root, file), snap.categories[slot]);
  if (snap.review) {
    const dir = join(root, REVIEW_DIR);
    mkdirSync(dir, { recursive: true });
    for (const [file, field] of Object.entries(REVIEW_FILES)) {
      const value = snap.review[field];
      if (value === undefined) rmSync(join(dir, file), { force: true });
      else put(join(dir, file), value);
    }
  }
  return written;
}

// ---- screenshots ----

export const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg']);
export const GROUP_RE = /^[A-Z0-9_]+$/;
/** Written by pull into each group folder: which live image each pulled file came from. */
export const PULL_MANIFEST = 'pulled.json';
const stagingName = (group: string) => `.${group}.pulling`;
const STAGING_RE = /^\.[A-Z0-9_]+\.pulling$/;

export interface LocalImage {
  path: string;
  /** File name; also the fileName the image gets in the asset library. */
  name: string;
  data: Buffer;
  sha256: string;
  /** Live image ids that pull wrote these exact bytes for, from the group's pulled.json. */
  pulledFrom: string[];
}

export interface LocalScreenshotSet {
  locale: string;
  group: string;
  images: LocalImage[];
}

export interface PulledEntry {
  file: string;
  /** Of the bytes pull wrote: the file is the live image only while it still has these bytes. */
  sha256: string;
  imageId: string;
  fileName: string;
  fileSize: number;
}

export function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

const byteOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Parses a pulled.json; a malformed one is an error. */
export function readPullManifest(path: string): PulledEntry[] {
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new AscCliError(`${path}: not valid JSON (${(err as Error).message}); delete it or re-run pull --screenshots`);
  }
  const images = (doc as { images?: unknown } | null)?.images;
  if (!Array.isArray(images)) throw new AscCliError(`${path}: expected {"images": [...]}; delete it or re-run pull --screenshots`);
  return images.map((e: unknown, i) => {
    const x = (e ?? {}) as Record<string, unknown>;
    const ok =
      typeof x.file === 'string' &&
      typeof x.sha256 === 'string' &&
      /^[0-9a-f]{64}$/.test(x.sha256) &&
      typeof x.imageId === 'string' &&
      x.imageId !== '' &&
      typeof x.fileName === 'string' &&
      typeof x.fileSize === 'number';
    if (!ok) throw new AscCliError(`${path}: images[${i}] is not {file, sha256, imageId, fileName, fileSize}; delete it or re-run pull --screenshots`);
    return { file: x.file, sha256: x.sha256, imageId: x.imageId, fileName: x.fileName, fileSize: x.fileSize } as PulledEntry;
  });
}

/**
 * screenshots/<locale>/<PLACEMENT_GROUP>/<files>, in filename order (plain byte order: zero-pad numbers).
 * A group folder that is absent leaves that group's live screenshots alone; an empty one is an error.
 * A pulled.json in a group folder maps files pull wrote, by their bytes, to the live images they came from.
 */
export function readLocalScreenshots(root: string): LocalScreenshotSet[] {
  if (!isDir(root)) throw new AscCliError(`metadata dir ${root} does not exist or is not a folder`);
  const base = join(root, SCREENSHOTS_DIR);
  if (lstatSync(base, { throwIfNoEntry: false }) === undefined) return [];
  if (!isDir(base)) throw new AscCliError(`${base}: not a folder; screenshots/ must be a folder (or absent, to leave screenshots alone)`);
  const sets: LocalScreenshotSet[] = [];
  const unknown: string[] = [];
  for (const locale of readdirSync(base).sort(byteOrder)) {
    if (ignored(locale)) continue;
    const localeDir = join(base, locale);
    if (!isDir(localeDir) || !LOCALE_RE.test(locale)) {
      unknown.push(`${SCREENSHOTS_DIR}/${locale}`);
      continue;
    }
    for (const group of readdirSync(localeDir).sort(byteOrder)) {
      if (STAGING_RE.test(group)) {
        throw new AscCliError(`${join(localeDir, group)}: left by an interrupted pull; delete it and re-run pull --screenshots`);
      }
      if (ignored(group)) continue;
      const dir = join(localeDir, group);
      if (!isDir(dir) || !GROUP_RE.test(group)) {
        unknown.push(`${SCREENSHOTS_DIR}/${locale}/${group}`);
        continue;
      }
      const entries = readdirSync(dir).filter((f) => !ignored(f));
      const hasManifest = entries.includes(PULL_MANIFEST) && isFile(join(dir, PULL_MANIFEST));
      const files = entries.filter((f) => !(hasManifest && f === PULL_MANIFEST)).sort(byteOrder);
      const bad = files.filter((f) => f.startsWith('.') || !IMAGE_EXTS.has(extname(f).toLowerCase()) || !isFile(join(dir, f)));
      if (bad.length) {
        unknown.push(...bad.map((f) => `${SCREENSHOTS_DIR}/${locale}/${group}/${f}`));
        continue;
      }
      if (files.length === 0) {
        throw new AscCliError(`${dir}: empty; delete the folder to leave ${group} alone (a group cannot be emptied)`);
      }
      const pulled = new Map<string, string[]>();
      for (const e of hasManifest ? readPullManifest(join(dir, PULL_MANIFEST)) : []) {
        pulled.set(e.sha256, [...(pulled.get(e.sha256) ?? []), e.imageId]);
      }
      sets.push({
        locale,
        group,
        images: files.map((name) => {
          const path = join(dir, name);
          const data = readFileSync(path);
          const hash = sha256(data);
          return { path, name, data, sha256: hash, pulledFrom: pulled.get(hash) ?? [] };
        }),
      });
    }
  }
  if (unknown.length) {
    throw new AscCliError(
      `unrecognised entries under ${base} (expected <locale>/<PLACEMENT_GROUP>/<image>.png|jpg): ${unknown.join(', ')}`,
    );
  }
  return sets;
}

export interface PulledImage {
  name: string;
  data: Buffer;
  imageId: string;
  fileName: string;
  fileSize: number;
}

/**
 * Replaces one group's folder with `images` and their pulled.json. Written into a hidden sibling folder
 * first and swapped in, so an interrupted pull never leaves a group with images but no manifest.
 */
export function writeScreenshotSet(root: string, locale: string, group: string, images: PulledImage[]): string[] {
  const dir = join(root, SCREENSHOTS_DIR, locale, group);
  const staging = join(root, SCREENSHOTS_DIR, locale, stagingName(group));
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  const manifest: PulledEntry[] = images.map(({ name, data, imageId, fileName, fileSize }) => {
    writeFileSync(join(staging, name), data);
    return { file: name, sha256: sha256(data), imageId, fileName, fileSize };
  });
  writeFileSync(join(staging, PULL_MANIFEST), `${JSON.stringify({ images: manifest }, null, 2)}\n`);
  rmSync(dir, { recursive: true, force: true });
  renameSync(staging, dir);
  return images.map(({ name }) => join(dir, name));
}
