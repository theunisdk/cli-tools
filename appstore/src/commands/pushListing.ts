import {
  type AppInfoFields,
  type AppInfoLocalization,
  CATEGORY_SLOTS,
  type Categories,
  type ReviewDetail,
  type ReviewDetailFields,
  type VersionLocalization,
  type VersionLocalizationFields,
} from '../api';
import { AscCliError } from '../errors';
import { readSecret, type Runner } from '../key';
import { assertNoProblems, charCount, checkLocale } from '../limits';
import { type LocalMetadata, readMetadata } from '../metadata';
import { type Change, type MutationOptions, type Outcome, runPlan } from '../plan';
import { EDITABLE_STATES, openApp, type Session, targetVersion } from '../session';
import { appInfoFor } from './pull';

export function describeFieldChange(field: string, before: string, after: string): string {
  if (charCount(after) <= 60 && charCount(before) <= 60) {
    return `${field}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`;
  }
  const a = [...before];
  const b = [...after];
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return `${field}: changed (${charCount(before)} -> ${charCount(after)} chars, first difference at char ${i})`;
}

/** secret: nothing of the value is shown. lengthOnly: only its length (review notes often hold demo credentials). */
type Diff<T> = { field: keyof T & string; before: string; after: string; secret?: boolean; lengthOnly?: boolean }[];

/** Field differences. A record that does not exist live differs in every managed field, even an empty one. */
function diffFields<T extends object>(want: Partial<T>, have: T | undefined, skip: string[] = []): Diff<T> {
  const out: Diff<T> = [];
  for (const [field, value] of Object.entries(want) as [keyof T & string, unknown][]) {
    if (value === undefined || skip.includes(field)) continue;
    const before = have ? String(have[field] ?? '') : '';
    if (!have || before !== value) out.push({ field, before, after: value as string });
  }
  return out;
}

const describeDiff = <T>(d: Diff<T>[number]) =>
  d.secret
    ? `${d.field}: changed (value hidden)`
    : d.lengthOnly
      ? `${d.field}: changed (${charCount(d.before)} -> ${charCount(d.after)} chars, value hidden)`
      : describeFieldChange(d.field, d.before, d.after);

const CATEGORY_ID_RE = /^[A-Z][A-Z0-9_]*$/;

export function checkCategories(categories: Partial<Categories>): string[] {
  const problems: string[] = [];
  for (const [slot, id] of Object.entries(categories)) {
    if (id !== '' && !CATEGORY_ID_RE.test(id)) problems.push(`${slot}: "${id}" is not a category id (e.g. GAMES, GAMES_CARD, PRODUCTIVITY)`);
  }
  for (const side of ['primary', 'secondary'] as const) {
    const cat = categories[`${side}Category`];
    const subs = [categories[`${side}SubcategoryOne`], categories[`${side}SubcategoryTwo`]];
    if (cat === '' && subs.some((x) => x)) problems.push(`${side} subcategories set without a ${side} category`);
    for (const sub of subs) {
      if (cat && sub && !sub.startsWith(`${cat}_`)) problems.push(`${side} subcategory ${sub} does not belong to ${side} category ${cat}`);
    }
  }
  return problems;
}

/** Local lint that needs no API call. */
export function lintListing(meta: LocalMetadata): void {
  if (meta.locales.length === 0 && meta.copyright === undefined && Object.keys(meta.categories).length === 0 && !meta.review) {
    throw new AscCliError('nothing to push: no locale folders, copyright.txt, category files or review_information/');
  }
  assertNoProblems([...meta.locales.flatMap(checkLocale), ...checkCategories(meta.categories)], 'store listing');
}

export interface ListingPlan {
  changes: Change[];
  /** Differences that cannot be applied to the target version in its current state. */
  blocked: string[];
  notes: string[];
}

interface PlanInput {
  s: Session;
  meta: LocalMetadata;
  wantedVersion?: string;
  demoPassword: () => string | undefined;
}

