import type { AppInfo, Version } from '../api';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { AscCliError } from '../errors';
import { LOCALE_RE, type MetadataSnapshot, PULL_MANIFEST, type PulledImage, SCREENSHOTS_DIR, writeMetadata, writeScreenshotSet } from '../metadata';
import { EDITABLE_STATES, LIVE_STATE, openApp, pickVersions, type Session, targetVersion } from '../session';
import { previewNotes } from './pushScreenshots';

const isLiveInfo = (i: AppInfo) => i.state === LIVE_STATE;
const isEditableInfo = (i: AppInfo) => EDITABLE_STATES.has(i.state);
const isInFlightInfo = (i: AppInfo) => !isLiveInfo(i) && !isEditableInfo(i) && i.state !== 'REPLACED_WITH_NEW_INFO';

/**
 * The appInfo that goes with a version: the editable one for an editable version, the live one for the
 * live version, the one in review for a version in review.
 */
export function appInfoFor(infos: AppInfo[], version: Version): AppInfo {
  if (infos.length === 0) throw new AscCliError('App Store Connect returned no appInfos for the app');
  const order = EDITABLE_STATES.has(version.state)
    ? [isEditableInfo, isInFlightInfo, isLiveInfo]
    : version.state === LIVE_STATE
      ? [isLiveInfo]
      : [isInFlightInfo, isLiveInfo];
  for (const pred of order) {
    const found = infos.filter(pred);
    if (found.length > 1) throw new AscCliError(`more than one appInfo in states ${found.map((i) => i.state).join(', ')}`);
    if (found[0]) return found[0];
  }
  throw new AscCliError(
    `no appInfo for version ${version.versionString} [${version.state}] among ${infos.map((i) => i.state).join(', ')}`,
  );
}

/** Image renditions App Store Connect serves at the original size: re-encoded, never the uploaded bytes. */
export function renditionUrl(templateUrl: string, width: number, height: number): string {
  return templateUrl.replace('{w}', String(width)).replace('{h}', String(height)).replace('{f}', 'png');
}

/**
 * Reads everything first, then writes, so a failed pull leaves the dir untouched. Text comes from the
 * editable version (else the live one, or --version); screenshots only with --screenshots.
 */
