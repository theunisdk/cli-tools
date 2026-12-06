import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CATEGORY_SLOTS, createAscApi, toRefData, type AscApi } from '../src/api';
import { AscCliError, writeOutcome } from '../src/errors';
import { AscHttp, type Resource } from '../src/http';
import type { ApiKey } from '../src/key';

const key: ApiKey = { keyId: 'KEYID123', issuerId: 'issuer-uuid', privateKey: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey };
const APP_ID = '1234567890';

interface Sent {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
}

type Reply = () => Response;
const doc = (body: unknown, status = 200): Reply => () => new Response(JSON.stringify(body), { status });
const noContent: Reply = () => new Response(null, { status: 204 });
const ok: Reply = () => new Response(null, { status: 200 });

function harness(replies: Reply[]): { api: AscApi; sent: Sent[] } {
  const sent: Sent[] = [];
  const queue = [...replies];
  const http = new AscHttp(key, { readOnly: false }, {
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const body = init?.body;
      sent.push({
        method: init?.method ?? 'GET',
        path: url.origin === 'https://api.appstoreconnect.apple.com' ? url.pathname : url.toString(),
        query: Object.fromEntries(url.searchParams),
        headers: { ...(init?.headers as Record<string, string>) },
        body: typeof body === 'string' ? JSON.parse(body) : body,
      });
      const next = queue.shift();
      if (!next) throw new Error(`unexpected fetch ${init?.method} ${url}`);
      return next();
    },
    sleep: async () => {},
    now: () => 1_800_000_000_000,
  });
  return { api: createAscApi(http, APP_ID), sent };
}

const rel = (type: string, id: string | null) => ({ data: id === null ? null : { type, id } });

function versionResource(over: { id?: string; attributes?: Record<string, unknown>; relationships?: Resource['relationships'] } = {}): Resource {
  return {
    type: 'appStoreVersions',
    id: over.id ?? 'ver-1',
    attributes: { versionString: '2.0.0', platform: 'IOS', appVersionState: 'PREPARE_FOR_SUBMISSION', copyright: '2026 X', createdDate: '2026-12-01T00:00:00Z', ...over.attributes },
    relationships: {
      build: rel('builds', 'b-1'),
      appStoreVersionPhasedRelease: rel('appStoreVersionPhasedReleases', 'pr-1'),
      appStoreReviewDetail: rel('appStoreReviewDetails', 'rd-1'),
      ...over.relationships,
    },
  };
}
const buildResource: Resource = { type: 'builds', id: 'b-1', attributes: { version: '42', processingState: 'VALID', expired: false } };
const phasedResource: Resource = { type: 'appStoreVersionPhasedReleases', id: 'pr-1', attributes: { phasedReleaseState: 'ACTIVE', currentDayNumber: 3 } };

function without<T extends Record<string, unknown>>(obj: T, k: string): T {
  const copy = { ...obj };
  delete copy[k];
  return copy;
}

