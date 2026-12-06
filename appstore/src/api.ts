import { AscCliError, AscUnreadResultError } from './errors';
import type { AscHttp, Resource, UploadOperation } from './http';

export const PLATFORM = 'IOS';

export interface App {
  id: string;
  name: string;
  bundleId: string;
  primaryLocale: string;
}

export interface Build {
  id: string;
  version: string;
  processingState?: string;
  expired?: boolean;
  uploadedDate?: string;
  buildAudienceType?: string;
}

export interface PhasedRelease {
  id: string;
  state: string;
  startDate?: string;
  currentDayNumber?: number;
  totalPauseDuration?: number;
}

export type ReleaseType = 'MANUAL' | 'AFTER_APPROVAL' | 'SCHEDULED';

export interface Version {
  id: string;
  versionString: string;
  platform: string;
  /** appVersionState. */
  state: string;
  releaseType?: string;
  earliestReleaseDate?: string;
  copyright: string;
  createdDate?: string;
  build?: Build;
  phasedRelease?: PhasedRelease;
  reviewDetailId?: string;
}

export const CATEGORY_SLOTS = [
  'primaryCategory',
  'primarySubcategoryOne',
  'primarySubcategoryTwo',
  'secondaryCategory',
  'secondarySubcategoryOne',
  'secondarySubcategoryTwo',
] as const;
export type CategorySlot = (typeof CATEGORY_SLOTS)[number];
/** Category id per slot; '' when the slot is empty. */
export type Categories = Record<CategorySlot, string>;

export interface AppInfo {
  id: string;
  state: string;
  categories: Categories;
}

/** Text fields are '' when App Store Connect has no value (null). */
export interface AppInfoLocalization {
  id: string;
  locale: string;
  name: string;
  subtitle: string;
  privacyPolicyUrl: string;
}
export type AppInfoFields = Omit<AppInfoLocalization, 'id' | 'locale'>;

export interface VersionLocalization {
  id: string;
  locale: string;
  description: string;
  keywords: string;
  promotionalText: string;
  marketingUrl: string;
  supportUrl: string;
  whatsNew: string;
}
export type VersionLocalizationFields = Omit<VersionLocalization, 'id' | 'locale'>;

export interface ReviewDetail {
  id: string;
  contactFirstName: string;
  contactLastName: string;
  contactPhone: string;
  contactEmail: string;
  demoAccountName: string;
  demoAccountPassword: string;
  demoAccountRequired: boolean;
  notes: string;
}
export type ReviewDetailFields = Omit<ReviewDetail, 'id'>;

export interface ReviewSubmission {
  id: string;
  state: string;
  platform?: string;
  submittedDate?: string;
  versionId?: string;
}

export interface ReviewSubmissionItem {
  id: string;
  state?: string;
  versionId?: string;
}

export interface ImageSpec {
  specId: string;
  shortName: string;
  minWidth: number;
  maxWidth: number;
  minHeight: number;
  maxHeight: number;
  alphaAllowed: boolean;
  fileExtensions: string[];
  maxFileSize?: number;
}

export interface ScreenshotGroup {
  id: string;
  maxCount: number;
  specs: ImageSpec[];
}

export interface RefData {
  /** APP_SCREENSHOT placement groups of App Store versions, by placementGroupId. */
  screenshotGroups: Map<string, ScreenshotGroup>;
}

export interface LibraryImage {
  id: string;
  fileName: string;
  fileSize: number;
  referenceName: string;
  state: string;
  stateDetails: string[];
  width?: number;
  height?: number;
  templateUrl?: string;
}

export interface Placement {
  id: string;
  group: string;
  state: string;
  image: LibraryImage;
}

/** An APP_PREVIEW placement, read only to say it is not managed. group is undefined when none is given. */
export interface PreviewPlacement {
  id: string;
  group?: string;
}

/**
 * The subset of the App Store Connect API (v4.6.1) this CLI uses, for one app.
 * Every method throws on an API failure; an empty list is always a real, successful empty.
 * Methods below the "writes" line are the only ones that change App Store Connect.
 */
