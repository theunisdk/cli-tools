import type {
  App,
  AppInfo,
  AppInfoFields,
  AppInfoLocalization,
  AscApi,
  Build,
  Categories,
  LibraryImage,
  PhasedRelease,
  Placement,
  PreviewPlacement,
  RefData,
  ReleaseType,
  ReviewDetail,
  ReviewDetailFields,
  ReviewSubmission,
  ReviewSubmissionItem,
  ScreenshotGroup,
  Version,
  VersionLocalization,
  VersionLocalizationFields,
} from '../../src/api';
import { AscApiError } from '../../src/errors';
import { inspectImage } from '../../src/imageinfo';
import { png } from './images';
import { WRITE_METHODS } from '../../src/api';

export type Method = keyof AscApi;

export interface Call {
  method: Method;
  args: unknown[];
}

export interface StoredBuild extends Build {
  versionString: string;
}

export interface StoredImage extends LibraryImage {
  data: Buffer;
}

export interface FakeSeed {
  app?: Partial<App>;
  versions?: Version[];
  builds?: StoredBuild[];
  appInfos?: AppInfo[];
  appInfoLocalizations?: Record<string, AppInfoLocalization[]>;
  versionLocalizations?: Record<string, VersionLocalization[]>;
  reviewDetails?: ReviewDetail[];
  submissions?: (ReviewSubmission & { items?: ReviewSubmissionItem[] })[];
  refData?: RefData;
  /** Live placements per version localization id, in display order within each group. */
  placements?: Record<string, { group: string; image: Partial<StoredImage> & { fileName: string; data?: Buffer } }[]>;
}

export const FAKE_APP: App = { id: '1234567890', name: 'Example', bundleId: 'com.example.app', primaryLocale: 'en-US' };

export const IPHONE_GROUP: ScreenshotGroup = {
  id: 'IPHONE_DYNAMIC_ISLAND_LARGE_PROFILE',
  maxCount: 10,
  specs: [
    { specId: 's1', shortName: 'i1290x2796a0', minWidth: 1290, maxWidth: 1290, minHeight: 2796, maxHeight: 2796, alphaAllowed: false, fileExtensions: ['.png', '.jpg', '.jpeg'], maxFileSize: 1_000_000 },
    { specId: 's2', shortName: 'i2796x1290a0', minWidth: 2796, maxWidth: 2796, minHeight: 1290, maxHeight: 1290, alphaAllowed: false, fileExtensions: ['.png', '.jpg', '.jpeg'], maxFileSize: 1_000_000 },
  ],
};
export const IPAD_GROUP: ScreenshotGroup = {
  id: 'IPAD_13_PROFILE',
  maxCount: 3,
  specs: [
    { specId: 's3', shortName: 'i2048x2732a0', minWidth: 2048, maxWidth: 2048, minHeight: 2732, maxHeight: 2732, alphaAllowed: false, fileExtensions: ['.png', '.jpg', '.jpeg'], maxFileSize: 1_000_000 },
  ],
};
export const FAKE_REF_DATA: RefData = {
  screenshotGroups: new Map([
    [IPHONE_GROUP.id, IPHONE_GROUP],
    [IPAD_GROUP.id, IPAD_GROUP],
  ]),
};

const clone = <T>(v: T): T => structuredClone(v);

/**
 * In-memory App Store Connect for one app. Writes apply at once (ASC has no edit transaction).
 * Every call is recorded, in order, before any injected failure is thrown.
 */
export class FakeAsc implements AscApi {
  readonly calls: Call[] = [];
  app: App;
  versions: Version[];
  builds: StoredBuild[];
  appInfos: AppInfo[];
  appInfoLocs: Map<string, AppInfoLocalization[]>;
  versionLocs: Map<string, VersionLocalization[]>;
  reviewDetails: Map<string, ReviewDetail>;
  submissions: ReviewSubmission[];
  items = new Map<string, ReviewSubmissionItem[]>();
  refData: RefData;
  libraryId = 'lib-1';
  images = new Map<string, StoredImage>();
  placements = new Map<string, Placement[]>();
  /** Live APP_PREVIEW placements per version localization id. */
  previewPlacements = new Map<string, PreviewPlacement[]>();
  /** Number of getImage polls before an uploaded image leaves UPLOAD_COMPLETE. */
  processingPolls = 1;
  /** State an uploaded image ends in once processed. */
  processedState = 'APPROVED';
  /** Makes orderPlacements silently keep the old order (an "ok" that did nothing). */
  ignoreOrdering = false;
  /** Makes resolveReviewSubmissionItem answer ok but leave the item REJECTED (an "ok" that did nothing). */
  ignoreResolve = false;
  private readonly failures = new Map<Method, { err: unknown; remaining: number }>();
  private readonly polls = new Map<string, number>();
  private next = 1;