describe('getVersion', () => {
  it('asks to include build, phased release and review detail, and maps them', async () => {
    const { api, sent } = harness([doc({ data: versionResource(), included: [buildResource, phasedResource] })]);
    const v = await api.getVersion('ver-1');
    expect(sent[0]!.path).toBe('/v1/appStoreVersions/ver-1');
    expect(sent[0]!.query).toEqual({ include: 'build,appStoreVersionPhasedRelease,appStoreReviewDetail' });
    expect(v).toEqual({
      id: 'ver-1',
      versionString: '2.0.0',
      platform: 'IOS',
      state: 'PREPARE_FOR_SUBMISSION',
      releaseType: undefined,
      earliestReleaseDate: undefined,
      copyright: '2026 X',
      createdDate: '2026-12-01T00:00:00Z',
      build: { id: 'b-1', version: '42', processingState: 'VALID', expired: false, uploadedDate: undefined, buildAudienceType: undefined },
      phasedRelease: { id: 'pr-1', state: 'ACTIVE', startDate: undefined, currentDayNumber: 3, totalPauseDuration: undefined },
      reviewDetailId: 'rd-1',
    });
  });

  it('data: null on each relationship maps to undefined (none)', async () => {
    const r = versionResource({
      relationships: { build: rel('builds', null), appStoreVersionPhasedRelease: rel('x', null), appStoreReviewDetail: rel('x', null) },
    });
    const { api } = harness([doc({ data: r })]);
    const v = await api.getVersion('ver-1');
    expect(v.build).toBeUndefined();
    expect(v.phasedRelease).toBeUndefined();
    expect(v.reviewDetailId).toBeUndefined();
  });

  it.each(['build', 'appStoreVersionPhasedRelease', 'appStoreReviewDetail'])(
    'throws when the included relationship %s is absent, rather than reading it as none',
    async (name) => {
      const r = versionResource();
      r.relationships = without(r.relationships!, name);
      const { api } = harness([doc({ data: r, included: [buildResource, phasedResource] })]);
      await expect(api.getVersion('ver-1')).rejects.toThrow(`appStoreVersions ver-1: relationship ${name} missing from the response`);
    },
  );

  it('throws when a relationship has links but no data', async () => {
    const r = versionResource({ relationships: { build: { links: { self: 'x' } } } as unknown as Resource['relationships'] });
    const { api } = harness([doc({ data: r, included: [buildResource, phasedResource] })]);
    await expect(api.getVersion('ver-1')).rejects.toThrow('relationship build missing from the response');
  });

  it('throws when the response has no relationships at all', async () => {
    const r = versionResource();
    delete r.relationships;
    const { api } = harness([doc({ data: r })]);
    await expect(api.getVersion('ver-1')).rejects.toThrow('relationship build missing');
  });

  it('throws when a named build or phased release is not in included', async () => {
    await expect(harness([doc({ data: versionResource(), included: [phasedResource] })]).api.getVersion('ver-1')).rejects.toThrow(
      'version ver-1: build b-1 missing from the response',
    );
    await expect(harness([doc({ data: versionResource(), included: [buildResource] })]).api.getVersion('ver-1')).rejects.toThrow(
      'version ver-1: phased release pr-1 missing from the response',
    );
  });

  it('a to-many where a to-one is expected is an error', async () => {
    const r = versionResource({ relationships: { build: { data: [{ type: 'builds', id: 'b-1' }] } } });
    await expect(harness([doc({ data: r, included: [buildResource, phasedResource] })]).api.getVersion('ver-1')).rejects.toThrow(
      'relationship build is a list, expected one',
    );
  });

  it('data: null for the version itself is not found', async () => {
    await expect(harness([doc({ data: null })]).api.getVersion('ver-x')).rejects.toThrow('version ver-x not found');
  });

  it('a version without versionString or state is an error', async () => {
    const noState = versionResource({ attributes: { appVersionState: null } });
    await expect(harness([doc({ data: noState, included: [buildResource, phasedResource] })]).api.getVersion('ver-1')).rejects.toThrow(
      'App Store Connect returned no state for version ver-1',
    );
    const noVs = versionResource({ attributes: { versionString: null } });
    await expect(harness([doc({ data: noVs, included: [buildResource, phasedResource] })]).api.getVersion('ver-1')).rejects.toThrow(
      'no versionString for version ver-1',
    );
  });
});

describe('listVersions', () => {
  const none = { build: rel('builds', null), appStoreVersionPhasedRelease: rel('x', null), appStoreReviewDetail: rel('x', null) };

  it('filters iOS, reads 200 a page with includes, and sorts newest createdDate first', async () => {
    const { api, sent } = harness([
      doc({
        data: [
          versionResource({ id: 'old', attributes: { createdDate: '2025-01-01T00:00:00Z' }, relationships: none }),
          versionResource({ id: 'undated', attributes: { createdDate: undefined }, relationships: none }),
          versionResource({ id: 'new', attributes: { createdDate: '2026-06-01T00:00:00Z' }, relationships: none }),
        ],
      }),
    ]);
    const versions = await api.listVersions();
    expect(versions.map((v) => v.id)).toEqual(['new', 'old', 'undated']);
    expect(sent[0]!.path).toBe(`/v1/apps/${APP_ID}/appStoreVersions`);
    expect(sent[0]!.query).toEqual({ 'filter[platform]': 'IOS', limit: '200', include: 'build,appStoreVersionPhasedRelease,appStoreReviewDetail' });
  });

  it('follows links.next, so an app with many versions still finds its newest', async () => {
    const { api } = harness([
      doc({ data: [versionResource({ id: 'old', attributes: { createdDate: '2020-01-01T00:00:00Z' }, relationships: none })], links: { next: 'https://api.appstoreconnect.apple.com/v1/apps/x/appStoreVersions?cursor=2' } }),
      doc({ data: [versionResource({ id: 'new', attributes: { createdDate: '2026-01-01T00:00:00Z' }, relationships: none })] }),
    ]);
    expect((await api.listVersions()).map((v) => v.id)).toEqual(['new', 'old']);
  });

  it('an empty list is a real empty', async () => {
    expect(await harness([doc({ data: [] })]).api.listVersions()).toEqual([]);
  });

  it('a non-collection response is an error, not an empty list', async () => {
    await expect(harness([doc({ data: null })]).api.listVersions()).rejects.toThrow('expected a collection');
    await expect(harness([noContent]).api.listVersions()).rejects.toThrow('expected a collection');
  });

  it('a version missing an included relationship fails the whole list', async () => {
    const r = versionResource({ relationships: none });
    r.relationships = without(r.relationships!, 'appStoreReviewDetail');
    await expect(harness([doc({ data: [r] })]).api.listVersions()).rejects.toThrow('relationship appStoreReviewDetail missing');
  });
});