export interface AscApi {
  getApp(): Promise<App>;
  /** Newest first, App Store (iOS) versions only. */
  /** Every iOS version of the app, newest first. */
  listVersions(): Promise<Version[]>;
  getVersion(versionId: string): Promise<Version>;
  listAppInfos(): Promise<AppInfo[]>;
  listAppInfoLocalizations(appInfoId: string): Promise<AppInfoLocalization[]>;
  listVersionLocalizations(versionId: string): Promise<VersionLocalization[]>;
  getReviewDetail(reviewDetailId: string): Promise<ReviewDetail>;
  /** Builds with this build number (CFBundleVersion) under this version string. */
  findBuilds(buildNumber: string, versionString: string): Promise<Build[]>;
  listReviewSubmissions(): Promise<ReviewSubmission[]>;
  listReviewSubmissionItems(submissionId: string): Promise<ReviewSubmissionItem[]>;
  getReviewSubmission(submissionId: string): Promise<ReviewSubmission>;
  getAssetLibraryId(): Promise<string>;
  getRefData(): Promise<RefData>;
  /** APP_SCREENSHOT placements of a version localization, in display order within each group. */
  listScreenshotPlacements(versionLocalizationId: string): Promise<Placement[]>;
  /** APP_PREVIEW placements (app preview videos) of a version localization. */
  listPreviewPlacements(versionLocalizationId: string): Promise<PreviewPlacement[]>;
  getImage(imageId: string): Promise<LibraryImage>;
  download(url: string): Promise<Buffer>;

  // writes
  createVersion(versionString: string, buildId: string | undefined): Promise<Version>;
  setVersionBuild(versionId: string, buildId: string): Promise<void>;
  updateVersion(versionId: string, attrs: { copyright?: string; releaseType?: ReleaseType; earliestReleaseDate?: string | null }): Promise<void>;
  updateAppInfoCategories(appInfoId: string, categories: Partial<Categories>): Promise<void>;
  createAppInfoLocalization(appInfoId: string, locale: string, fields: Partial<AppInfoFields>): Promise<void>;
  updateAppInfoLocalization(id: string, fields: Partial<AppInfoFields>): Promise<void>;
  createVersionLocalization(versionId: string, locale: string, fields: Partial<VersionLocalizationFields>): Promise<void>;
  updateVersionLocalization(id: string, fields: Partial<VersionLocalizationFields>): Promise<void>;
  createReviewDetail(versionId: string, fields: Partial<ReviewDetailFields>): Promise<void>;
  updateReviewDetail(id: string, fields: Partial<ReviewDetailFields>): Promise<void>;
  createReviewSubmission(): Promise<ReviewSubmission>;
  addReviewSubmissionItem(submissionId: string, versionId: string): Promise<void>;
  submitReviewSubmission(submissionId: string): Promise<ReviewSubmission>;
  /** Marks an item App Review rejected as resolved, so its UNRESOLVED_ISSUES submission can be submitted again. */
  resolveReviewSubmissionItem(itemId: string): Promise<ReviewSubmissionItem>;
  createPhasedRelease(versionId: string): Promise<PhasedRelease>;
  updatePhasedRelease(id: string, state: 'ACTIVE' | 'PAUSED' | 'COMPLETE'): Promise<PhasedRelease>;
  deletePhasedRelease(id: string): Promise<void>;
  createReleaseRequest(versionId: string): Promise<void>;
  /** Creates the image, sends its bytes, marks it uploaded. Resolves to the new image (not yet processed). */
  uploadImage(libraryId: string, fileName: string, referenceName: string, data: Buffer): Promise<LibraryImage>;
  createScreenshotPlacement(versionLocalizationId: string, group: string, imageId: string): Promise<Placement>;
  deletePlacement(placementId: string): Promise<void>;
  orderPlacements(versionLocalizationId: string, group: string, placementIds: string[]): Promise<void>;
}

export const WRITE_METHODS = [
  'createVersion',
  'setVersionBuild',
  'updateVersion',
  'updateAppInfoCategories',
  'createAppInfoLocalization',
  'updateAppInfoLocalization',
  'createVersionLocalization',
  'updateVersionLocalization',
  'createReviewDetail',
  'updateReviewDetail',
  'createReviewSubmission',
  'addReviewSubmissionItem',
  'submitReviewSubmission',
  'resolveReviewSubmissionItem',
  'createPhasedRelease',
  'updatePhasedRelease',
  'deletePhasedRelease',
  'createReleaseRequest',
  'uploadImage',
  'createScreenshotPlacement',
  'deletePlacement',
  'orderPlacements',
] as const satisfies readonly (keyof AscApi)[];

