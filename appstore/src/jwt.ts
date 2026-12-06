import { sign } from 'node:crypto';
import type { ApiKey } from './key';

/** Apple rejects tokens that live longer than 20 minutes. */
export const TOKEN_TTL_SECONDS = 15 * 60;
export const AUDIENCE = 'appstoreconnect-v1';

const b64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

export interface Token {
  jwt: string;
  expiresAt: number;
}

/** An ES256 App Store Connect token issued at `nowSeconds`. */
export function makeToken(key: ApiKey, nowSeconds: number): Token {
  const expiresAt = nowSeconds + TOKEN_TTL_SECONDS;
  const input = `${b64url({ alg: 'ES256', kid: key.keyId, typ: 'JWT' })}.${b64url({
    iss: key.issuerId,
    iat: nowSeconds,
    exp: expiresAt,
    aud: AUDIENCE,
  })}`;
  const signature = sign('sha256', Buffer.from(input), { key: key.privateKey, dsaEncoding: 'ieee-p1363' });
  return { jwt: `${input}.${signature.toString('base64url')}`, expiresAt };
}