describe('listAppInfos', () => {
  const allSlots = (ids: Partial<Record<string, string | null>>) =>
    Object.fromEntries(CATEGORY_SLOTS.map((s) => [s, rel('appCategories', ids[s] === undefined ? null : ids[s]!)]));

  it('includes every category slot and maps ids, with data: null as ""', async () => {
    const { api, sent } = harness([
      doc({ data: [{ type: 'appInfos', id: 'ai-1', attributes: { state: 'READY_FOR_DISTRIBUTION' }, relationships: allSlots({ primaryCategory: 'GAMES', secondaryCategory: 'UTILITIES' }) }] }),
    ]);
    expect(await api.listAppInfos()).toEqual([
      {
        id: 'ai-1',
        state: 'READY_FOR_DISTRIBUTION',
        categories: { primaryCategory: 'GAMES', primarySubcategoryOne: '', primarySubcategoryTwo: '', secondaryCategory: 'UTILITIES', secondarySubcategoryOne: '', secondarySubcategoryTwo: '' },
      },
    ]);
    expect(sent[0]!.query).toEqual({ include: CATEGORY_SLOTS.join(',') });
  });

  it('a category slot absent from the response is an error, not ""', async () => {
    const relationships = without(allSlots({ primaryCategory: 'GAMES' }), 'secondarySubcategoryTwo');
    const { api } = harness([doc({ data: [{ type: 'appInfos', id: 'ai-1', attributes: { state: 'X' }, relationships }] })]);
    await expect(api.listAppInfos()).rejects.toThrow('appInfos ai-1: relationship secondarySubcategoryTwo missing from the response');
  });
});

describe('null text attributes map to ""', () => {
  it('version localizations', async () => {
    const { api, sent } = harness([
      doc({ data: [{ type: 'appStoreVersionLocalizations', id: 'vl-1', attributes: { locale: 'en-US', description: 'D', keywords: null, promotionalText: null, marketingUrl: null, supportUrl: 'https://s', whatsNew: null } }] }),
    ]);
    expect(await api.listVersionLocalizations('ver-1')).toEqual([
      { id: 'vl-1', locale: 'en-US', description: 'D', keywords: '', promotionalText: '', marketingUrl: '', supportUrl: 'https://s', whatsNew: '' },
    ]);
    expect(sent[0]!.path).toBe('/v1/appStoreVersions/ver-1/appStoreVersionLocalizations');
  });

  it('app info localizations', async () => {
    const { api } = harness([doc({ data: [{ type: 'appInfoLocalizations', id: 'il-1', attributes: { locale: 'de-DE', name: 'N', subtitle: null, privacyPolicyUrl: null } }] })]);
    expect(await api.listAppInfoLocalizations('ai-1')).toEqual([{ id: 'il-1', locale: 'de-DE', name: 'N', subtitle: '', privacyPolicyUrl: '' }]);
  });

  it('review detail', async () => {
    const { api } = harness([
      doc({ data: { type: 'appStoreReviewDetails', id: 'rd-1', attributes: { contactFirstName: 'A', contactLastName: null, contactPhone: null, contactEmail: null, demoAccountName: null, demoAccountPassword: null, demoAccountRequired: null, notes: null } } }),
    ]);
    expect(await api.getReviewDetail('rd-1')).toEqual({
      id: 'rd-1',
      contactFirstName: 'A',
      contactLastName: '',
      contactPhone: '',
      contactEmail: '',
      demoAccountName: '',
      demoAccountPassword: '',
      demoAccountRequired: false,
      notes: '',
    });
  });

  it('a localization without a locale is an error, not ""', async () => {
    const { api } = harness([doc({ data: [{ type: 'appStoreVersionLocalizations', id: 'vl-1', attributes: { locale: null } }] })]);
    await expect(api.listVersionLocalizations('ver-1')).rejects.toThrow('App Store Connect returned no locale for appStoreVersionLocalization vl-1');
  });
});