  constructor(seed: FakeSeed = {}) {
    this.app = { ...FAKE_APP, ...seed.app };
    this.versions = clone(seed.versions ?? []);
    this.builds = clone(seed.builds ?? []);
    this.appInfos = clone(seed.appInfos ?? []);
    this.appInfoLocs = new Map(Object.entries(clone(seed.appInfoLocalizations ?? {})));
    this.versionLocs = new Map(Object.entries(clone(seed.versionLocalizations ?? {})));
    this.reviewDetails = new Map((seed.reviewDetails ?? []).map((d) => [d.id, clone(d)]));
    this.submissions = (seed.submissions ?? []).map(({ items, ...s }) => {
      this.items.set(s.id, clone(items ?? []));
      return clone(s);
    });
    this.refData = seed.refData ?? FAKE_REF_DATA;
    for (const [locId, list] of Object.entries(seed.placements ?? {})) {
      this.placements.set(
        locId,
        list.map(({ group, image }) => {
          const data = image.data ?? Buffer.from(image.fileName);
          const stored = this.storeImage({
            fileName: image.fileName,
            fileSize: image.fileSize ?? data.length,
            referenceName: image.referenceName ?? image.fileName,
            state: image.state ?? 'APPROVED',
            data,
          });
          return { id: this.id('pl'), group, state: 'ACTIVE', image: this.publicImage(stored) };
        }),
      );
    }
  }

  // ---- test helpers ----

  failOn(method: Method, err: unknown, times = Infinity): this {
    this.failures.set(method, { err, remaining: times });
    return this;
  }

  methods(): Method[] {
    return this.calls.map((c) => c.method);
  }

  callsTo(method: Method): Call[] {
    return this.calls.filter((c) => c.method === method);
  }

  /** The write calls made, in order. Empty means App Store Connect was not changed. */
  writes(): Method[] {
    return this.methods().filter((m) => (WRITE_METHODS as readonly string[]).includes(m));
  }

  version(versionString: string): Version {
    const v = this.versions.find((x) => x.versionString === versionString);
    if (!v) throw new Error(`fake: no version ${versionString}`);
    return v;
  }

  livePlacementNames(locId: string, group: string): string[] {
    return (this.placements.get(locId) ?? []).filter((p) => p.group === group).map((p) => p.image.fileName);
  }

  private id(prefix: string): string {
    return `${prefix}-${this.next++}`;
  }

  private record(method: Method, ...args: unknown[]): void {
    this.calls.push({ method, args: clone(args) });
    const f = this.failures.get(method);
    if (f && f.remaining > 0) {
      f.remaining--;
      throw f.err;
    }
  }

  private storeImage(img: Omit<StoredImage, 'id' | 'stateDetails' | 'width' | 'height' | 'templateUrl'>): StoredImage {
    const id = this.id('img');
    const info = inspectImage(img.data);
    const stored: StoredImage = {
      ...img,
      id,
      stateDetails: [],
      width: info?.width ?? 10,
      height: info?.height ?? 20,
      templateUrl: `https://img.fake/${id}/{w}x{h}bb.{f}`,
    };
    this.images.set(id, stored);
    return stored;
  }

  private publicImage(img: StoredImage): LibraryImage {
    const { data: _data, ...rest } = img;
    return { ...rest };
  }

  private mustVersion(id: string): Version {
    const v = this.versions.find((x) => x.id === id);
    if (!v) throw new Error(`fake: version ${id} does not exist`);
    return v;
  }

  // ---- reads ----

  async getApp(): Promise<App> {
    this.record('getApp');
    return { ...this.app };
  }

  async listVersions(): Promise<Version[]> {
    this.record('listVersions');
    return clone(this.versions);
  }

  async getVersion(versionId: string): Promise<Version> {
    this.record('getVersion', versionId);
    return clone(this.mustVersion(versionId));
  }

  async listAppInfos(): Promise<AppInfo[]> {
    this.record('listAppInfos');
    return clone(this.appInfos);
  }

  async listAppInfoLocalizations(appInfoId: string): Promise<AppInfoLocalization[]> {
    this.record('listAppInfoLocalizations', appInfoId);
    return clone(this.appInfoLocs.get(appInfoId) ?? []);
  }

  async listVersionLocalizations(versionId: string): Promise<VersionLocalization[]> {
    this.record('listVersionLocalizations', versionId);
    return clone(this.versionLocs.get(versionId) ?? []);
  }

