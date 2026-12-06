import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AUDIENCE, makeToken, TOKEN_TTL_SECONDS } from '../src/jwt';
import type { ApiKey } from '../src/key';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const key: ApiKey = { keyId: 'KEYID123', issuerId: 'issuer-uuid', privateKey };
const NOW = 1_800_000_000;

const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;

describe('makeToken', () => {
  const token = makeToken(key, NOW);
  const [header, payload, signature] = token.jwt.split('.') as [string, string, string];

  it('is three base64url parts', () => {
    expect(token.jwt.split('.')).toHaveLength(3);
    expect(token.jwt).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  });

  it('header is ES256 with the key id', () => {
    expect(decode(header)).toEqual({ alg: 'ES256', kid: 'KEYID123', typ: 'JWT' });
  });

  it('payload has iss, aud, iat and exp', () => {
    expect(AUDIENCE).toBe('appstoreconnect-v1');
    expect(decode(payload)).toEqual({ iss: 'issuer-uuid', iat: NOW, exp: NOW + TOKEN_TTL_SECONDS, aud: 'appstoreconnect-v1' });
  });

  it('lives at most 20 minutes, and expiresAt matches exp', () => {
    const p = decode(payload) as { iat: number; exp: number };
    expect(p.exp - p.iat).toBeGreaterThan(0);
    expect(p.exp - p.iat).toBeLessThanOrEqual(1200);
    expect(token.expiresAt).toBe(p.exp);
  });

  it('signature is a 64-byte P1363 ES256 signature that verifies with the public key', () => {
    const sig = Buffer.from(signature, 'base64url');
    expect(sig).toHaveLength(64);
    expect(verify('sha256', Buffer.from(`${header}.${payload}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, sig)).toBe(true);
  });

  it('signature does not verify over a tampered payload', () => {
    const forged = Buffer.from(JSON.stringify({ ...decode(payload), iss: 'other' })).toString('base64url');
    const sig = Buffer.from(signature, 'base64url');
    expect(verify('sha256', Buffer.from(`${header}.${forged}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, sig)).toBe(false);
  });
});