describe('getApp and getAssetLibraryId', () => {
  it('maps the app', async () => {
    const { api, sent } = harness([doc({ data: { type: 'apps', id: APP_ID, attributes: { name: 'Ex', bundleId: 'com.ex', primaryLocale: 'en-US' } } })]);
    expect(await api.getApp()).toEqual({ id: APP_ID, name: 'Ex', bundleId: 'com.ex', primaryLocale: 'en-US' });
    expect(sent[0]!.query).toEqual({ 'fields[apps]': 'name,bundleId,primaryLocale' });
  });

  it('an app without bundleId is an error, not ""', async () => {
    await expect(harness([doc({ data: { type: 'apps', id: APP_ID, attributes: { primaryLocale: 'en-US' } } })]).api.getApp()).rejects.toThrow(
      `no bundleId for app ${APP_ID}`,
    );
  });

  it('data: null for the asset library is an error', async () => {
    await expect(harness([doc({ data: null })]).api.getAssetLibraryId()).rejects.toThrow(`app ${APP_ID} has no asset library`);
  });
});

describe('review submissions', () => {
  const submission = (relationships?: Resource['relationships']): Resource => ({
    type: 'reviewSubmissions',
    id: 'rs-1',
    attributes: { state: 'READY_FOR_REVIEW', platform: 'IOS' },
    relationships,
  });

  it('getReviewSubmission includes appStoreVersionForReview and maps it', async () => {
    const { api, sent } = harness([doc({ data: submission({ appStoreVersionForReview: rel('appStoreVersions', 'ver-1') }) })]);
    expect(await api.getReviewSubmission('rs-1')).toEqual({ id: 'rs-1', state: 'READY_FOR_REVIEW', platform: 'IOS', submittedDate: undefined, versionId: 'ver-1' });
    expect(sent[0]!.query).toEqual({ include: 'appStoreVersionForReview' });
  });

  it('data: null for appStoreVersionForReview maps to undefined', async () => {
    const { api } = harness([doc({ data: submission({ appStoreVersionForReview: rel('appStoreVersions', null) }) })]);
    expect((await api.getReviewSubmission('rs-1')).versionId).toBeUndefined();
  });

  it('getReviewSubmission throws when appStoreVersionForReview is absent', async () => {
    await expect(harness([doc({ data: submission({}) })]).api.getReviewSubmission('rs-1')).rejects.toThrow(
      'reviewSubmissions rs-1: relationship appStoreVersionForReview missing from the response',
    );
  });

  it('listReviewSubmissions throws when appStoreVersionForReview is absent', async () => {
    const { api, sent } = harness([doc({ data: [submission({ appStoreVersionForReview: rel('appStoreVersions', 'v') }), submission()] })]);
    await expect(api.listReviewSubmissions()).rejects.toThrow('relationship appStoreVersionForReview missing');
    expect(sent[0]!.query).toEqual({ 'filter[app]': APP_ID, 'filter[platform]': 'IOS', include: 'appStoreVersionForReview', limit: '200' });
  });

  it('listReviewSubmissionItems throws when appStoreVersion is absent', async () => {
    const { api } = harness([doc({ data: [{ type: 'reviewSubmissionItems', id: 'it-1', attributes: { state: 'READY_FOR_REVIEW' } }] })]);
    await expect(api.listReviewSubmissionItems('rs-1')).rejects.toThrow('reviewSubmissionItems it-1: relationship appStoreVersion missing');
  });

  it('createReviewSubmission does not require the relationship it did not ask to include', async () => {
    const { api, sent } = harness([doc({ data: submission() }, 201)]);
    expect((await api.createReviewSubmission()).versionId).toBeUndefined();
    expect(sent[0]!.body).toEqual({
      data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: { data: { type: 'apps', id: APP_ID } } } },
    });
  });

  it('createReviewSubmission with no body is an error', async () => {
    await expect(harness([noContent]).api.createReviewSubmission()).rejects.toThrow('POST /v1/reviewSubmissions returned no submission');
  });

  it('resolveReviewSubmissionItem PATCHes resolved: true on the item (v4.6.1 ReviewSubmissionItemUpdateRequest)', async () => {
    const item: Resource = { type: 'reviewSubmissionItems', id: 'it-1', attributes: { state: 'READY_FOR_REVIEW' } };
    const { api, sent } = harness([doc({ data: item })]);
    expect(await api.resolveReviewSubmissionItem('it-1')).toEqual({ id: 'it-1', state: 'READY_FOR_REVIEW', versionId: undefined });
    expect(`${sent[0]!.method} ${sent[0]!.path}`).toBe('PATCH /v1/reviewSubmissionItems/it-1');
    expect(sent[0]!.body).toEqual({ data: { type: 'reviewSubmissionItems', id: 'it-1', attributes: { resolved: true } } });
  });

  it('resolveReviewSubmissionItem with no body is an error', async () => {
    await expect(harness([noContent]).api.resolveReviewSubmissionItem('it-1')).rejects.toThrow(
      'PATCH /v1/reviewSubmissionItems/it-1 returned no item',
    );
  });

  it('a resolve or submit PATCH answered with no resource was applied', async () => {
    expect(writeOutcome(await harness([noContent]).api.resolveReviewSubmissionItem('it-1').catch((e: unknown) => e))).toBe('applied');
    expect(writeOutcome(await harness([noContent]).api.submitReviewSubmission('rs-1').catch((e: unknown) => e))).toBe('applied');
  });

  it('a submit PATCH answered with a submission that lacks a state was applied', async () => {
    const err = await harness([doc({ data: { type: 'reviewSubmissions', id: 'rs-1', attributes: {} } })]).api.submitReviewSubmission('rs-1').catch((e: unknown) => e);
    expect((err as Error).message).toBe('App Store Connect returned no state for review submission rs-1');
    expect(writeOutcome(err)).toBe('applied');
  });

  it('a resolve or submit PATCH refused with a 4xx was not applied; a 5xx is unknown', async () => {
    const refusedBody = { errors: [{ code: 'STATE_ERROR', detail: 'refused' }] };
    expect(writeOutcome(await harness([doc(refusedBody, 409)]).api.resolveReviewSubmissionItem('it-1').catch((e: unknown) => e))).toBe('not applied');
    expect(writeOutcome(await harness([doc(refusedBody, 502)]).api.submitReviewSubmission('rs-1').catch((e: unknown) => e))).toBe('unknown');
  });

  it('submitReviewSubmission PATCHes submitted: true on the submission', async () => {
    const { api, sent } = harness([doc({ data: { type: 'reviewSubmissions', id: 'rs-1', attributes: { state: 'WAITING_FOR_REVIEW' } } })]);
    expect((await api.submitReviewSubmission('rs-1')).state).toBe('WAITING_FOR_REVIEW');
    expect(`${sent[0]!.method} ${sent[0]!.path}`).toBe('PATCH /v1/reviewSubmissions/rs-1');
    expect(sent[0]!.body).toEqual({ data: { type: 'reviewSubmissions', id: 'rs-1', attributes: { submitted: true } } });
  });

  it('a submission without state is an error', async () => {
    const r = submission({ appStoreVersionForReview: rel('appStoreVersions', null) });
    r.attributes = {};
    await expect(harness([doc({ data: r })]).api.getReviewSubmission('rs-1')).rejects.toThrow('no state for review submission rs-1');
  });
});