// ---- mapping helpers ----

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const optStr = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const optNum = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
const attrs = (r: Resource): Record<string, unknown> => r.attributes ?? {};

function relId(r: Resource, name: string): string | undefined {
  const d = r.relationships?.[name]?.data;
  return d && !Array.isArray(d) ? d.id : undefined;
}

/**
 * The id of a to-one relationship the request asked to include: undefined when App Store Connect says
 * there is none (data: null), an error when the relationship or its data is missing from the response.
 */
function includedRelId(r: Resource, name: string): string | undefined {
  const rel = r.relationships?.[name];
  if (!rel || !('data' in rel)) throw new AscCliError(`${r.type} ${r.id}: relationship ${name} missing from the response`);
  const d = rel.data;
  if (Array.isArray(d)) throw new AscCliError(`${r.type} ${r.id}: relationship ${name} is a list, expected one`);
  return d ? d.id : undefined;
}

function relIds(r: Resource, name: string): string[] {
  const d = r.relationships?.[name]?.data;
  return Array.isArray(d) ? d.map((x) => x.id) : [];
}

function findIncluded(included: Resource[], type: string, id: string | undefined): Resource | undefined {
  return id === undefined ? undefined : included.find((i) => i.type === type && i.id === id);
}

function need(value: string | undefined, what: string): string {
  if (!value) throw new AscCliError(`App Store Connect returned no ${what}`);
  return value;
}

export function toBuild(r: Resource): Build {
  const a = attrs(r);
  return {
    id: r.id,
    version: need(optStr(a.version), `version for build ${r.id}`),
    processingState: optStr(a.processingState),
    expired: typeof a.expired === 'boolean' ? a.expired : undefined,
    uploadedDate: optStr(a.uploadedDate),
    buildAudienceType: optStr(a.buildAudienceType),
  };
}

export function toPhasedRelease(r: Resource): PhasedRelease {
  const a = attrs(r);
  return {
    id: r.id,
    state: need(optStr(a.phasedReleaseState), `phasedReleaseState for ${r.id}`),
    startDate: optStr(a.startDate),
    currentDayNumber: optNum(a.currentDayNumber),
    totalPauseDuration: optNum(a.totalPauseDuration),
  };
}

/**
 * A version and, when the response included them, its build and phased release. A relationship that
 * names an id the response did not include is an error, never "none".
 */
export function toVersion(r: Resource, included: Resource[]): Version {
  const a = attrs(r);
  const buildId = includedRelId(r, 'build');
  const phasedId = includedRelId(r, 'appStoreVersionPhasedRelease');
  const build = findIncluded(included, 'builds', buildId);
  const phased = findIncluded(included, 'appStoreVersionPhasedReleases', phasedId);
  if (buildId && !build) throw new AscCliError(`version ${r.id}: build ${buildId} missing from the response`);
  if (phasedId && !phased) throw new AscCliError(`version ${r.id}: phased release ${phasedId} missing from the response`);
  return {
    id: r.id,
    versionString: need(optStr(a.versionString), `versionString for version ${r.id}`),
    platform: str(a.platform),
    state: need(optStr(a.appVersionState) ?? optStr(a.appStoreState), `state for version ${r.id}`),
    releaseType: optStr(a.releaseType),
    earliestReleaseDate: optStr(a.earliestReleaseDate),
    copyright: str(a.copyright),
    createdDate: optStr(a.createdDate),
    build: build && toBuild(build),
    phasedRelease: phased && toPhasedRelease(phased),
    reviewDetailId: includedRelId(r, 'appStoreReviewDetail'),
  };
}