  async getReviewDetail(id: string): Promise<ReviewDetail> {
    this.record('getReviewDetail', id);
    const d = this.reviewDetails.get(id);
    if (!d) throw new Error(`fake: review detail ${id} does not exist`);
    return clone(d);
  }

  async findBuilds(buildNumber: string, versionString: string): Promise<Build[]> {
    this.record('findBuilds', buildNumber, versionString);
    return this.builds
      .filter((b) => b.version === buildNumber && b.versionString === versionString)
      .map(({ versionString: _v, ...b }) => clone(b));
  }

  async listReviewSubmissions(): Promise<ReviewSubmission[]> {
    this.record('listReviewSubmissions');
    return clone(this.submissions);
  }

  async listReviewSubmissionItems(submissionId: string): Promise<ReviewSubmissionItem[]> {
    this.record('listReviewSubmissionItems', submissionId);
    return clone(this.items.get(submissionId) ?? []);
  }

  async getReviewSubmission(submissionId: string): Promise<ReviewSubmission> {
    this.record('getReviewSubmission', submissionId);
    const s = this.submissions.find((x) => x.id === submissionId);
    if (!s) throw new Error(`fake: submission ${submissionId} does not exist`);
    return clone(s);
  }

  async getAssetLibraryId(): Promise<string> {
    this.record('getAssetLibraryId');
    return this.libraryId;
  }

  async getRefData(): Promise<RefData> {
    this.record('getRefData');
    return this.refData;
  }

  async listScreenshotPlacements(locId: string): Promise<Placement[]> {
    this.record('listScreenshotPlacements', locId);
    const list = this.placements.get(locId) ?? [];
    const groups = [...new Set(list.map((p) => p.group))].sort();
    return clone(groups.flatMap((g) => list.filter((p) => p.group === g)));
  }

  async listPreviewPlacements(locId: string): Promise<PreviewPlacement[]> {
    this.record('listPreviewPlacements', locId);
    return clone(this.previewPlacements.get(locId) ?? []);
  }

  async getImage(imageId: string): Promise<LibraryImage> {
    this.record('getImage', imageId);
    const img = this.images.get(imageId);
    if (!img) throw new Error(`fake: image ${imageId} does not exist`);
    const n = (this.polls.get(imageId) ?? 0) + 1;
    this.polls.set(imageId, n);
    if (img.state === 'UPLOAD_COMPLETE' && n >= this.processingPolls) {
      img.state = this.processedState;
      if (img.state === 'FAILED') img.stateDetails = ['IMAGE_INVALID: bad pixels'];
    }
    return this.publicImage(img);
  }

  async download(url: string): Promise<Buffer> {
    this.record('download', url);
    const id = /https:\/\/img\.fake\/([^/]+)\//.exec(url)?.[1];
    const img = id ? this.images.get(id) : undefined;
    if (!img) throw new Error(`fake: download 404 for ${url}`);
    // Like App Store Connect: a re-encoded PNG at the image's size, never the uploaded bytes.
    const info = inspectImage(img.data);
    if (info) return png({ width: info.width, height: info.height, shade: Number(img.id.replace(/\D/g, '')) % 200 });
    return Buffer.from(`rendition of ${img.fileName}`);
  }

  // ---- writes ----

  async createVersion(versionString: string, buildId: string | undefined): Promise<Version> {
    this.record('createVersion', versionString, buildId);
    const build = buildId ? this.builds.find((b) => b.id === buildId) : undefined;
    const v: Version = {
      id: this.id('ver'),
      versionString,
      platform: 'IOS',
      state: 'PREPARE_FOR_SUBMISSION',
      releaseType: 'AFTER_APPROVAL',
      copyright: '',
      createdDate: '2099-01-01T00:00:00Z',
      build: build && (({ versionString: _v, ...b }) => b)(build),
    };
    this.versions.unshift(v);
    return clone(v);
  }

  async setVersionBuild(versionId: string, buildId: string): Promise<void> {
    this.record('setVersionBuild', versionId, buildId);
    const b = this.builds.find((x) => x.id === buildId);
    if (!b) throw new Error(`fake: build ${buildId} does not exist`);
    const { versionString: _v, ...build } = b;
    this.mustVersion(versionId).build = build;
  }

  async updateVersion(
    versionId: string,
    attrs: { copyright?: string; releaseType?: ReleaseType; earliestReleaseDate?: string | null },
  ): Promise<void> {
    this.record('updateVersion', versionId, attrs);
    const v = this.mustVersion(versionId);
    if (attrs.copyright !== undefined) v.copyright = attrs.copyright;
    if (attrs.releaseType !== undefined) v.releaseType = attrs.releaseType;
    if (attrs.earliestReleaseDate !== undefined) v.earliestReleaseDate = attrs.earliestReleaseDate ?? undefined;
  }