describe('listScreenshotPlacements', () => {
  const image = (id: string): Resource => ({
    type: 'appAssetLibraryImages',
    id,
    attributes: { fileName: `${id}.png`, fileSize: 1234, referenceName: id, state: 'COMPLETE', imageAsset: { width: 1290, height: 2796, templateUrl: 'https://t/{w}x{h}.{f}' } },
  });
  const placement = (id: string, imageRel: unknown): Resource => ({
    type: 'appAssetLibraryPlacements',
    id,
    attributes: { placementGroup: 'IPHONE_67', state: 'COMPLETE' },
    relationships: imageRel === undefined ? {} : { image: imageRel as { data: null } },
  });

  it('filters APP_SCREENSHOT, sorts by group position, includes image, and maps them', async () => {
    const { api, sent } = harness([doc({ data: [placement('p-1', rel('appAssetLibraryImages', 'img-1'))], included: [image('img-1')] })]);
    expect(await api.listScreenshotPlacements('vl-1')).toEqual([
      {
        id: 'p-1',
        group: 'IPHONE_67',
        state: 'COMPLETE',
        image: { id: 'img-1', fileName: 'img-1.png', fileSize: 1234, referenceName: 'img-1', state: 'COMPLETE', stateDetails: [], width: 1290, height: 2796, templateUrl: 'https://t/{w}x{h}.{f}' },
      },
    ]);
    expect(sent[0]!.path).toBe('/v1/appStoreVersionLocalizations/vl-1/placements');
    expect(sent[0]!.query).toEqual({ 'filter[placementType]': 'APP_SCREENSHOT', sort: 'placementGroupPosition', include: 'image', limit: '200' });
  });

  it('throws when the image relationship is absent', async () => {
    await expect(harness([doc({ data: [placement('p-1', undefined)], included: [image('img-1')] })]).api.listScreenshotPlacements('vl-1')).rejects.toThrow(
      'appAssetLibraryPlacements p-1: relationship image missing from the response',
    );
  });

  it('throws when the image is data: null (a placement always has an image)', async () => {
    await expect(harness([doc({ data: [placement('p-1', rel('x', null))] })]).api.listScreenshotPlacements('vl-1')).rejects.toThrow(
      'placement p-1: its image (none) is missing from the response',
    );
  });

  it('throws when the named image is not in included', async () => {
    await expect(harness([doc({ data: [placement('p-1', rel('appAssetLibraryImages', 'img-9'))], included: [image('img-1')] })]).api.listScreenshotPlacements('vl-1')).rejects.toThrow(
      'placement p-1: its image img-9 is missing from the response',
    );
  });

  it('an image without state is an error', async () => {
    const img = image('img-1');
    delete img.attributes!.state;
    await expect(harness([doc({ data: [placement('p-1', rel('appAssetLibraryImages', 'img-1'))], included: [img] })]).api.listScreenshotPlacements('vl-1')).rejects.toThrow(
      'no state for image img-1',
    );
  });
});