export function toImage(r: Resource): LibraryImage {
  const a = attrs(r);
  const asset = (a.imageAsset ?? {}) as Record<string, unknown>;
  const details = Array.isArray(a.stateDetails) ? (a.stateDetails as { code?: string; description?: string }[]) : [];
  return {
    id: r.id,
    fileName: str(a.fileName),
    fileSize: optNum(a.fileSize) ?? -1,
    referenceName: str(a.referenceName),
    state: need(optStr(a.state), `state for image ${r.id}`),
    stateDetails: details.map((d) => [d.code, d.description].filter(Boolean).join(': ')),
    width: optNum(asset.width),
    height: optNum(asset.height),
    templateUrl: optStr(asset.templateUrl),
  };
}

export function toRefData(r: Resource): RefData {
  const a = attrs(r) as {
    features?: { featureId?: string; placementPolicies?: { placementType?: string; groupLimits?: { groupIds?: string[]; maxCount?: number }[] }[] }[];
    imageSpecs?: {
      specId?: string;
      shortName?: string;
      dimensions?: { minWidth?: number; maxWidth?: number; minHeight?: number; maxHeight?: number };
      alphaAllowed?: boolean;
      fileExtensions?: string[];
      maxFileSize?: number;
      compatiblePlacementTypes?: string[];
    }[];
    placementTypes?: { placementTypeId?: string; specMappings?: { placementGroupId?: string; specs?: string[] }[] }[];
  };
  const specs = new Map<string, ImageSpec>();
  for (const s of a.imageSpecs ?? []) {
    const d = s.dimensions;
    if (!s.specId || !d || d.minWidth === undefined || d.maxWidth === undefined || d.minHeight === undefined || d.maxHeight === undefined) continue;
    if (!(s.compatiblePlacementTypes ?? []).includes('APP_SCREENSHOT')) continue;
    specs.set(s.specId, {
      specId: s.specId,
      shortName: s.shortName ?? s.specId,
      minWidth: d.minWidth,
      maxWidth: d.maxWidth,
      minHeight: d.minHeight,
      maxHeight: d.maxHeight,
      alphaAllowed: s.alphaAllowed === true,
      fileExtensions: (s.fileExtensions ?? []).map((e) => e.toLowerCase()),
      maxFileSize: s.maxFileSize,
    });
  }
  const limits = new Map<string, number>();
  const feature = (a.features ?? []).find((f) => f.featureId === 'APP_STORE_VERSIONS');
  for (const p of feature?.placementPolicies ?? []) {
    if (p.placementType !== 'APP_SCREENSHOT') continue;
    for (const g of p.groupLimits ?? []) for (const id of g.groupIds ?? []) if (g.maxCount !== undefined) limits.set(id, g.maxCount);
  }
  const groups = new Map<string, ScreenshotGroup>();
  const mapping = (a.placementTypes ?? []).find((t) => t.placementTypeId === 'APP_SCREENSHOT');
  for (const m of mapping?.specMappings ?? []) {
    if (!m.placementGroupId) continue;
    const maxCount = limits.get(m.placementGroupId);
    if (maxCount === undefined) continue;
    const groupSpecs = (m.specs ?? []).map((id) => specs.get(id)).filter((s): s is ImageSpec => s !== undefined);
    if (groupSpecs.length) groups.set(m.placementGroupId, { id: m.placementGroupId, maxCount, specs: groupSpecs });
  }
  if (groups.size === 0) {
    throw new AscCliError('appAssetLibraryRefData has no APP_SCREENSHOT placement groups for App Store versions');
  }
  return { screenshotGroups: groups };
}

const nullIfEmpty = (v: string | undefined) => (v === undefined ? undefined : v === '' ? null : v);

function nullable<T extends Record<string, unknown>>(fields: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    out[k] = typeof v === 'string' ? nullIfEmpty(v) : v;
  }
  return out;
}

const ref = (type: string, id: string) => ({ data: { type, id } });

export const IMAGE_POLL_MS = 2000;