export async function pull(s: Session, root: string, opts: { version?: string; screenshots?: boolean }): Promise<void> {
  await openApp(s);
  const versions = await s.api.listVersions();
  const version = targetVersion(versions, opts.version, { allowLive: true });
  const { editable } = pickVersions(versions);
  if (!editable && opts.version === undefined) s.io.err(`note: no editable version; pulling live version ${version.versionString}`);
  const info = appInfoFor(await s.api.listAppInfos(), version);
  const infoLocs = await s.api.listAppInfoLocalizations(info.id);
  const versionLocs = await s.api.listVersionLocalizations(version.id);
  if (infoLocs.length === 0 && versionLocs.length === 0) {
    throw new AscCliError(`App Store Connect returned no localizations for version ${version.versionString}: nothing to pull`);
  }

  let review: MetadataSnapshot['review'];
  let demoRequiredNoName = false;
  if (version.reviewDetailId) {
    const d = await s.api.getReviewDetail(version.reviewDetailId);
    // An empty demo_user.txt means "demo account off", so "required, no name" gets no file at all.
    demoRequiredNoName = d.demoAccountRequired && d.demoAccountName === '';
    review = {
      contactFirstName: d.contactFirstName,
      contactLastName: d.contactLastName,
      contactPhone: d.contactPhone,
      contactEmail: d.contactEmail,
      demoAccountName: demoRequiredNoName ? undefined : d.demoAccountRequired ? d.demoAccountName : '',
      notes: d.notes,
    };
  }

  const shots: { locale: string; group: string; images: PulledImage[] }[] = [];
  const previews = opts.screenshots ? await previewNotes(s, versionLocs) : [];
  if (opts.screenshots) {
    for (const loc of versionLocs) {
      const groups = new Map<string, PulledImage[]>();
      for (const p of await s.api.listScreenshotPlacements(loc.id)) {
        const img = p.image;
        if (!img.templateUrl || !img.width || !img.height) {
          throw new AscCliError(`${loc.locale}/${p.group}: image ${img.id} (${img.fileName}) has no downloadable asset yet (state ${img.state})`);
        }
        const list = groups.get(p.group) ?? [];
        const stem = img.fileName.replace(/\.[^.]+$/, '') || img.id;
        list.push({
          name: `${String(list.length + 1).padStart(2, '0')}-${stem}.png`,
          data: await s.api.download(renditionUrl(img.templateUrl, img.width, img.height)),
          imageId: img.id,
          fileName: img.fileName,
          fileSize: img.fileSize,
        });
        groups.set(p.group, list);
      }
      for (const [group, images] of groups) shots.push({ locale: loc.locale, group, images });
    }
  }

  const locales = [...new Set([...infoLocs.map((l) => l.locale), ...versionLocs.map((l) => l.locale)])].sort();
  const snap: MetadataSnapshot = {
    locales: locales.map((locale) => {
      const i = infoLocs.find((l) => l.locale === locale);
      const v = versionLocs.find((l) => l.locale === locale);
      return {
        locale,
        appInfo: i && { name: i.name, subtitle: i.subtitle, privacyPolicyUrl: i.privacyPolicyUrl },
        version: v && {
          description: v.description,
          keywords: v.keywords,
          promotionalText: v.promotionalText,
          marketingUrl: v.marketingUrl,
          supportUrl: v.supportUrl,
          whatsNew: v.whatsNew,
        },
      };
    }),
    copyright: version.copyright,
    categories: info.categories,
    review,
  };

  writeMetadata(root, snap);
  const pulled = new Set(snap.locales.map((l) => l.locale));
  for (const name of existsSync(root) ? readdirSync(root) : []) {
    if (LOCALE_RE.test(name) && !pulled.has(name) && statSync(join(root, name)).isDirectory()) {
      s.io.err(`note: local locale ${name}/ is not live on version ${version.versionString}; left in place (push-listing would add it)`);
    }
  }
  for (const l of snap.locales) {
    s.io.out(`${l.locale}: ${[l.appInfo && 'app info', l.version && `version ${version.versionString}`].filter(Boolean).join(' + ')} written`);
  }
  if (!review) s.io.out(`version ${version.versionString} has no review details: review_information/ not written`);
  if (demoRequiredNoName) {
    s.io.err(
      'note: the App Review demo account is required but has no user name: review_information/demo_user.txt not written, ' +
        'so push-listing leaves the demo account alone. Put the user name in it to manage the demo account.',
    );
  }
  let imageCount = 0;
  for (const set of shots) {
    writeScreenshotSet(root, set.locale, set.group, set.images);
    imageCount += set.images.length;
    s.io.out(`screenshots/${set.locale}/${set.group}: ${set.images.length} rendition(s)`);
  }
  if (opts.screenshots) {
    const pulledGroups = new Set(shots.map((x) => `${x.locale}/${x.group}`));
    const base = join(root, SCREENSHOTS_DIR);
    for (const locale of existsSync(base) ? readdirSync(base) : []) {
      if (locale.startsWith('.') || !statSync(join(base, locale)).isDirectory()) continue;
      for (const group of readdirSync(join(base, locale))) {
        if (group.startsWith('.')) continue;
        if (!pulledGroups.has(`${locale}/${group}`) && statSync(join(base, locale, group)).isDirectory()) {
          s.io.err(`note: local screenshots/${locale}/${group}/ is not live on version ${version.versionString}; left in place (push-screenshots would upload it)`);
        }
      }
    }
    for (const n of previews) s.io.err(n);
    s.io.err(
      `note: screenshots are re-encoded renditions, not the uploaded files. Each group's ${PULL_MANIFEST} maps them to the live ` +
        'images, so push-screenshots keeps a live image while its file is unchanged; an edited or new file is uploaded.',
    );
  }
  s.io.out(
    `pulled ${snap.locales.length} locale(s) of version ${version.versionString} [${version.state}] (appInfo ${info.state})` +
      `${opts.screenshots ? `, ${imageCount} screenshot(s)` : ''} into ${root}`,
  );
}