/** Reads live state and diffs it against the metadata. Read-only. */
export async function planListing({ s, meta, wantedVersion, demoPassword }: PlanInput): Promise<ListingPlan> {
  const api = s.api;
  const versions = await api.listVersions();
  const version = targetVersion(versions, wantedVersion, { allowLive: true });
  const versionEditable = EDITABLE_STATES.has(version.state);
  const info = appInfoFor(await api.listAppInfos(), version);
  const infoEditable = EDITABLE_STATES.has(info.state);
  const infoLocs = new Map<string, AppInfoLocalization>((await api.listAppInfoLocalizations(info.id)).map((l) => [l.locale, l]));
  const versionLocs = new Map<string, VersionLocalization>((await api.listVersionLocalizations(version.id)).map((l) => [l.locale, l]));

  const changes: Change[] = [];
  const blocked: string[] = [];
  const notes: string[] = [];
  const v = `version ${version.versionString}`;
  const infoBlocked = (what: string) =>
    blocked.push(`${what} (appInfo is ${info.state}; app name, subtitle, privacy URL and categories change only with an editable version)`);

  for (const loc of meta.locales) {
    const haveInfo = infoLocs.get(loc.locale);
    infoLocs.delete(loc.locale);
    const infoDiff = diffFields<AppInfoFields>(loc.appInfo, haveInfo);
    if (infoDiff.length) {
      const verb = haveInfo ? 'update' : 'add';
      const lines = infoDiff.map((d) => `${loc.locale} app info ${verb} ${describeDiff(d)}`);
      if (!infoEditable) {
        lines.forEach(infoBlocked);
      } else if (!haveInfo && !loc.appInfo.name) {
        blocked.push(`${loc.locale}: new app info locale needs name.txt`);
      } else {
        const fields = haveInfo ? Object.fromEntries(infoDiff.map((d) => [d.field, d.after])) : loc.appInfo;
        changes.push({
          describe: lines.join('\n  '),
          apply: () =>
            haveInfo ? api.updateAppInfoLocalization(haveInfo.id, fields) : api.createAppInfoLocalization(info.id, loc.locale, fields),
        });
      }
    }

    const haveVersion = versionLocs.get(loc.locale);
    versionLocs.delete(loc.locale);
    const versionDiff = diffFields<VersionLocalizationFields>(loc.version, haveVersion, ['whatsNew']);
    if (versionDiff.length) {
      const verb = haveVersion ? 'update' : 'add';
      const lines = versionDiff.map((d) => `${loc.locale} ${v} ${verb} ${describeDiff(d)}`);
      const notPromo = versionDiff.filter((d) => d.field !== 'promotionalText');
      if (!versionEditable && (notPromo.length || !haveVersion)) {
        const held = haveVersion ? notPromo : versionDiff;
        blocked.push(
          ...held.map(
            (d) => `${loc.locale} ${v} ${verb} ${describeDiff(d)} (${v} is ${version.state}; only promotionalText changes on a live version)`,
          ),
        );
      } else {
        const fields = haveVersion ? Object.fromEntries(versionDiff.map((d) => [d.field, d.after])) : { ...loc.version, whatsNew: undefined };
        changes.push({
          describe: lines.join('\n  '),
          apply: () =>
            haveVersion ? api.updateVersionLocalization(haveVersion.id, fields) : api.createVersionLocalization(version.id, loc.locale, fields),
        });
      }
    }
  }
  for (const locale of new Set([...infoLocs.keys(), ...versionLocs.keys()])) {
    notes.push(`note: live locale ${locale} has no folder in the metadata dir; left unchanged`);
  }

  if (meta.copyright !== undefined && meta.copyright !== version.copyright) {
    const line = `${v} ${describeFieldChange('copyright', version.copyright, meta.copyright)}`;
    if (!versionEditable) blocked.push(`${line} (${v} is ${version.state})`);
    else changes.push({ describe: line, apply: () => api.updateVersion(version.id, { copyright: meta.copyright }) });
  }

  const merged = { ...info.categories, ...meta.categories };
  for (const problem of checkCategories(merged)) blocked.push(`categories: ${problem} (local files merged with live ${info.state} appInfo)`);
  const catDiff = CATEGORY_SLOTS.filter((slot) => meta.categories[slot] !== undefined && meta.categories[slot] !== info.categories[slot]);
  if (catDiff.length) {
    const lines = catDiff.map((slot) => `categories ${describeFieldChange(slot, info.categories[slot], meta.categories[slot]!)}`);
    if (!infoEditable) {
      lines.forEach(infoBlocked);
    } else {
      const update = Object.fromEntries(catDiff.map((slot) => [slot, meta.categories[slot]!]));
      changes.push({ describe: lines.join('\n  '), apply: () => api.updateAppInfoCategories(info.id, update) });
    }
  }

  if (meta.review) {
    const have: ReviewDetail | undefined = version.reviewDetailId ? await api.getReviewDetail(version.reviewDetailId) : undefined;
    const want: Partial<ReviewDetailFields> = { ...meta.review };
    const user = meta.review.demoAccountName;
    if (user !== undefined) {
      want.demoAccountRequired = user !== '';
      if (user === '') delete want.demoAccountName;
      else {
        const password = demoPassword();
        if (password !== undefined) want.demoAccountPassword = password;
        else if (!have?.demoAccountPassword) notes.push('note: demo_user.txt is set but no demoPasswordKey is configured and App Store Connect has no demo password');
      }
    }
    const diff: Diff<ReviewDetailFields> = [];
    for (const d of diffFields<ReviewDetailFields>({ ...want, demoAccountRequired: undefined }, have)) {
      diff.push(d.field === 'demoAccountPassword' ? { ...d, secret: true } : d.field === 'notes' ? { ...d, lengthOnly: true } : d);
    }
    if (want.demoAccountRequired !== undefined && want.demoAccountRequired !== (have?.demoAccountRequired ?? false)) {
      diff.push({ field: 'demoAccountRequired', before: String(have?.demoAccountRequired ?? false), after: String(want.demoAccountRequired) });
    }
    if (diff.length) {
      const lines = diff.map((d) => `${v} review information ${have ? 'update' : 'add'} ${describeDiff(d)}`);
      if (!versionEditable) {
        blocked.push(...lines.map((l) => `${l} (${v} is ${version.state})`));
      } else {
        const fields: Partial<ReviewDetailFields> = {};
        for (const d of diff) (fields as Record<string, unknown>)[d.field] = (want as Record<string, unknown>)[d.field];
        changes.push({
          describe: lines.join('\n  '),
          apply: () => (have ? api.updateReviewDetail(have.id, fields) : api.createReviewDetail(version.id, fields)),
        });
      }
    }
  }

  return { changes, blocked, notes };
}