  async updateAppInfoCategories(appInfoId: string, categories: Partial<Categories>): Promise<void> {
    this.record('updateAppInfoCategories', appInfoId, categories);
    const info = this.appInfos.find((i) => i.id === appInfoId);
    if (!info) throw new Error(`fake: appInfo ${appInfoId} does not exist`);
    Object.assign(info.categories, categories);
  }

  async createAppInfoLocalization(appInfoId: string, locale: string, fields: Partial<AppInfoFields>): Promise<void> {
    this.record('createAppInfoLocalization', appInfoId, locale, fields);
    const list = this.appInfoLocs.get(appInfoId) ?? [];
    list.push({ id: this.id('ail'), locale, name: '', subtitle: '', privacyPolicyUrl: '', ...fields });
    this.appInfoLocs.set(appInfoId, list);
  }

  async updateAppInfoLocalization(id: string, fields: Partial<AppInfoFields>): Promise<void> {
    this.record('updateAppInfoLocalization', id, fields);
    const loc = [...this.appInfoLocs.values()].flat().find((l) => l.id === id);
    if (!loc) throw new Error(`fake: appInfoLocalization ${id} does not exist`);
    Object.assign(loc, fields);
  }

  async createVersionLocalization(versionId: string, locale: string, fields: Partial<VersionLocalizationFields>): Promise<void> {
    this.record('createVersionLocalization', versionId, locale, fields);
    const list = this.versionLocs.get(versionId) ?? [];
    const clean = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
    list.push({ id: this.id('vl'), locale, description: '', keywords: '', promotionalText: '', marketingUrl: '', supportUrl: '', whatsNew: '', ...clean });
    this.versionLocs.set(versionId, list);
  }

  async updateVersionLocalization(id: string, fields: Partial<VersionLocalizationFields>): Promise<void> {
    this.record('updateVersionLocalization', id, fields);
    const loc = [...this.versionLocs.values()].flat().find((l) => l.id === id);
    if (!loc) throw new Error(`fake: appStoreVersionLocalization ${id} does not exist`);
    Object.assign(loc, fields);
  }

  async createReviewDetail(versionId: string, fields: Partial<ReviewDetailFields>): Promise<void> {
    this.record('createReviewDetail', versionId, fields);
    const id = this.id('rd');
    this.reviewDetails.set(id, {
      id,
      contactFirstName: '',
      contactLastName: '',
      contactPhone: '',
      contactEmail: '',
      demoAccountName: '',
      demoAccountPassword: '',
      demoAccountRequired: false,
      notes: '',
      ...fields,
    });
    this.mustVersion(versionId).reviewDetailId = id;
  }

  async updateReviewDetail(id: string, fields: Partial<ReviewDetailFields>): Promise<void> {
    this.record('updateReviewDetail', id, fields);
    const d = this.reviewDetails.get(id);
    if (!d) throw new Error(`fake: review detail ${id} does not exist`);
    Object.assign(d, fields);
  }

  async createReviewSubmission(): Promise<ReviewSubmission> {
    this.record('createReviewSubmission');
    const s: ReviewSubmission = { id: this.id('sub'), state: 'READY_FOR_REVIEW', platform: 'IOS' };
    this.submissions.unshift(s);
    this.items.set(s.id, []);
    return clone(s);
  }

  async addReviewSubmissionItem(submissionId: string, versionId: string): Promise<void> {
    this.record('addReviewSubmissionItem', submissionId, versionId);
    const list = this.items.get(submissionId);
    if (!list) throw new Error(`fake: submission ${submissionId} does not exist`);
    list.push({ id: this.id('item'), state: 'READY_FOR_REVIEW', versionId });
  }

  async submitReviewSubmission(submissionId: string): Promise<ReviewSubmission> {
    this.record('submitReviewSubmission', submissionId);
    const s = this.submissions.find((x) => x.id === submissionId);
    if (!s) throw new Error(`fake: submission ${submissionId} does not exist`);
    const items = this.items.get(submissionId) ?? [];
    if (items.length === 0) throw new Error('fake: cannot submit an empty review submission');
    const rejected = items.filter((i) => i.state === 'REJECTED');
    if (rejected.length) {
      throw new AscApiError('PATCH', `/v1/reviewSubmissions/${submissionId}`, 409, [
        { code: 'STATE_ERROR', detail: `items ${rejected.map((i) => i.id).join(', ')} are still REJECTED` },
      ]);
    }
    s.state = 'WAITING_FOR_REVIEW';
    s.submittedDate = '2099-01-02T00:00:00Z';
    s.versionId = items[0]!.versionId;
    for (const i of items) if (i.versionId) this.mustVersion(i.versionId).state = 'WAITING_FOR_REVIEW';
    return clone(s);
  }

