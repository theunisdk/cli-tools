import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AscApiError, AscCliError, AscUnreadResultError, writeOutcome } from '../src/errors';
import { AscHttp, BASE_URL, type HttpDeps, type HttpOptions, type UploadOperation } from '../src/http';
import type { ApiKey } from '../src/key';

const key: ApiKey = { keyId: 'KEYID123', issuerId: 'issuer-uuid', privateKey: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey };

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type Reply = () => Response;
const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Reply => () =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const empty = (status: number, headers: Record<string, string> = {}): Reply => () => new Response(null, { status, headers });
const text = (body: string, status: number): Reply => () => new Response(body, { status });

function harness(replies: Reply[], opts: Partial<HttpOptions> = {}) {
  const sent: Sent[] = [];
  const sleeps: number[] = [];
  const clock = { ms: 1_800_000_000_000 };
  const queue = [...replies];
  const http = new AscHttp(key, { readOnly: false, ...opts }, {
    fetch: async (input, init) => {
      sent.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers: { ...(init?.headers as Record<string, string>) },
        body: init?.body,
      });
      const next = queue.shift();
      if (!next) throw new Error(`unexpected fetch ${init?.method} ${String(input)}`);
      return next();
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    now: () => clock.ms,
  });
  return { http, sent, sleeps, clock };
}

const bearerOf = (s: Sent) => s.headers.Authorization!.replace(/^Bearer /, '');
const iatOf = (jwt: string) => (JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as { iat: number }).iat;

async function rejection(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (err) {
    return err as Error;
  }
  throw new Error('expected a rejection');
}

const rateLimited = { errors: [{ status: '429', code: 'RATE_LIMIT_EXCEEDED', title: 'Rate limit', detail: 'Too many requests' }] };

