import { AscApiError, AscCliError, AscUnreadResultError, type AscErrorItem, describeError, outcomeOfStatus } from './errors';
import { makeToken, type Token } from './jwt';
import type { ApiKey } from './key';

export const BASE_URL = 'https://api.appstoreconnect.apple.com';

export interface Resource {
  type: string;
  id: string;
  attributes?: Record<string, unknown>;
  relationships?: Record<string, { data?: { type: string; id: string } | { type: string; id: string }[] | null }>;
}

export interface Document {
  data: Resource | Resource[] | null;
  included?: Resource[];
  links?: { next?: string };
}

export type Query = Record<string, string | number | string[] | undefined>;

export interface HttpDeps {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  /** Milliseconds since the epoch. */
  now: () => number;
}

export const defaultHttpDeps: HttpDeps = {
  fetch: (...args) => fetch(...args),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
};

export interface HttpOptions {
  /** When true, every request but GET is refused before it is sent. */
  readOnly: boolean;
  baseUrl?: string;
  /** Retries after HTTP 429 (and, for GET only, after 5xx). */
  maxRetries?: number;
  /** Per request, response body included. */
  timeoutMs?: number;
}

export interface UploadOperation {
  method: string;
  url: string;
  offset: number;
  length: number;
  requestHeaders: { name: string; value: string }[];
}

const RETRYABLE_GET_STATUS = new Set([500, 502, 503, 504]);
const REFRESH_MARGIN_SECONDS = 60;

function retryDelayMs(res: Response, attempt: number): number {
  const header = res.headers.get('retry-after');
  const seconds = header !== null && /^\d+$/.test(header.trim()) ? Number(header) : 2 ** attempt;
  return Math.min(seconds, 60) * 1000;
}

async function readErrors(res: Response): Promise<AscErrorItem[]> {
  const text = await res.text();
  try {
    const body = JSON.parse(text) as { errors?: AscErrorItem[] };
    if (Array.isArray(body.errors)) return body.errors;
  } catch {
    // not JSON
  }
  return text.trim() ? [{ detail: text.trim().slice(0, 300) }] : [];
}

/** Frees a body whose content is not needed; the status already decided the outcome. */
async function discardBody(res: Response): Promise<void> {
  await res.body?.cancel().catch(() => {});
}

/**
 * The App Store Connect HTTP layer: JWT auth (refreshed before expiry), JSON:API bodies, 429 backoff,
 * pagination, and a read-only guard that refuses every write when the command was not given --commit.
 */
export class AscHttp {
  private token?: Token;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(
    private readonly key: ApiKey,
    private readonly opts: HttpOptions,
    private readonly deps: HttpDeps = defaultHttpDeps,
  ) {
    this.baseUrl = opts.baseUrl ?? BASE_URL;
    this.timeoutMs = opts.timeoutMs ?? 120_000;
    this.maxRetries = opts.maxRetries ?? 5;
  }

  get readOnly(): boolean {
    return this.opts.readOnly;
  }

  private bearer(): string {
    const now = Math.floor(this.deps.now() / 1000);
    if (!this.token || this.token.expiresAt - now < REFRESH_MARGIN_SECONDS) {
      this.token = makeToken(this.key, now);
    }
    return this.token.jwt;
  }

  private guard(method: string, what: string): void {
    if (method !== 'GET' && this.opts.readOnly) {
      throw new AscCliError(`refusing ${method} ${what}: validate-only mode never writes to App Store Connect (pass --commit)`);
    }
  }

