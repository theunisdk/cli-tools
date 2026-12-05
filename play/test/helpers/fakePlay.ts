import { createHash } from 'node:crypto';
import type { CommitOptions, ImageType, Listing, LiveImage, PlayApi, Release, Track } from '../../src/api';

export type Method = keyof PlayApi;

export interface Call {
  method: Method;
  args: unknown[];
}

interface StoredImage extends LiveImage {
  data: Buffer;
}

interface State {
  tracks: Map<string, Release[]>;
  listings: Map<string, Listing>;
  images: Map<string, StoredImage[]>;
}

export interface SeedImage {
  data: Buffer;
  /** Overrides the sha256 Play reports, to model a download that does not match. */
  sha256?: string;
}

export interface FakeSeed {
  tracks?: Track[];
  listings?: Listing[];
  images?: { language: string; type: ImageType; images: (Buffer | SeedImage)[] }[];
}

const imageKey = (language: string, type: ImageType) => `${language}|${type}`;

const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');

function cloneState(s: State): State {
  return {
    tracks: new Map([...s.tracks].map(([k, v]) => [k, structuredClone(v)])),
    listings: new Map([...s.listings].map(([k, v]) => [k, { ...v }])),
    images: new Map([...s.images].map(([k, v]) => [k, v.map((img) => ({ ...img }))])),
  };
}

const URL_BASE = 'https://play-lh.fake/img/';

/**
 * In-memory Play Developer API. Committed state is what "live Play" serves; each edit works on
 * a copy that replaces committed state only on commitEdit. Like edits.tracks.update, updateTrack
 * replaces the track's whole release list. Every call is recorded, in order, before any injected
 * failure is thrown.
 */
export class FakePlay implements PlayApi {
  readonly calls: Call[] = [];
  committed: State = { tracks: new Map(), listings: new Map(), images: new Map() };
  private readonly edits = new Map<string, State>();
  private readonly failures = new Map<Method, { err: unknown; remaining: number }>();
  private readonly blobs = new Map<string, Buffer>();
  private nextEdit = 1;
  private nextImage = 1;

  constructor(seed: FakeSeed = {}) {
    for (const t of seed.tracks ?? []) this.committed.tracks.set(t.track, structuredClone(t.releases ?? []));
    for (const l of seed.listings ?? []) this.committed.listings.set(l.language, { ...l });
    for (const set of seed.images ?? []) {
      this.committed.images.set(
        imageKey(set.language, set.type),
        set.images.map((i) => this.store(Buffer.isBuffer(i) ? { data: i } : i)),
      );
    }
  }

  /** Makes every later call to `method` throw `err` (or only the next `times` calls). */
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

  openEdits(): string[] {
    return [...this.edits.keys()];
  }

  liveTrack(name: string): Release[] | undefined {
    return this.committed.tracks.get(name);
  }

  liveImages(language: string, type: ImageType): LiveImage[] {
    return (this.committed.images.get(imageKey(language, type)) ?? []).map(({ id, sha256, url }) => ({ id, sha256, url }));
  }

  private store(img: SeedImage): StoredImage {
    const id = `img-${this.nextImage++}`;
    const url = `${URL_BASE}${id}`;
    this.blobs.set(url, img.data);
    return { id, url, sha256: img.sha256 ?? sha(img.data), data: img.data };
  }

  private record(method: Method, ...args: unknown[]): void {
    this.calls.push({ method, args });
    const f = this.failures.get(method);
    if (f && f.remaining > 0) {
      f.remaining--;
      throw f.err;
    }
  }

  private edit(editId: string): State {
    const s = this.edits.get(editId);
    if (!s) throw new Error(`fake: edit ${editId} does not exist`);
    return s;
  }

  async insertEdit(): Promise<string> {
    this.record('insertEdit');
    const id = `edit-${this.nextEdit++}`;
    this.edits.set(id, cloneState(this.committed));
    return id;
  }

  async deleteEdit(editId: string): Promise<void> {
    this.record('deleteEdit', editId);
    this.edit(editId);
    this.edits.delete(editId);
  }

  async validateEdit(editId: string): Promise<void> {
    this.record('validateEdit', editId);
    this.edit(editId);
  }

  async commitEdit(editId: string, opts: CommitOptions): Promise<void> {
    this.record('commitEdit', editId, opts);
    this.committed = this.edit(editId);
    this.edits.delete(editId);
  }

  async listTracks(editId: string): Promise<Track[]> {
    this.record('listTracks', editId);
    return [...this.edit(editId).tracks].map(([track, releases]) => ({ track, releases: structuredClone(releases) }));
  }

  async updateTrack(editId: string, track: Track): Promise<Track> {
    this.record('updateTrack', editId, structuredClone(track));
    const state = this.edit(editId);
    const releases = structuredClone(track.releases ?? []);
    state.tracks.set(track.track, releases);
    return { track: track.track, releases: structuredClone(releases) };
  }

  async listListings(editId: string): Promise<Listing[]> {
    this.record('listListings', editId);
    return [...this.edit(editId).listings.values()].map((l) => ({ ...l }));
  }

  async updateListing(editId: string, listing: Listing): Promise<void> {
    this.record('updateListing', editId, { ...listing });
    this.edit(editId).listings.set(listing.language, { ...listing });
  }

  async listImages(editId: string, language: string, type: ImageType): Promise<LiveImage[]> {
    this.record('listImages', editId, language, type);
    return (this.edit(editId).images.get(imageKey(language, type)) ?? []).map(({ id, sha256, url }) => ({ id, sha256, url }));
  }

  async deleteAllImages(editId: string, language: string, type: ImageType): Promise<void> {
    this.record('deleteAllImages', editId, language, type);
    this.edit(editId).images.delete(imageKey(language, type));
  }

  async uploadImage(editId: string, language: string, type: ImageType, data: Buffer, mimeType: string): Promise<LiveImage> {
    this.record('uploadImage', editId, language, type, data, mimeType);
    const state = this.edit(editId);
    const img = this.store({ data });
    const key = imageKey(language, type);
    state.images.set(key, [...(state.images.get(key) ?? []), img]);
    return { id: img.id, sha256: img.sha256, url: img.url };
  }

  /** Serves the original bytes for "<url>=s0" and a stand-in resized copy for the bare url. */
  async download(url: string): Promise<Buffer> {
    this.record('download', url);
    if (url.endsWith('=s0')) {
      const data = this.blobs.get(url.slice(0, -'=s0'.length));
      if (data) return data;
    } else if (this.blobs.has(url)) {
      return Buffer.from('resized copy');
    }
    throw new Error(`fake: download 404 for ${url}`);
  }
}
