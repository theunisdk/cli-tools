import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach } from 'vitest';
import type { ReviewDetail, VersionLocalization } from '../../src/api';
import { type ApiRequest, main } from '../../src/cli';
import type { AppConfig } from '../../src/config';
import type { IO } from '../../src/io';
import type { Session } from '../../src/session';
import { FAKE_APP, FakeAsc, type FakeSeed } from './fakeAsc';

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

export const defaultConfig: AppConfig = {
  ascAppId: FAKE_APP.id,
  bundleId: FAKE_APP.bundleId,
  defaultLocale: 'en-US',
};

export function session(api: FakeAsc, config: Partial<AppConfig> = {}, cap: CapturedIO = captureIO()): Session & { cap: CapturedIO } {
  return { api, io: cap.io, config: { ...defaultConfig, ...config }, cap };
}

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

/** A fresh dir under os.tmpdir(), removed after the test. */
export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'appstore-cli-test-'));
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

/** An app repo whose store/appstore holds appstore.config.json plus `files`. */
export function appRepo(config: Partial<AppConfig> = {}, files: Files = {}): { repo: string; root: string } {
  const repo = tempDir();
  const root = join(repo, 'store', 'appstore');
  writeFiles(root, { 'appstore.config.json': JSON.stringify({ ...defaultConfig, ...config }), ...files });
  return { repo, root };
}

export interface CliRun {
  code: number;
  cap: CapturedIO;
  requests: ApiRequest[];
}

export async function runCli(argv: string[], api: FakeAsc, cwd: string): Promise<CliRun> {
  const cap = captureIO();
  const requests: ApiRequest[] = [];
  const code = await main(argv, {
    io: cap.io,
    cwd,
    makeApi: (req) => {
      requests.push(req);
      return api;
    },
  });
  return { code, cap, requests };
}

// ---- a standard app: editable 2.0.0 being prepared, live 1.0.0 ----

export const EDIT_LOC: VersionLocalization = {
  id: 'vl-edit-en',
  locale: 'en-US',
  description: 'Desc',
  keywords: 'a,b',
  promotionalText: 'Promo',
  marketingUrl: 'https://example.com',
  supportUrl: 'https://example.com/support',
  whatsNew: 'Fixes',
};

export const REVIEW: Omit<ReviewDetail, 'id'> = {
  contactFirstName: 'Ada',
  contactLastName: 'Lovelace',
  contactPhone: '+27 11 000 0000',
  contactEmail: 'ada@example.com',
  demoAccountName: 'demo@example.com',
  demoAccountPassword: 'pw-live',
  demoAccountRequired: true,
  notes: 'Sign in with the demo account.',
};

export function standardSeed(over: Partial<FakeSeed> = {}): FakeSeed {
  return {
    versions: [
      { id: 'ver-edit', versionString: '2.0.0', platform: 'IOS', state: 'PREPARE_FOR_SUBMISSION', releaseType: 'AFTER_APPROVAL', copyright: '2026 Example', createdDate: '2026-12-01T00:00:00Z', reviewDetailId: 'rd-edit' },
      {
        id: 'ver-live',
        versionString: '1.0.0',
        platform: 'IOS',
        state: 'READY_FOR_DISTRIBUTION',
        releaseType: 'AFTER_APPROVAL',
        copyright: '2026 Example',
        createdDate: '2026-06-01T00:00:00Z',
        build: { id: 'b-10', version: '10', processingState: 'VALID', expired: false },
        reviewDetailId: 'rd-live',
      },
    ],
    builds: [{ id: 'b-11', version: '11', versionString: '2.0.0', processingState: 'VALID', expired: false, buildAudienceType: 'APP_STORE_ELIGIBLE' }],
    appInfos: [
      { id: 'info-edit', state: 'PREPARE_FOR_SUBMISSION', categories: { primaryCategory: 'GAMES', primarySubcategoryOne: 'GAMES_CARD', primarySubcategoryTwo: '', secondaryCategory: '', secondarySubcategoryOne: '', secondarySubcategoryTwo: '' } },
      { id: 'info-live', state: 'READY_FOR_DISTRIBUTION', categories: { primaryCategory: 'GAMES', primarySubcategoryOne: 'GAMES_CARD', primarySubcategoryTwo: '', secondaryCategory: '', secondarySubcategoryOne: '', secondarySubcategoryTwo: '' } },
    ],
    appInfoLocalizations: {
      'info-edit': [{ id: 'ail-edit-en', locale: 'en-US', name: 'Example', subtitle: 'Sub', privacyPolicyUrl: 'https://example.com/privacy' }],
      'info-live': [{ id: 'ail-live-en', locale: 'en-US', name: 'Example', subtitle: 'Sub', privacyPolicyUrl: 'https://example.com/privacy' }],
    },
    versionLocalizations: {
      'ver-edit': [{ ...EDIT_LOC }],
      'ver-live': [{ ...EDIT_LOC, id: 'vl-live-en', whatsNew: 'Old' }],
    },
    reviewDetails: [
      { id: 'rd-edit', ...REVIEW },
      { id: 'rd-live', ...REVIEW },
    ],
    ...over,
  };
}

/** Metadata files that match the editable version of standardSeed exactly. */
export function matchingFiles(): Files {
  return {
    'en-US/name.txt': 'Example\n',
    'en-US/subtitle.txt': 'Sub\n',
    'en-US/privacy_url.txt': 'https://example.com/privacy\n',
    'en-US/description.txt': 'Desc\n',
    'en-US/keywords.txt': 'a,b\n',
    'en-US/promotional_text.txt': 'Promo\n',
    'en-US/marketing_url.txt': 'https://example.com\n',
    'en-US/support_url.txt': 'https://example.com/support\n',
    'en-US/release_notes.txt': 'Fixes\n',
    'copyright.txt': '2026 Example\n',
    'primary_category.txt': 'GAMES\n',
    'primary_first_sub_category.txt': 'GAMES_CARD\n',
    'review_information/first_name.txt': 'Ada\n',
    'review_information/last_name.txt': 'Lovelace\n',
    'review_information/phone_number.txt': '+27 11 000 0000\n',
    'review_information/email_address.txt': 'ada@example.com\n',
    'review_information/demo_user.txt': 'demo@example.com\n',
    'review_information/notes.txt': 'Sign in with the demo account.\n',
  };
}

export const fakeWith = (over: Partial<FakeSeed> = {}) => new FakeAsc(standardSeed(over));