export function createAscApi(http: AscHttp, appId: string): AscApi {
  const app = `/v1/apps/${encodeURIComponent(appId)}`;
  const versionIncludes = { include: 'build,appStoreVersionPhasedRelease,appStoreReviewDetail' };

  return {
    async getApp() {
      const { data } = await http.getOne(app, { 'fields[apps]': 'name,bundleId,primaryLocale' });
      if (!data) throw new AscCliError(`app ${appId}: App Store Connect returned no app`);
      const a = attrs(data);
      return {
        id: data.id,
        name: str(a.name),
        bundleId: need(optStr(a.bundleId), `bundleId for app ${appId}`),
        primaryLocale: need(optStr(a.primaryLocale), `primaryLocale for app ${appId}`),
      };
    },

    async listVersions() {
      const res = await http.getAll(`${app}/appStoreVersions`, { 'filter[platform]': PLATFORM, limit: 200, ...versionIncludes });
      const versions = res.data.map((v) => toVersion(v, res.included));
      return versions.sort((a, b) => (b.createdDate ?? '').localeCompare(a.createdDate ?? ''));
    },

    async getVersion(versionId) {
      const { data, included } = await http.getOne(`/v1/appStoreVersions/${versionId}`, versionIncludes);
      if (!data) throw new AscCliError(`version ${versionId} not found`);
      return toVersion(data, included);
    },

    async listAppInfos() {
      const { data } = await http.getAll(`${app}/appInfos`, { include: CATEGORY_SLOTS.join(',') });
      return data.map((r) => {
        const categories = {} as Categories;
        for (const slot of CATEGORY_SLOTS) categories[slot] = includedRelId(r, slot) ?? '';
        return { id: r.id, state: need(optStr(attrs(r).state), `state for appInfo ${r.id}`), categories };
      });
    },

    async listAppInfoLocalizations(appInfoId) {
      const { data } = await http.getAll(`/v1/appInfos/${appInfoId}/appInfoLocalizations`, { limit: 200 });
      return data.map((r) => {
        const a = attrs(r);
        return {
          id: r.id,
          locale: need(optStr(a.locale), `locale for appInfoLocalization ${r.id}`),
          name: str(a.name),
          subtitle: str(a.subtitle),
          privacyPolicyUrl: str(a.privacyPolicyUrl),
        };
      });
    },

    async listVersionLocalizations(versionId) {
      const { data } = await http.getAll(`/v1/appStoreVersions/${versionId}/appStoreVersionLocalizations`, { limit: 200 });
      return data.map((r) => {
        const a = attrs(r);
        return {
          id: r.id,
          locale: need(optStr(a.locale), `locale for appStoreVersionLocalization ${r.id}`),
          description: str(a.description),
          keywords: str(a.keywords),
          promotionalText: str(a.promotionalText),
          marketingUrl: str(a.marketingUrl),
          supportUrl: str(a.supportUrl),
          whatsNew: str(a.whatsNew),
        };
      });
    },

    async getReviewDetail(reviewDetailId) {
      const { data } = await http.getOne(`/v1/appStoreReviewDetails/${reviewDetailId}`);
      if (!data) throw new AscCliError(`review detail ${reviewDetailId} not found`);
      const a = attrs(data);
      return {
        id: data.id,
        contactFirstName: str(a.contactFirstName),
        contactLastName: str(a.contactLastName),
        contactPhone: str(a.contactPhone),
        contactEmail: str(a.contactEmail),
        demoAccountName: str(a.demoAccountName),
        demoAccountPassword: str(a.demoAccountPassword),
        demoAccountRequired: a.demoAccountRequired === true,
        notes: str(a.notes),
      };
    },

    async findBuilds(buildNumber, versionString) {
      const { data } = await http.getAll('/v1/builds', {
        'filter[app]': appId,
        'filter[version]': buildNumber,
        'filter[preReleaseVersion.version]': versionString,
        'filter[preReleaseVersion.platform]': PLATFORM,
        limit: 50,
      });
      return data.map(toBuild);
    },

    async listReviewSubmissions() {
      const { data } = await http.getAll('/v1/reviewSubmissions', {
        'filter[app]': appId,
        'filter[platform]': PLATFORM,
        include: 'appStoreVersionForReview',
        limit: 200,
      });
      return data.map((r) => toSubmission(r, true));
    },

    async listReviewSubmissionItems(submissionId) {
      const { data } = await http.getAll(`/v1/reviewSubmissions/${submissionId}/items`, { include: 'appStoreVersion', limit: 200 });
      return data.map((r) => ({ id: r.id, state: optStr(attrs(r).state), versionId: includedRelId(r, 'appStoreVersion') }));
    },

    async getReviewSubmission(submissionId) {
      const { data } = await http.getOne(`/v1/reviewSubmissions/${submissionId}`, { include: 'appStoreVersionForReview' });
      if (!data) throw new AscCliError(`review submission ${submissionId} not found`);
      return toSubmission(data, true);
    },

    async getAssetLibraryId() {
      const { data } = await http.getOne(`${app}/assetLibrary`);
      if (!data) throw new AscCliError(`app ${appId} has no asset library`);
      return data.id;
    },

    async getRefData() {
      const { data } = await http.getAll('/v1/appAssetLibraryRefData');
      const [first] = data;
      if (!first) throw new AscCliError('App Store Connect returned no appAssetLibraryRefData');
      return toRefData(first);
    },

    async listScreenshotPlacements(versionLocalizationId) {
      const { data, included } = await http.getAll(`/v1/appStoreVersionLocalizations/${versionLocalizationId}/placements`, {
        'filter[placementType]': 'APP_SCREENSHOT',
        sort: 'placementGroupPosition',
        include: 'image',
        limit: 200,
      });
      return data.map((p) => {
        const imageId = includedRelId(p, 'image');
        const image = findIncluded(included, 'appAssetLibraryImages', imageId);
        if (!image) throw new AscCliError(`placement ${p.id}: its image ${imageId ?? '(none)'} is missing from the response`);
        const a = attrs(p);
        return {
          id: p.id,
          group: need(optStr(a.placementGroup), `placementGroup for placement ${p.id}`),
          state: str(a.state),
          image: toImage(image),
        };
      });
    },

    async listPreviewPlacements(versionLocalizationId) {
      const { data } = await http.getAll(`/v1/appStoreVersionLocalizations/${versionLocalizationId}/placements`, {
        'filter[placementType]': 'APP_PREVIEW',
        limit: 200,
      });
      return data
        .filter((p) => (optStr(attrs(p).placementType) ?? 'APP_PREVIEW') === 'APP_PREVIEW')
        .map((p) => ({ id: p.id, group: optStr(attrs(p).placementGroup) }));
    },

    async getImage(imageId) {
      const { data } = await http.getOne(`/v1/appAssetLibraryImages/${imageId}`);
      if (!data) throw new AscCliError(`image ${imageId} not found`);
      return toImage(data);
    },

    download: (url) => http.download(url),

    async createVersion(versionString, buildId) {
      const created = await http.write('POST', '/v1/appStoreVersions', {
        data: {
          type: 'appStoreVersions',
          attributes: { platform: PLATFORM, versionString },
          relationships: { app: ref('apps', appId), ...(buildId ? { build: ref('builds', buildId) } : {}) },
        },
      });
      if (!created) throw new AscCliError('POST /v1/appStoreVersions returned no version');
      return this.getVersion(created.id);
    },

    async setVersionBuild(versionId, buildId) {
      await http.write('PATCH', `/v1/appStoreVersions/${versionId}/relationships/build`, { data: { type: 'builds', id: buildId } });
    },

    async updateVersion(versionId, a) {
      await http.write('PATCH', `/v1/appStoreVersions/${versionId}`, {
        data: { type: 'appStoreVersions', id: versionId, attributes: a },
      });
    },

    async updateAppInfoCategories(appInfoId, categories) {
      const relationships: Record<string, unknown> = {};
      for (const [slot, id] of Object.entries(categories)) {
        if (id === undefined) continue;
        relationships[slot] = { data: id === '' ? null : { type: 'appCategories', id } };
      }
      await http.write('PATCH', `/v1/appInfos/${appInfoId}`, { data: { type: 'appInfos', id: appInfoId, relationships } });
    },

    async createAppInfoLocalization(appInfoId, locale, fields) {
      await http.write('POST', '/v1/appInfoLocalizations', {
        data: {
          type: 'appInfoLocalizations',
          attributes: { locale, ...nullable(fields) },
          relationships: { appInfo: ref('appInfos', appInfoId) },
        },
      });
    },

    async updateAppInfoLocalization(id, fields) {
      await http.write('PATCH', `/v1/appInfoLocalizations/${id}`, {
        data: { type: 'appInfoLocalizations', id, attributes: nullable(fields) },
      });
    },

    async createVersionLocalization(versionId, locale, fields) {
      await http.write('POST', '/v1/appStoreVersionLocalizations', {
        data: {
          type: 'appStoreVersionLocalizations',
          attributes: { locale, ...nullable(fields) },
          relationships: { appStoreVersion: ref('appStoreVersions', versionId) },
        },
      });
    },

    async updateVersionLocalization(id, fields) {
      await http.write('PATCH', `/v1/appStoreVersionLocalizations/${id}`, {
        data: { type: 'appStoreVersionLocalizations', id, attributes: nullable(fields) },
      });
    },

    async createReviewDetail(versionId, fields) {
      await http.write('POST', '/v1/appStoreReviewDetails', {
        data: {
          type: 'appStoreReviewDetails',
          attributes: nullable(fields),
          relationships: { appStoreVersion: ref('appStoreVersions', versionId) },
        },
      });
    },

    async updateReviewDetail(id, fields) {
      await http.write('PATCH', `/v1/appStoreReviewDetails/${id}`, {
        data: { type: 'appStoreReviewDetails', id, attributes: nullable(fields) },
      });
    },

    async createReviewSubmission() {
      const created = await http.write('POST', '/v1/reviewSubmissions', {
        data: { type: 'reviewSubmissions', attributes: { platform: PLATFORM }, relationships: { app: ref('apps', appId) } },
      });
      if (!created) throw new AscCliError('POST /v1/reviewSubmissions returned no submission');
      return toSubmission(created, false);
    },

    async addReviewSubmissionItem(submissionId, versionId) {
      await http.write('POST', '/v1/reviewSubmissionItems', {
        data: {
          type: 'reviewSubmissionItems',
          relationships: {
            reviewSubmission: ref('reviewSubmissions', submissionId),
            appStoreVersion: ref('appStoreVersions', versionId),
          },
        },
      });
    },

    async submitReviewSubmission(submissionId) {
      const updated = await http.write('PATCH', `/v1/reviewSubmissions/${submissionId}`, {
        data: { type: 'reviewSubmissions', id: submissionId, attributes: { submitted: true } },
      });
      if (!updated) throw new AscUnreadResultError(`PATCH /v1/reviewSubmissions/${submissionId} returned no submission`, 'applied');
      try {
        return toSubmission(updated, false);
      } catch (err) {
        if (!(err instanceof AscCliError)) throw err;
        throw new AscUnreadResultError(err.message, 'applied');
      }
    },

    async resolveReviewSubmissionItem(itemId) {
      const updated = await http.write('PATCH', `/v1/reviewSubmissionItems/${itemId}`, {
        data: { type: 'reviewSubmissionItems', id: itemId, attributes: { resolved: true } },
      });
      if (!updated) throw new AscUnreadResultError(`PATCH /v1/reviewSubmissionItems/${itemId} returned no item`, 'applied');
      return { id: updated.id, state: optStr(attrs(updated).state), versionId: relId(updated, 'appStoreVersion') };
    },

    async createPhasedRelease(versionId) {
      const created = await http.write('POST', '/v1/appStoreVersionPhasedReleases', {
        data: {
          type: 'appStoreVersionPhasedReleases',
          attributes: { phasedReleaseState: 'INACTIVE' },
          relationships: { appStoreVersion: ref('appStoreVersions', versionId) },
        },
      });
      if (!created) throw new AscCliError('POST /v1/appStoreVersionPhasedReleases returned no phased release');
      return toPhasedRelease(created);
    },

    async updatePhasedRelease(id, state) {
      const updated = await http.write('PATCH', `/v1/appStoreVersionPhasedReleases/${id}`, {
        data: { type: 'appStoreVersionPhasedReleases', id, attributes: { phasedReleaseState: state } },
      });
      if (!updated) throw new AscCliError(`PATCH /v1/appStoreVersionPhasedReleases/${id} returned no phased release`);
      return toPhasedRelease(updated);
    },

    async deletePhasedRelease(id) {
      await http.write('DELETE', `/v1/appStoreVersionPhasedReleases/${id}`);
    },

    async createReleaseRequest(versionId) {
      await http.write('POST', '/v1/appStoreVersionReleaseRequests', {
        data: { type: 'appStoreVersionReleaseRequests', relationships: { appStoreVersion: ref('appStoreVersions', versionId) } },
      });
    },

    async uploadImage(libraryId, fileName, referenceName, data) {
      const created = await http.write('POST', '/v1/appAssetLibraryImages', {
        data: {
          type: 'appAssetLibraryImages',
          attributes: { fileName, fileSize: data.length, category: 'APP_SCREENSHOTS_AND_PREVIEWS', referenceName },
          relationships: { assetLibrary: ref('appAssetLibraries', libraryId) },
        },
      });
      if (!created) throw new AscCliError('POST /v1/appAssetLibraryImages returned no image');
      const ops = (attrs(created).uploadOperations ?? []) as UploadOperation[];
      if (!Array.isArray(ops) || ops.length === 0) {
        throw new AscCliError(`image ${created.id} (${fileName}): App Store Connect returned no upload operations`);
      }
      let covered = 0;
      const contiguous = [...ops]
        .sort((a, b) => a.offset - b.offset)
        .every((op) => {
          const ok = op.offset === covered && op.length > 0;
          covered += op.length;
          return ok;
        });
      if (!contiguous || covered !== data.length) {
        throw new AscCliError(
          `image ${created.id} (${fileName}): upload operations do not cover the ${data.length}-byte file exactly once`,
        );
      }
      for (const op of ops) await http.upload({ ...op, requestHeaders: op.requestHeaders ?? [] }, data);
      const updated = await http.write('PATCH', `/v1/appAssetLibraryImages/${created.id}`, {
        data: { type: 'appAssetLibraryImages', id: created.id, attributes: { uploaded: true } },
      });
      return toImage(updated ?? created);
    },

    async createScreenshotPlacement(versionLocalizationId, group, imageId) {
      const created = await http.write('POST', '/v1/appAssetLibraryPlacements', {
        data: {
          type: 'appAssetLibraryPlacements',
          attributes: { placementType: 'APP_SCREENSHOT', placementGroup: group },
          relationships: {
            image: ref('appAssetLibraryImages', imageId),
            appStoreVersionLocalization: ref('appStoreVersionLocalizations', versionLocalizationId),
          },
        },
      });
      if (!created) throw new AscCliError('POST /v1/appAssetLibraryPlacements returned no placement');
      return {
        id: created.id,
        group: str(attrs(created).placementGroup) || group,
        state: str(attrs(created).state),
        image: { id: imageId, fileName: '', fileSize: -1, referenceName: '', state: '', stateDetails: [] },
      };
    },

    async deletePlacement(placementId) {
      await http.write('DELETE', `/v1/appAssetLibraryPlacements/${placementId}`);
    },

    async orderPlacements(versionLocalizationId, group, placementIds) {
      const created = await http.write('POST', '/v1/appAssetLibraryPlacementOrderingRequests', {
        data: {
          type: 'appAssetLibraryPlacementOrderingRequests',
          attributes: { placementGroup: group },
          relationships: {
            orderedPlacements: { data: placementIds.map((id) => ({ type: 'appAssetLibraryPlacements', id })) },
            appStoreVersionLocalization: ref('appStoreVersionLocalizations', versionLocalizationId),
          },
        },
      });
      if (!created) throw new AscCliError('POST /v1/appAssetLibraryPlacementOrderingRequests returned no ordering request');
      const reported = created.relationships?.orderedPlacements;
      const ordered = relIds(created, 'orderedPlacements');
      if (reported && 'data' in reported && ordered.join(',') !== placementIds.join(',')) {
        throw new AscCliError(`ordering request ${created.id}: App Store Connect applied a different order`);
      }
    },
  };
}

/** `included`: the request asked to include appStoreVersionForReview, so its absence is an error. */
function toSubmission(r: Resource, included: boolean): ReviewSubmission {
  const a = attrs(r);
  return {
    id: r.id,
    state: need(optStr(a.state), `state for review submission ${r.id}`),
    platform: optStr(a.platform),
    submittedDate: optStr(a.submittedDate),
    versionId: included ? includedRelId(r, 'appStoreVersionForReview') : relId(r, 'appStoreVersionForReview'),
  };
}