  url(path: string, query: Query = {}): string {
    const url = new URL(path.startsWith('http') ? path : `${this.baseUrl}${path}`);
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined) continue;
      url.searchParams.set(k, Array.isArray(v) ? v.join(',') : String(v));
    }
    return url.toString();
  }

  private get timeout(): string {
    return `${Number((this.timeoutMs / 1000).toFixed(2))}s`;
  }

  private async send(url: string, isWrite: boolean, what: string, init: RequestInit): Promise<Response> {
    try {
      return await this.deps.fetch(url, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (err) {
      if ((err as Error).name !== 'TimeoutError') throw err;
      const outcome = isWrite ? '; it may or may not have been applied, so re-run to see what is left' : '';
      throw new AscCliError(`${what}: no response after ${this.timeout}${outcome}`);
    }
  }

  /** Reads a body under the same timeout signal as its request, which aborts a stalled body too. */
  private async readBody<T>(res: Response, isWrite: boolean, what: string, read: (res: Response) => Promise<T>): Promise<T> {
    try {
      return await read(res);
    } catch (err) {
      if ((err as Error).name !== 'TimeoutError') {
        if (!isWrite) throw err;
        throw new AscUnreadResultError(describeError(err), outcomeOfStatus(res.status));
      }
      const outcome = isWrite && res.ok ? '; the write went through, but its result was not read' : '';
      const message = `${what}: HTTP ${res.status}, but the response body was not complete ${this.timeout} after the request was sent${outcome}`;
      throw isWrite ? new AscUnreadResultError(message, outcomeOfStatus(res.status)) : new AscCliError(message);
    }
  }

  /** One API call. Resolves to the parsed body, or undefined for 204. Throws AscApiError on any non-2xx. */
  async request(method: string, path: string, opts: { query?: Query; body?: unknown } = {}): Promise<Document | undefined> {
    const url = this.url(path, opts.query);
    if (new URL(url).origin !== new URL(this.baseUrl).origin) {
      throw new AscCliError(`refusing to send the API token to ${new URL(url).origin}, which is not App Store Connect`);
    }
    const shown = url.replace(this.baseUrl, '');
    this.guard(method, shown);
    const what = `${method} ${shown}`;
    const isWrite = method !== 'GET';
    for (let attempt = 0; ; attempt++) {
      const res = await this.send(url, isWrite, what, {
        method,
        headers: {
          Authorization: `Bearer ${this.bearer()}`,
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
      const retryable = res.status === 429 || (method === 'GET' && RETRYABLE_GET_STATUS.has(res.status));
      if (retryable && attempt < this.maxRetries) {
        await discardBody(res);
        await this.deps.sleep(retryDelayMs(res, attempt));
        continue;
      }
      if (!res.ok) {
        throw new AscApiError(method, shown, res.status, await this.readBody(res, isWrite, what, readErrors));
      }
      if (res.status === 204) return undefined;
      const text = await this.readBody(res, isWrite, what, (r) => r.text());
      if (!text.trim()) return undefined;
      try {
        return JSON.parse(text) as Document;
      } catch {
        const message = `${method} ${shown}: HTTP ${res.status} with a body that is not JSON`;
        throw isWrite ? new AscUnreadResultError(message, 'applied') : new AscCliError(message);
      }
    }
  }

  /** GET of a single resource. A null `data` is returned as null; a missing body is an error. */
  async getOne(path: string, query?: Query): Promise<{ data: Resource | null; included: Resource[] }> {
    const doc = await this.request('GET', path, { query });
    if (!doc || doc.data === undefined || Array.isArray(doc.data)) {
      throw new AscCliError(`GET ${path}: expected a single resource in the response`);
    }
    return { data: doc.data, included: doc.included ?? [] };
  }

  /** GET of a collection, following links.next until the last page. */
  async getAll(path: string, query?: Query): Promise<{ data: Resource[]; included: Resource[] }> {
    const data: Resource[] = [];
    const included: Resource[] = [];
    let next: string | undefined = this.url(path, query);
    for (let page = 0; next; page++) {
      if (page >= 100) throw new AscCliError(`GET ${path}: more than 100 pages; refusing to continue`);
      const doc = await this.request('GET', next);
      if (!doc || !Array.isArray(doc.data)) {
        throw new AscCliError(`GET ${path}: expected a collection in the response`);
      }
      data.push(...doc.data);
      included.push(...(doc.included ?? []));
      next = doc.links?.next;
    }
    return { data, included };
  }

  async write(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<Resource | undefined> {
    const doc = await this.request(method, path, { body });
    if (!doc || doc.data === null || doc.data === undefined) return undefined;
    if (Array.isArray(doc.data)) throw new AscUnreadResultError(`${method} ${path}: expected a single resource in the response`, 'applied');
    return doc.data;
  }

  /** Sends one part of an asset upload to the URL App Store Connect handed out (no API auth). */
  async upload(op: UploadOperation, data: Buffer): Promise<void> {
    this.guard(op.method, `upload part at offset ${op.offset}`);
    const chunk = data.subarray(op.offset, op.offset + op.length);
    if (chunk.length !== op.length) {
      throw new AscCliError(`upload operation wants bytes ${op.offset}..${op.offset + op.length} of a ${data.length}-byte file`);
    }
    const what = `upload part at offset ${op.offset}`;
    for (let attempt = 0; ; attempt++) {
      const res = await this.send(op.url, true, what, {
        method: op.method,
        headers: Object.fromEntries(op.requestHeaders.map((h) => [h.name, h.value])),
        body: new Uint8Array(chunk),
      });
      if (res.status === 429 && attempt < this.maxRetries) {
        await discardBody(res);
        await this.deps.sleep(retryDelayMs(res, attempt));
        continue;
      }
      if (!res.ok) {
        throw new AscCliError(`upload part at offset ${op.offset} failed: HTTP ${res.status}`);
      }
      await discardBody(res);
      return;
    }
  }

  /** Plain GET of a public URL (image renditions). */
  async download(url: string): Promise<Buffer> {
    const what = `download of ${url}`;
    const res = await this.send(url, false, what, { method: 'GET' });
    if (!res.ok) throw new AscCliError(`download failed: HTTP ${res.status} for ${url}`);
    return Buffer.from(await this.readBody(res, false, what, (r) => r.arrayBuffer()));
  }
}