describe('AscHttp.request', () => {
  it('sends a Bearer JWT to the base URL with the query encoded', async () => {
    const { http, sent } = harness([json({ data: [] })]);
    await http.request('GET', '/v1/apps', { query: { limit: 5, include: ['a', 'b'], skip: undefined } });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(`${BASE_URL}/v1/apps?limit=5&include=a%2Cb`);
    expect(sent[0]!.method).toBe('GET');
    expect(sent[0]!.headers.Authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(sent[0]!.headers['Content-Type']).toBeUndefined();
  });

  it('sends a JSON body with Content-Type', async () => {
    const { http, sent } = harness([json({ data: { type: 't', id: '1' } }, 201)]);
    await http.request('POST', '/v1/x', { body: { data: { type: 't' } } });
    expect(sent[0]!.headers['Content-Type']).toBe('application/json');
    expect(sent[0]!.body).toBe('{"data":{"type":"t"}}');
  });

  it('reuses the token within its lifetime and refreshes it 60s before expiry', async () => {
    const { http, sent, clock } = harness([json({ data: [] }), json({ data: [] }), json({ data: [] })]);
    const t0 = clock.ms;
    await http.request('GET', '/v1/a');
    clock.ms = t0 + 840_000; // 60s left: still reused
    await http.request('GET', '/v1/a');
    clock.ms = t0 + 841_000; // 59s left: refreshed
    await http.request('GET', '/v1/a');
    const [a, b, c] = sent.map(bearerOf) as [string, string, string];
    expect(b).toBe(a);
    expect(c).not.toBe(a);
    expect(iatOf(a)).toBe(t0 / 1000);
    expect(iatOf(c)).toBe(t0 / 1000 + 841);
  });

  it('retries 429 honouring Retry-After, then succeeds', async () => {
    const { http, sent, sleeps } = harness([
      json(rateLimited, 429, { 'Retry-After': '3' }),
      json(rateLimited, 429),
      json(rateLimited, 429, { 'Retry-After': '600' }),
      json({ data: { type: 't', id: '1' } }),
    ]);
    expect(await http.request('GET', '/v1/a')).toEqual({ data: { type: 't', id: '1' } });
    expect(sent).toHaveLength(4);
    // 3s from the header; 2^1 s backoff without one; header capped at 60s.
    expect(sleeps).toEqual([3000, 2000, 60_000]);
  });

  it('retries 429 on a POST too', async () => {
    const { http, sent } = harness([json(rateLimited, 429, { 'Retry-After': '0' }), json({ data: { type: 't', id: '1' } }, 201)]);
    await http.request('POST', '/v1/a', { body: {} });
    expect(sent.map((s) => s.method)).toEqual(['POST', 'POST']);
  });

  it('gives up after maxRetries with an AscApiError carrying status 429 and the error code', async () => {
    const { http, sent, sleeps } = harness([json(rateLimited, 429), json(rateLimited, 429), json(rateLimited, 429)], { maxRetries: 2 });
    const err = await rejection(http.request('GET', '/v1/a'));
    expect(sent).toHaveLength(3);
    expect(sleeps).toEqual([1000, 2000]);
    expect(err).toBeInstanceOf(AscApiError);
    const api = err as AscApiError;
    expect(api.status).toBe(429);
    expect(api.method).toBe('GET');
    expect(api.path).toBe('/v1/a');
    expect(api.hasCode('RATE_LIMIT_EXCEEDED')).toBe(true);
    expect(api.message).toBe('GET /v1/a -> HTTP 429: Too many requests [RATE_LIMIT_EXCEEDED]');
  });

  it('retries a GET after 503', async () => {
    const { http, sent } = harness([empty(503), json({ data: [] })]);
    expect(await http.request('GET', '/v1/a')).toEqual({ data: [] });
    expect(sent).toHaveLength(2);
  });

  it('does not retry a POST after 503 (not idempotent)', async () => {
    const { http, sent, sleeps } = harness([empty(503), json({ data: { type: 't', id: '1' } }, 201)]);
    const err = await rejection(http.request('POST', '/v1/a', { body: {} }));
    expect(sent).toHaveLength(1);
    expect(sleeps).toEqual([]);
    expect((err as AscApiError).status).toBe(503);
  });

  it('does not retry a PATCH or DELETE after 500', async () => {
    for (const method of ['PATCH', 'DELETE']) {
      const { http, sent } = harness([empty(500)]);
      expect(((await rejection(http.request(method, '/v1/a'))) as AscApiError).status).toBe(500);
      expect(sent).toHaveLength(1);
    }
  });

  it('does not retry a 4xx other than 429', async () => {
    const { http, sent } = harness([json({ errors: [{ code: 'NOT_FOUND', detail: 'gone' }] }, 404)]);
    const err = (await rejection(http.request('GET', '/v1/a'))) as AscApiError;
    expect(sent).toHaveLength(1);
    expect(err.status).toBe(404);
  });

  it('parses errors[] into AscApiError', async () => {
    const errors = [
      { status: '409', code: 'ENTITY_ERROR.ATTRIBUTE.INVALID', title: 'Bad attr', detail: 'name too long' },
      { status: '409', code: 'STATE_ERROR', title: 'Wrong state' },
    ];
    const { http } = harness([json({ errors }, 409)]);
    const err = (await rejection(http.request('PATCH', '/v1/a', { body: {} }))) as AscApiError;
    expect(err.errors).toEqual(errors);
    expect(err.hasCode('STATE_ERROR')).toBe(true);
    expect(err.hasCode('OTHER')).toBe(false);
    expect(err.message).toBe('PATCH /v1/a -> HTTP 409: name too long [ENTITY_ERROR.ATTRIBUTE.INVALID]; Wrong state [STATE_ERROR]');
  });

  it('a non-JSON error body becomes one detail item', async () => {
    const { http } = harness([text('  upstream exploded  ', 400)]);
    const err = (await rejection(http.request('GET', '/v1/a'))) as AscApiError;
    expect(err.errors).toEqual([{ detail: 'upstream exploded' }]);
  });

  it('an empty error body is still an error, with no items', async () => {
    const { http } = harness([empty(403)]);
    const err = (await rejection(http.request('GET', '/v1/a'))) as AscApiError;
    expect(err.errors).toEqual([]);
    expect(err.message).toBe('GET /v1/a -> HTTP 403: no error body (HTTP 403)');
  });

  it('204 resolves to undefined', async () => {
    const { http } = harness([empty(204)]);
    expect(await http.request('DELETE', '/v1/a')).toBeUndefined();
  });

  it('a 2xx body that is not JSON is an error, not undefined', async () => {
    const { http } = harness([text('<html>', 200)]);
    await expect(http.request('GET', '/v1/a')).rejects.toThrow('GET /v1/a: HTTP 200 with a body that is not JSON');
  });
  it('a write answered 2xx with a body that is not JSON was applied', async () => {
    const err = await harness([text('<html>', 200)]).http.write('PATCH', '/v1/a', {}).catch((e: unknown) => e);
    expect((err as Error).message).toBe('PATCH /v1/a: HTTP 200 with a body that is not JSON');
    expect(writeOutcome(err)).toBe('applied');
  });
  it('a GET answered 2xx with a body that is not JSON is unmarked', async () => {
    const err = await harness([text('<html>', 200)]).http.request('GET', '/v1/a').catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(AscUnreadResultError);
  });
});

describe('AscHttp read-only guard', () => {
  const op: UploadOperation = { method: 'PUT', url: 'https://upload.example/part1', offset: 0, length: 4, requestHeaders: [] };

  it.each(['POST', 'PATCH', 'DELETE'] as const)('refuses %s before calling fetch', async (method) => {
    const { http, sent } = harness([], { readOnly: true });
    const err = await rejection(http.write(method, '/v1/a', {}));
    expect(err).toBeInstanceOf(AscCliError);
    expect(err.message).toBe(`refusing ${method} /v1/a: validate-only mode never writes to App Store Connect (pass --commit)`);
    expect(sent).toHaveLength(0);
  });

  it('refuses an upload before calling fetch', async () => {
    const { http, sent } = harness([], { readOnly: true });
    await expect(http.upload(op, Buffer.from('abcd'))).rejects.toThrow('refusing PUT upload part at offset 0');
    expect(sent).toHaveLength(0);
  });

  it('allows GET', async () => {
    const { http, sent } = harness([json({ data: [] })], { readOnly: true });
    expect(http.readOnly).toBe(true);
    expect(await http.getAll('/v1/a')).toEqual({ data: [], included: [] });
    expect(sent).toHaveLength(1);
  });
});

describe('AscHttp.getOne', () => {
  it('returns data and included', async () => {
    const { http } = harness([json({ data: { type: 'apps', id: '1' }, included: [{ type: 'x', id: '2' }] })]);
    expect(await http.getOne('/v1/apps/1')).toEqual({ data: { type: 'apps', id: '1' }, included: [{ type: 'x', id: '2' }] });
  });

  it('data: null is returned as null (App Store Connect says none)', async () => {
    const { http } = harness([json({ data: null })]);
    expect(await http.getOne('/v1/apps/1/assetLibrary')).toEqual({ data: null, included: [] });
  });

  it('a body without data, an empty body or a collection is an error, not null', async () => {
    for (const reply of [json({}), empty(204), empty(200), json({ data: [] })]) {
      const { http } = harness([reply]);
      await expect(http.getOne('/v1/x')).rejects.toThrow('GET /v1/x: expected a single resource in the response');
    }
  });
});

describe('AscHttp.getAll', () => {
  it('follows links.next and concatenates data and included', async () => {
    const { http, sent } = harness([
      json({ data: [{ type: 't', id: '1' }], included: [{ type: 'i', id: 'a' }], links: { next: `${BASE_URL}/v1/t?cursor=2` } }),
      json({ data: [{ type: 't', id: '2' }], links: { next: `${BASE_URL}/v1/t?cursor=3` } }),
      json({ data: [{ type: 't', id: '3' }], included: [{ type: 'i', id: 'b' }] }),
    ]);
    const res = await http.getAll('/v1/t', { limit: 1 });
    expect(res.data.map((r) => r.id)).toEqual(['1', '2', '3']);
    expect(res.included.map((r) => r.id)).toEqual(['a', 'b']);
    expect(sent.map((s) => s.url)).toEqual([`${BASE_URL}/v1/t?limit=1`, `${BASE_URL}/v1/t?cursor=2`, `${BASE_URL}/v1/t?cursor=3`]);
    for (const s of sent) expect(s.headers.Authorization).toMatch(/^Bearer /);
  });

  it('an empty collection is a real empty', async () => {
    const { http } = harness([json({ data: [] })]);
    expect(await http.getAll('/v1/t')).toEqual({ data: [], included: [] });
  });

  it.each([
    ['a single resource', json({ data: { type: 't', id: '1' } })],
    ['data: null', json({ data: null })],
    ['no data', json({})],
    ['an empty body', empty(200)],
    ['204', empty(204)],
  ])('throws when a page has %s instead of an array', async (_name, reply) => {
    const { http } = harness([reply]);
    await expect(http.getAll('/v1/t')).rejects.toThrow('GET /v1/t: expected a collection in the response');
  });

  it('throws when a later page is not a collection, rather than returning the first page', async () => {
    const { http } = harness([json({ data: [{ type: 't', id: '1' }], links: { next: `${BASE_URL}/v1/t?cursor=2` } }), json({ data: null })]);
    await expect(http.getAll('/v1/t')).rejects.toThrow('expected a collection');
  });

  it('a failing later page rejects the whole list', async () => {
    const { http } = harness([json({ data: [{ type: 't', id: '1' }], links: { next: `${BASE_URL}/v1/t?cursor=2` } }), empty(404)]);
    expect(((await rejection(http.getAll('/v1/t'))) as AscApiError).status).toBe(404);
  });

  it('refuses to follow more than 100 pages', async () => {
    const page = json({ data: [{ type: 't', id: '1' }], links: { next: `${BASE_URL}/v1/t?again` } });
    const { http, sent } = harness(Array.from({ length: 101 }, () => page));
    await expect(http.getAll('/v1/t')).rejects.toThrow('GET /v1/t: more than 100 pages; refusing to continue');
    expect(sent).toHaveLength(100);
  });
});

describe('AscHttp.write', () => {
  it('returns the written resource', async () => {
    const { http } = harness([json({ data: { type: 't', id: '9' } }, 201)]);
    expect(await http.write('POST', '/v1/t', {})).toEqual({ type: 't', id: '9' });
  });

  it('204 and data: null both resolve to undefined', async () => {
    expect(await harness([empty(204)]).http.write('DELETE', '/v1/t/1')).toBeUndefined();
    expect(await harness([json({ data: null })]).http.write('PATCH', '/v1/t/1', {})).toBeUndefined();
  });

  it('a collection where one resource is expected is an error', async () => {
    const { http } = harness([json({ data: [] }, 200)]);
    await expect(http.write('PATCH', '/v1/t/1', {})).rejects.toThrow('PATCH /v1/t/1: expected a single resource in the response');
  });
});

describe('AscHttp.upload', () => {
  const data = Buffer.from('0123456789');
  const op = (over: Partial<UploadOperation> = {}): UploadOperation => ({
    method: 'PUT',
    url: 'https://upload.example/part',
    offset: 3,
    length: 4,
    requestHeaders: [
      { name: 'Content-Type', value: 'image/png' },
      { name: 'x-amz-meta', value: 'm' },
    ],
    ...over,
  });

  it('sends exactly bytes [offset, offset+length) with the op headers and no API auth', async () => {
    const { http, sent } = harness([empty(200)]);
    await http.upload(op(), data);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('https://upload.example/part');
    expect(sent[0]!.method).toBe('PUT');
    expect(sent[0]!.headers).toEqual({ 'Content-Type': 'image/png', 'x-amz-meta': 'm' });
    expect(Buffer.from(sent[0]!.body as Uint8Array).toString()).toBe('3456');
  });

  it('sends the last byte of the file', async () => {
    const { http, sent } = harness([empty(200)]);
    await http.upload(op({ offset: 6, length: 4 }), data);
    expect(Buffer.from(sent[0]!.body as Uint8Array).toString()).toBe('6789');
  });

  it('refuses an op whose range runs past the data, before calling fetch', async () => {
    const { http, sent } = harness([]);
    await expect(http.upload(op({ offset: 8, length: 4 }), data)).rejects.toThrow('upload operation wants bytes 8..12 of a 10-byte file');
    expect(sent).toHaveLength(0);
  });

  it('retries 429 then succeeds', async () => {
    const { http, sent, sleeps } = harness([empty(429, { 'Retry-After': '1' }), empty(200)]);
    await http.upload(op(), data);
    expect(sent).toHaveLength(2);
    expect(sleeps).toEqual([1000]);
  });

  it('a failed part is an error', async () => {
    const { http } = harness([empty(500)]);
    await expect(http.upload(op(), data)).rejects.toThrow('upload part at offset 3 failed: HTTP 500');
  });
});

describe('AscHttp.download', () => {
  it('returns the bytes without API auth', async () => {
    const { http, sent } = harness([() => new Response(Buffer.from([1, 2, 3]), { status: 200 })]);
    expect(await http.download('https://cdn.example/a.png')).toEqual(Buffer.from([1, 2, 3]));
    expect(sent[0]!.headers.Authorization).toBeUndefined();
  });

  it('a non-2xx download is an error, not empty bytes', async () => {
    const { http } = harness([empty(404)]);
    await expect(http.download('https://cdn.example/a.png')).rejects.toThrow('download failed: HTTP 404 for https://cdn.example/a.png');
  });
});

describe('AscHttp token scope', () => {
  it('never sends the bearer token to a links.next on another host', async () => {
    const { http, sent } = harness([json({ data: [{ type: 't', id: '1' }], links: { next: 'https://evil.example/v1/t?cursor=2' } })]);
    await expect(http.getAll('/v1/t')).rejects.toThrow('refusing to send the API token to https://evil.example');
    expect(sent).toHaveLength(1);
  });
});

describe('AscHttp timeouts', () => {
  // A body that errors only when the signal fires, as a stalled body does under real fetch.
  const stalledBody = (signal: AbortSignal) =>
    new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"da'));
        signal.addEventListener('abort', () => c.error(signal.reason), { once: true });
      },
    });
  // A body whose stream already errored, so cancelling it rejects.
  const erroredBody = () =>
    new ReadableStream<Uint8Array>({
      start(c) {
        c.error(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
      },
    });
  const withFetch = (fetch: HttpDeps['fetch']) =>
    new AscHttp(key, { readOnly: false, timeoutMs: 50 }, { fetch, sleep: async () => {}, now: () => 1_800_000_000_000 });
  // A fake fetch that settles only through init.signal, as real fetch does.
  const stalling = (stall: 'reply' | 'body', status = 200) =>
    withFetch((_input, init) => {
      const signal = init?.signal;
      if (!signal) return Promise.reject(new Error('fetch called without a signal'));
      if (stall === 'reply') {
        return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      }
      return Promise.resolve(new Response(stalledBody(signal), { status }));
    });
  const part: UploadOperation = { method: 'PUT', url: 'https://upload.example/part', offset: 3, length: 4, requestHeaders: [] };
  const data = Buffer.from('0123456789');
  const mayHaveApplied = '; it may or may not have been applied, so re-run to see what is left';
  const bodyStalled = (status: number) => `HTTP ${status}, but the response body was not complete 0.05s after the request was sent`;

  it('a GET that stalls fails with a timeout, not a hang', async () => {
    await expect(stalling('reply').getOne('/v1/a')).rejects.toThrow('GET /v1/a: no response after 0.05s');
  });
  it('a write that stalls says its outcome is unknown', async () => {
    await expect(stalling('reply').write('PATCH', '/v1/a', {})).rejects.toThrow(`PATCH /v1/a: no response after 0.05s${mayHaveApplied}`);
  });
  it('a GET whose body stalls names the request', async () => {
    await expect(stalling('body').getOne('/v1/a')).rejects.toThrow(new AscCliError(`GET /v1/a: ${bodyStalled(200)}`));
  });
  it('a write whose body stalls after a 2xx says it went through', async () => {
    await expect(stalling('body').write('PATCH', '/v1/a', {})).rejects.toThrow(
      new AscCliError(`PATCH /v1/a: ${bodyStalled(200)}; the write went through, but its result was not read`),
    );
  });
  it('an error body that stalls still names the request and the status', async () => {
    await expect(stalling('body', 409).write('PATCH', '/v1/a', {})).rejects.toThrow(new AscCliError(`PATCH /v1/a: ${bodyStalled(409)}`));
  });
  it.each([
    [200, 'applied'],
    [409, 'not applied'],
    [502, 'unknown'],
  ])('a write whose body stalls after HTTP %i is marked %s', async (status, outcome) => {
    const err = await stalling('body', status).write('PATCH', '/v1/a', {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AscUnreadResultError);
    expect(writeOutcome(err)).toBe(outcome);
  });
  it('a write whose fetch fails with a network error is unknown', async () => {
    const http = withFetch(async () => {
      throw new TypeError('fetch failed');
    });
    expect(writeOutcome(await http.write('PATCH', '/v1/a', {}).catch((e: unknown) => e))).toBe('unknown');
  });
  it('a body read that fails without a timeout keeps its message, and marks a write by its status', async () => {
    const reset = (status: number) =>
      withFetch(async () => new Response(new ReadableStream<Uint8Array>({ start: (c) => c.error(new TypeError('terminated')) }), { status }));
    const write = await reset(200).write('PATCH', '/v1/a', {}).catch((e: unknown) => e);
    expect((write as Error).message).toBe('terminated');
    expect(writeOutcome(write)).toBe('applied');
    expect(writeOutcome(await reset(409).write('PATCH', '/v1/a', {}).catch((e: unknown) => e))).toBe('not applied');
    const get = await reset(200).getOne('/v1/a').catch((e: unknown) => e);
    expect(get).toBeInstanceOf(TypeError);
    expect((get as Error).message).toBe('terminated');
  });
  it('a write answered 2xx with a collection where one resource was expected was applied', async () => {
    const http = withFetch(async () => new Response(JSON.stringify({ data: [] }), { status: 200 }));
    const err = await http.write('PATCH', '/v1/a', {}).catch((e: unknown) => e);
    expect((err as Error).message).toBe('PATCH /v1/a: expected a single resource in the response');
    expect(writeOutcome(err)).toBe('applied');
  });
  it('a write with no answer at all is unknown', async () => {
    expect(writeOutcome(await stalling('reply').write('PATCH', '/v1/a', {}).catch((e: unknown) => e))).toBe('unknown');
  });
  it('a GET whose body stalls is an unmarked AscCliError, as before', async () => {
    const err = await stalling('body').getOne('/v1/a').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AscCliError);
    expect(err).not.toBeInstanceOf(AscUnreadResultError);
    expect((err as Error).name).toBe('AscCliError');
    expect((err as Error).message).toBe(`GET /v1/a: ${bodyStalled(200)}`);
  });
  it('a 429 whose body stalls is still retried', async () => {
    let calls = 0;
    const http = withFetch(async (_input, init) =>
      ++calls === 1
        ? new Response(stalledBody(init!.signal!), { status: 429 })
        : new Response(JSON.stringify({ data: { type: 't', id: '1' } }), { status: 200 }),
    );
    expect((await http.getOne('/v1/a')).data).toEqual({ type: 't', id: '1' });
    expect(calls).toBe(2);
  });
  it('an upload part that stalls says its outcome is unknown', async () => {
    await expect(stalling('reply').upload(part, data)).rejects.toThrow(
      new AscCliError(`upload part at offset 3: no response after 0.05s${mayHaveApplied}`),
    );
  });
  it('an upload part answered 2xx succeeds even when its body stalls', async () => {
    await expect(stalling('body').upload(part, data)).resolves.toBeUndefined();
  });
  it('an upload part answered 429 whose body stalls is still retried', async () => {
    let calls = 0;
    const http = withFetch(async (_input, init) =>
      ++calls === 1 ? new Response(stalledBody(init!.signal!), { status: 429 }) : new Response(null, { status: 200 }),
    );
    await http.upload(part, data);
    expect(calls).toBe(2);
  });
  it('an upload part answered 2xx succeeds even when discarding its body fails', async () => {
    const http = withFetch(async () => new Response(erroredBody(), { status: 200 }));
    await expect(http.upload(part, data)).resolves.toBeUndefined();
  });
  it('a 429 is still retried when discarding its body fails', async () => {
    let calls = 0;
    const http = withFetch(async () =>
      ++calls === 1 ? new Response(erroredBody(), { status: 429 }) : new Response(JSON.stringify({ data: { type: 't', id: '1' } }), { status: 200 }),
    );
    expect((await http.getOne('/v1/a')).data).toEqual({ type: 't', id: '1' });
    expect(calls).toBe(2);
  });
  it('an upload part answered 429 is still retried when discarding its body fails', async () => {
    let calls = 0;
    const http = withFetch(async () => (++calls === 1 ? new Response(erroredBody(), { status: 429 }) : new Response(null, { status: 200 })));
    await http.upload(part, data);
    expect(calls).toBe(2);
  });
  it('a download that stalls names the URL', async () => {
    await expect(stalling('reply').download('https://cdn.example/a.png')).rejects.toThrow(
      new AscCliError('download of https://cdn.example/a.png: no response after 0.05s'),
    );
  });
  it('a download whose body stalls names the URL', async () => {
    await expect(stalling('body').download('https://cdn.example/a.png')).rejects.toThrow(
      new AscCliError(`download of https://cdn.example/a.png: ${bodyStalled(200)}`),
    );
  });
  it('an error that is not a timeout passes through unchanged', async () => {
    const boom = new TypeError('fetch failed');
    const http = withFetch(async () => {
      throw boom;
    });
    expect(await rejection(http.getOne('/v1/a'))).toBe(boom);
  });
  it('a body error that is not a timeout passes through unchanged', async () => {
    const terminated = new TypeError('terminated');
    const http = withFetch(async () => new Response(new ReadableStream({ start: (c) => c.error(terminated) }), { status: 200 }));
    expect(await rejection(http.getOne('/v1/a'))).toBe(terminated);
  });
});