describe('listPreviewPlacements', () => {
  it('filters APP_PREVIEW (and drops anything typed otherwise), maps id and group, without the image', async () => {
    const { api, sent } = harness([
      doc({
        data: [
          { type: 'appAssetLibraryPlacements', id: 'pv-1', attributes: { placementGroup: 'IPHONE_67' } },
          { type: 'appAssetLibraryPlacements', id: 'pv-2', attributes: {} },
          { type: 'appAssetLibraryPlacements', id: 'ps-1', attributes: { placementType: 'APP_SCREENSHOT', placementGroup: 'IPHONE_67' } },
        ],
      }),
    ]);
    expect(await api.listPreviewPlacements('vl-1')).toEqual([
      { id: 'pv-1', group: 'IPHONE_67' },
      { id: 'pv-2', group: undefined },
    ]);
    expect(sent[0]!.path).toBe('/v1/appStoreVersionLocalizations/vl-1/placements');
    expect(sent[0]!.query).toEqual({ 'filter[placementType]': 'APP_PREVIEW', limit: '200' });
  });

  it('an API failure throws, not []', async () => {
    await expect(harness([doc({ errors: [{ status: '500', detail: 'down' }] }, 500)]).api.listPreviewPlacements('vl-1')).rejects.toThrow();
  });
});

describe('toRefData', () => {
  const spec = (specId: string, w: number, h: number, types = ['APP_SCREENSHOT'], extra: Record<string, unknown> = {}) => ({
    specId,
    shortName: `n-${specId}`,
    dimensions: { minWidth: w, maxWidth: w, minHeight: h, maxHeight: h },
    alphaAllowed: false,
    fileExtensions: ['.PNG', '.jpg'],
    compatiblePlacementTypes: types,
    ...extra,
  });
  const refData = (attributes: Record<string, unknown>): Resource => ({ type: 'appAssetLibraryRefData', id: 'r', attributes });
  const base = {
    imageSpecs: [spec('s1', 1290, 2796, ['APP_SCREENSHOT'], { maxFileSize: 500 }), spec('s2', 2048, 2732), spec('icon', 1024, 1024, ['APP_ICON'])],
    features: [
      { featureId: 'APP_STORE_VERSIONS', placementPolicies: [{ placementType: 'APP_SCREENSHOT', groupLimits: [{ groupIds: ['IPHONE', 'IPAD'], maxCount: 10 }] }, { placementType: 'APP_PREVIEW', groupLimits: [{ groupIds: ['IPHONE'], maxCount: 3 }] }] },
      { featureId: 'CUSTOM_PRODUCT_PAGES', placementPolicies: [{ placementType: 'APP_SCREENSHOT', groupLimits: [{ groupIds: ['IPHONE', 'IPAD', 'WATCH'], maxCount: 2 }] }] },
    ],
    placementTypes: [
      { placementTypeId: 'APP_SCREENSHOT', specMappings: [{ placementGroupId: 'IPHONE', specs: ['s1', 'icon'] }, { placementGroupId: 'IPAD', specs: ['s2'] }, { placementGroupId: 'WATCH', specs: ['s1'] }] },
      { placementTypeId: 'APP_PREVIEW', specMappings: [{ placementGroupId: 'PREVIEW_ONLY', specs: ['s1'] }] },
    ],
  };

  it('builds APP_SCREENSHOT groups with maxCount from APP_STORE_VERSIONS', () => {
    const { screenshotGroups } = toRefData(refData(base));
    expect([...screenshotGroups.keys()]).toEqual(['IPHONE', 'IPAD']);
    expect(screenshotGroups.get('IPHONE')).toEqual({
      id: 'IPHONE',
      maxCount: 10,
      specs: [{ specId: 's1', shortName: 'n-s1', minWidth: 1290, maxWidth: 1290, minHeight: 2796, maxHeight: 2796, alphaAllowed: false, fileExtensions: ['.png', '.jpg'], maxFileSize: 500 }],
    });
    expect(screenshotGroups.get('IPAD')!.maxCount).toBe(10);
  });

  it('throws when there are no APP_SCREENSHOT groups for App Store versions', () => {
    const msg = 'appAssetLibraryRefData has no APP_SCREENSHOT placement groups for App Store versions';
    expect(() => toRefData(refData({}))).toThrow(msg);
    expect(() => toRefData(refData({ ...base, features: base.features.filter((f) => f.featureId !== 'APP_STORE_VERSIONS') }))).toThrow(msg);
    expect(() => toRefData(refData({ ...base, imageSpecs: [spec('s1', 1, 1, ['APP_PREVIEW'])] }))).toThrow(msg);
  });

  it('getRefData with no ref data is an error', async () => {
    await expect(harness([doc({ data: [] })]).api.getRefData()).rejects.toThrow('App Store Connect returned no appAssetLibraryRefData');
  });
});

