import { androidpublisher, auth } from '@googleapis/androidpublisher';
import { Readable } from 'node:stream';
import { PlayCliError } from './errors';

export type ReleaseStatus = 'draft' | 'inProgress' | 'halted' | 'completed' | 'statusUnspecified';

export interface LocalizedText {
  language: string;
  text: string;
}

export interface Release {
  name?: string;
  versionCodes?: string[];
  status?: string;
  userFraction?: number;
  releaseNotes?: LocalizedText[];
  inAppUpdatePriority?: number;
  countryTargeting?: unknown;
}

export interface Track {
  track: string;
  releases?: Release[];
}

export interface Listing {
  language: string;
  title?: string;
  shortDescription?: string;
  fullDescription?: string;
  video?: string;
}

export interface LiveImage {
  id: string;
  sha256: string;
  url: string;
}

export type ImageType =
  | 'icon'
  | 'featureGraphic'
  | 'phoneScreenshots'
  | 'sevenInchScreenshots'
  | 'tenInchScreenshots';

export interface CommitOptions {
  changesNotSentForReview: boolean;
}

/**
 * The subset of the Play Developer API (androidpublisher v3) this CLI uses.
 * Every method throws on an API failure; an empty result is always a real, successful empty.
 */
export interface PlayApi {
  insertEdit(): Promise<string>;
  deleteEdit(editId: string): Promise<void>;
  validateEdit(editId: string): Promise<void>;
  commitEdit(editId: string, opts: CommitOptions): Promise<void>;
  listTracks(editId: string): Promise<Track[]>;
  updateTrack(editId: string, track: Track): Promise<Track>;
  listListings(editId: string): Promise<Listing[]>;
  updateListing(editId: string, listing: Listing): Promise<void>;
  listImages(editId: string, language: string, type: ImageType): Promise<LiveImage[]>;
  deleteAllImages(editId: string, language: string, type: ImageType): Promise<void>;
  uploadImage(editId: string, language: string, type: ImageType, data: Buffer, mimeType: string): Promise<LiveImage>;
  download(url: string): Promise<Buffer>;
}

export const CHANGES_IN_REVIEW_BEHAVIOR = 'ERROR_IF_IN_REVIEW';

function required<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) {
    throw new PlayCliError(`Play API returned no ${what}`);
  }
  return value;
}

function toLiveImage(img: { id?: string | null; sha256?: string | null; url?: string | null }): LiveImage {
  return {
    id: required(img.id, 'image id'),
    sha256: required(img.sha256, 'image sha256'),
    url: required(img.url, 'image url'),
  };
}

function cleanRelease(r: Record<string, unknown>): Release {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) {
    if (v !== null && v !== undefined) out[k] = v;
  }
  return out as Release;
}

export function createPlayApi(packageName: string, serviceAccount: Record<string, unknown>): PlayApi {
  const client = androidpublisher({
    version: 'v3',
    auth: new auth.JWT({
      email: serviceAccount.client_email as string,
      key: serviceAccount.private_key as string,
      scopes: ['https://www.googleapis.com/auth/androidpublisher'],
    }),
  });
  const edits = client.edits;

  return {
    async insertEdit() {
      const res = await edits.insert({ packageName, requestBody: {} });
      return required(res.data.id, 'edit id');
    },
    async deleteEdit(editId) {
      await edits.delete({ packageName, editId });
    },
    async validateEdit(editId) {
      await edits.validate({ packageName, editId });
    },
    async commitEdit(editId, opts) {
      await edits.commit({
        packageName,
        editId,
        changesNotSentForReview: opts.changesNotSentForReview,
        changesInReviewBehavior: CHANGES_IN_REVIEW_BEHAVIOR,
      });
    },
    async listTracks(editId) {
      const res = await edits.tracks.list({ packageName, editId });
      return (res.data.tracks ?? []).map((t) => ({
        track: required(t.track, 'track name'),
        releases: (t.releases ?? []).map((r) => cleanRelease(r as Record<string, unknown>)),
      }));
    },
    async updateTrack(editId, track) {
      const res = await edits.tracks.update({
        packageName,
        editId,
        track: track.track,
        requestBody: track as never,
      });
      return {
        track: required(res.data.track, 'track name'),
        releases: (res.data.releases ?? []).map((r) => cleanRelease(r as Record<string, unknown>)),
      };
    },
    async listListings(editId) {
      const res = await edits.listings.list({ packageName, editId });
      return (res.data.listings ?? []).map((l) => ({
        language: required(l.language, 'listing language'),
        title: l.title ?? undefined,
        shortDescription: l.shortDescription ?? undefined,
        fullDescription: l.fullDescription ?? undefined,
        video: l.video ?? undefined,
      }));
    },
    async updateListing(editId, listing) {
      await edits.listings.update({
        packageName,
        editId,
        language: listing.language,
        requestBody: listing,
      });
    },
    async listImages(editId, language, imageType) {
      const res = await edits.images.list({ packageName, editId, language, imageType });
      return (res.data.images ?? []).map(toLiveImage);
    },
    async deleteAllImages(editId, language, imageType) {
      await edits.images.deleteall({ packageName, editId, language, imageType });
    },
    async uploadImage(editId, language, imageType, data, mimeType) {
      const res = await edits.images.upload({
        packageName,
        editId,
        language,
        imageType,
        media: { mimeType, body: Readable.from(data) },
      });
      return toLiveImage(required(res.data.image, 'uploaded image'));
    },
    async download(url) {
      const res = await fetch(url);
      if (!res.ok) {
        throw new PlayCliError(`download failed: HTTP ${res.status} for ${url}`);
      }
      return Buffer.from(await res.arrayBuffer());
    },
  };
}