export interface PushListingOptions extends MutationOptions {
  version?: string;
  run?: Runner;
  env?: NodeJS.ProcessEnv;
}

export async function pushListing(s: Session, root: string, opts: PushListingOptions): Promise<Outcome> {
  const meta = readMetadata(root);
  lintListing(meta);
  if (meta.locales.some((l) => l.version.whatsNew !== undefined)) {
    s.io.err('note: release_notes.txt is not pushed by push-listing; use `appstore notes`');
  }
  await openApp(s);
  if (meta.locales.length && !meta.locales.some((l) => l.locale === s.config.defaultLocale)) {
    throw new AscCliError(`no folder for defaultLocale ${s.config.defaultLocale} in ${root}`);
  }

  let password: string | undefined;
  let passwordRead = false;
  const demoPassword = () => {
    if (!passwordRead && s.config.demoPasswordKey) password = readSecret(s.config.demoPasswordKey, opts.env, opts.run).value;
    passwordRead = true;
    return password;
  };

  const plan = await planListing({ s, meta, wantedVersion: opts.version, demoPassword });
  for (const n of plan.notes) s.io.out(n);
  if (plan.blocked.length) {
    throw new AscCliError(`these differences cannot be pushed now:\n  - ${plan.blocked.join('\n  - ')}`);
  }
  return runPlan(s.io, opts, plan.changes, async () => {
    const again = await planListing({ s, meta, wantedVersion: opts.version, demoPassword });
    return [...again.blocked, ...again.changes.map((c) => c.describe)];
  });
}