describe('uploadImage', () => {
  const data = Buffer.from('0123456789');
  const op = (offset: number, length: number) => ({
    method: 'PUT',
    url: `https://upload.example/${offset}`,
    offset,
    length,
    requestHeaders: [{ name: 'Content-Type', value: 'image/png' }],
  });
  const created = (ops: unknown): Reply =>
    doc({ data: { type: 'appAssetLibraryImages', id: 'img-1', attributes: { fileName: 'a.png', fileSize: 10, state: 'AWAITING_UPLOAD', uploadOperations: ops } } }, 201);
  const patched = doc({ data: { type: 'appAssetLibraryImages', id: 'img-1', attributes: { fileName: 'a.png', fileSize: 10, referenceName: 'ref', state: 'UPLOAD_COMPLETE' } } });

  it('POSTs the image, PUTs every part, then PATCHes uploaded: true', async () => {
    const { api, sent } = harness([created([op(0, 6), op(6, 4)]), ok, ok, patched]);
    const img = await api.uploadImage('lib-1', 'a.png', 'ref', data);
    expect(sent.map((s) => `${s.method} ${s.path}`)).toEqual([
      'POST /v1/appAssetLibraryImages',
      'PUT https://upload.example/0',
      'PUT https://upload.example/6',
      'PATCH /v1/appAssetLibraryImages/img-1',
    ]);
    expect(sent[0]!.body).toEqual({
      data: {
        type: 'appAssetLibraryImages',
        attributes: { fileName: 'a.png', fileSize: 10, category: 'APP_SCREENSHOTS_AND_PREVIEWS', referenceName: 'ref' },
        relationships: { assetLibrary: { data: { type: 'appAssetLibraries', id: 'lib-1' } } },
      },
    });
    expect(Buffer.from(sent[1]!.body as Uint8Array).toString()).toBe('012345');
    expect(Buffer.from(sent[2]!.body as Uint8Array).toString()).toBe('6789');
    expect(sent[1]!.headers).toEqual({ 'Content-Type': 'image/png' });
    expect(sent[3]!.body).toEqual({ data: { type: 'appAssetLibraryImages', id: 'img-1', attributes: { uploaded: true } } });
    expect(img.state).toBe('UPLOAD_COMPLETE');
  });

  it.each([
    ['missing', undefined],
    ['empty', []],
    ['not a list', { method: 'PUT' }],
  ])('throws when uploadOperations are %s, before any PUT', async (_name, ops) => {
    const { api, sent } = harness([created(ops)]);
    await expect(api.uploadImage('lib-1', 'a.png', 'ref', data)).rejects.toThrow('image img-1 (a.png): App Store Connect returned no upload operations');
    expect(sent).toHaveLength(1);
  });

  it('throws when the operations do not cover the file size, before any PUT', async () => {
    const { api, sent } = harness([created([op(0, 6)])]);
    await expect(api.uploadImage('lib-1', 'a.png', 'ref', data)).rejects.toThrow('image img-1 (a.png): upload operations do not cover the 10-byte file exactly once');
    expect(sent).toHaveLength(1);
  });

  // Bug: api.ts uploadImage checks the sum of op lengths, not the ranges, so overlapping ops pass and bytes 5..9 are never sent.
  it('throws when the operations overlap and leave bytes unsent, even though their lengths sum to the size', async () => {
    const { api } = harness([created([op(0, 5), op(0, 5)]), ok, ok, patched]);
    await expect(api.uploadImage('lib-1', 'a.png', 'ref', data)).rejects.toThrow(AscCliError);
  });

  it('a duplicate part that covers the whole file twice is refused before any PUT', async () => {
    const { api, sent } = harness([created([op(0, 10), op(0, 10)])]);
    await expect(api.uploadImage('lib-1', 'a.png', 'ref', data)).rejects.toThrow('do not cover the 10-byte file exactly once');
    expect(sent).toHaveLength(1);
  });

  it('a failed PUT stops before the PATCH', async () => {
    const { api, sent } = harness([created([op(0, 10)]), () => new Response(null, { status: 403 })]);
    await expect(api.uploadImage('lib-1', 'a.png', 'ref', data)).rejects.toThrow('upload part at offset 0 failed: HTTP 403');
    expect(sent.map((s) => s.method)).toEqual(['POST', 'PUT']);
  });

  it('a POST with no body is an error', async () => {
    await expect(harness([noContent]).api.uploadImage('lib-1', 'a.png', 'ref', data)).rejects.toThrow('POST /v1/appAssetLibraryImages returned no image');
  });
});