  async resolveReviewSubmissionItem(itemId: string): Promise<ReviewSubmissionItem> {
    this.record('resolveReviewSubmissionItem', itemId);
    const item = [...this.items.values()].flat().find((i) => i.id === itemId);
    if (!item) throw new Error(`fake: review submission item ${itemId} does not exist`);
    if (!this.ignoreResolve) item.state = 'READY_FOR_REVIEW';
    return clone(item);
  }

  async createPhasedRelease(versionId: string): Promise<PhasedRelease> {
    this.record('createPhasedRelease', versionId);
    const p: PhasedRelease = { id: this.id('pr'), state: 'INACTIVE' };
    this.mustVersion(versionId).phasedRelease = p;
    return clone(p);
  }

  async updatePhasedRelease(id: string, state: 'ACTIVE' | 'PAUSED' | 'COMPLETE'): Promise<PhasedRelease> {
    this.record('updatePhasedRelease', id, state);
    const v = this.versions.find((x) => x.phasedRelease?.id === id);
    if (!v?.phasedRelease) throw new Error(`fake: phased release ${id} does not exist`);
    v.phasedRelease.state = state;
    return clone(v.phasedRelease);
  }

  async deletePhasedRelease(id: string): Promise<void> {
    this.record('deletePhasedRelease', id);
    const v = this.versions.find((x) => x.phasedRelease?.id === id);
    if (!v) throw new Error(`fake: phased release ${id} does not exist`);
    delete v.phasedRelease;
  }

  async createReleaseRequest(versionId: string): Promise<void> {
    this.record('createReleaseRequest', versionId);
    const v = this.mustVersion(versionId);
    if (v.state !== 'PENDING_DEVELOPER_RELEASE') throw new Error(`fake: version is ${v.state}`);
    v.state = 'READY_FOR_DISTRIBUTION';
    if (v.phasedRelease) v.phasedRelease.state = 'ACTIVE';
  }

  async uploadImage(libraryId: string, fileName: string, referenceName: string, data: Buffer): Promise<LibraryImage> {
    this.record('uploadImage', libraryId, fileName, referenceName, data.length);
    if (libraryId !== this.libraryId) throw new Error(`fake: asset library ${libraryId} does not exist`);
    const img = this.storeImage({ fileName, fileSize: data.length, referenceName, state: 'UPLOAD_COMPLETE', data });
    return this.publicImage(img);
  }

  async createScreenshotPlacement(locId: string, group: string, imageId: string): Promise<Placement> {
    this.record('createScreenshotPlacement', locId, group, imageId);
    const img = this.images.get(imageId);
    if (!img) throw new Error(`fake: image ${imageId} does not exist`);
    const list = this.placements.get(locId) ?? [];
    const max = this.refData.screenshotGroups.get(group)?.maxCount ?? 10;
    if (list.filter((p) => p.group === group).length >= max) throw new Error(`fake: ${group} already has ${max} placements`);
    const p: Placement = { id: this.id('pl'), group, state: 'ACTIVE', image: this.publicImage(img) };
    list.push(p);
    this.placements.set(locId, list);
    return clone(p);
  }

  async deletePlacement(placementId: string): Promise<void> {
    this.record('deletePlacement', placementId);
    for (const [locId, list] of this.placements) {
      const i = list.findIndex((p) => p.id === placementId);
      if (i !== -1) {
        list.splice(i, 1);
        this.placements.set(locId, list);
        return;
      }
    }
    throw new Error(`fake: placement ${placementId} does not exist`);
  }

  async orderPlacements(locId: string, group: string, placementIds: string[]): Promise<void> {
    this.record('orderPlacements', locId, group, placementIds);
    if (this.ignoreOrdering) return;
    const list = this.placements.get(locId) ?? [];
    const inGroup = list.filter((p) => p.group === group);
    if (inGroup.length !== placementIds.length || !placementIds.every((id) => inGroup.some((p) => p.id === id))) {
      throw new Error('fake: ordering request must name every placement of the group exactly once');
    }
    const others = list.filter((p) => p.group !== group);
    this.placements.set(locId, [...others, ...placementIds.map((id) => inGroup.find((p) => p.id === id)!)]);
  }
}