describe('orderPlacements', () => {
  const ordering = (ids: string[] | undefined): Reply =>
    doc(
      {
        data: {
          type: 'appAssetLibraryPlacementOrderingRequests',
          id: 'ord-1',
          relationships: ids === undefined ? {} : { orderedPlacements: { data: ids.map((id) => ({ type: 'appAssetLibraryPlacements', id })) } },
        },
      },
      201,
    );

  it('sends the ids in order and accepts the same order back', async () => {
    const { api, sent } = harness([ordering(['p-2', 'p-1'])]);
    await api.orderPlacements('vl-1', 'IPHONE', ['p-2', 'p-1']);
    expect(sent[0]!.body).toEqual({
      data: {
        type: 'appAssetLibraryPlacementOrderingRequests',
        attributes: { placementGroup: 'IPHONE' },
        relationships: {
          orderedPlacements: { data: [{ type: 'appAssetLibraryPlacements', id: 'p-2' }, { type: 'appAssetLibraryPlacements', id: 'p-1' }] },
          appStoreVersionLocalization: { data: { type: 'appStoreVersionLocalizations', id: 'vl-1' } },
        },
      },
    });
  });

  it('throws when App Store Connect applied a different order', async () => {
    await expect(harness([ordering(['p-1', 'p-2'])]).api.orderPlacements('vl-1', 'IPHONE', ['p-2', 'p-1'])).rejects.toThrow(
      'ordering request ord-1: App Store Connect applied a different order',
    );
  });

  it('throws when App Store Connect dropped a placement', async () => {
    await expect(harness([ordering(['p-2'])]).api.orderPlacements('vl-1', 'IPHONE', ['p-2', 'p-1'])).rejects.toThrow('applied a different order');
  });

  it('accepts a response that does not echo orderedPlacements (unverified)', async () => {
    await expect(harness([ordering(undefined)]).api.orderPlacements('vl-1', 'IPHONE', ['p-2', 'p-1'])).resolves.toBeUndefined();
  });

  // Bug: api.ts orderPlacements treats an explicit empty orderedPlacements like an absent one (relIds -> []), so it passes unchecked.
  it('throws when App Store Connect answers an explicitly empty orderedPlacements', async () => {
    await expect(harness([ordering([])]).api.orderPlacements('vl-1', 'IPHONE', ['p-2', 'p-1'])).rejects.toThrow('applied a different order');
  });

  it('a POST with no body is an error', async () => {
    await expect(harness([noContent]).api.orderPlacements('vl-1', 'IPHONE', ['p-1'])).rejects.toThrow('returned no ordering request');
  });
});

describe('write payloads', () => {
  it('"" clears a field (null) and undefined leaves it out', async () => {
    const { api, sent } = harness([noContent]);
    await api.updateVersionLocalization('vl-1', { description: 'D', keywords: '', whatsNew: undefined });
    expect(sent[0]!.body).toEqual({ data: { type: 'appStoreVersionLocalizations', id: 'vl-1', attributes: { description: 'D', keywords: null } } });
  });

  it('"" clears a category slot (data: null)', async () => {
    const { api, sent } = harness([noContent]);
    await api.updateAppInfoCategories('ai-1', { primaryCategory: 'GAMES', secondaryCategory: '', primarySubcategoryOne: undefined });
    expect(sent[0]!.body).toEqual({
      data: { type: 'appInfos', id: 'ai-1', relationships: { primaryCategory: { data: { type: 'appCategories', id: 'GAMES' } }, secondaryCategory: { data: null } } },
    });
  });

  it('createVersion with no body back is an error, not a version', async () => {
    await expect(harness([noContent]).api.createVersion('3.0.0', undefined)).rejects.toThrow('POST /v1/appStoreVersions returned no version');
  });
});
