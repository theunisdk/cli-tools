import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AscCliError } from '../src/errors';
import { ENV_KEY, loadApiKey, parseApiKey, parseKeySource, readSecret, type Runner } from '../src/key';

const ecPem = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
const keyJson = (over: Record<string, unknown> = {}) => JSON.stringify({ key_id: 'KEYID123', issuer_id: 'issuer-uuid', key: ecPem, ...over });

/** Planted inside bad values: no error message may ever echo it. */
const SENTINEL = 'SENTINEL-SECRET-7f3a9c';

function runner(result: ReturnType<Runner>) {
  const calls: [string, string[]][] = [];
  const run: Runner = (cmd, args) => {
    calls.push([cmd, args]);
    return result;
  };
  return { run, calls };
}

const neverRun: Runner = () => {
  throw new Error('runner must not be called');
};

function errorOf(fn: () => unknown): Error {
  try {
    fn();
  } catch (err) {
    return err as Error;
  }
  throw new Error('expected a throw');
}

describe('parseKeySource', () => {
  it('parses doppler:<project>/<config>/<SECRET>', () => {
    expect(parseKeySource('doppler:proj/prd/ASC_KEY')).toEqual({ kind: 'doppler', project: 'proj', config: 'prd', secret: 'ASC_KEY' });
  });

  it('parses env:<VARIABLE>', () => {
    expect(parseKeySource('env:MY_KEY_1')).toEqual({ kind: 'env', variable: 'MY_KEY_1' });
  });

  it.each(['doppler:proj/prd', 'doppler:proj/prd/S/extra', 'doppler:proj//S', 'doppler:/prd/S', 'doppler:'])(
    'rejects malformed doppler source %s',
    (src) => {
      expect(() => parseKeySource(src)).toThrow('expected doppler:<project>/<config>/<SECRET>');
    },
  );

  it.each(['env:', 'env:1ABC', 'env:A-B', 'env:A B'])('rejects malformed env source %s', (src) => {
    expect(() => parseKeySource(src)).toThrow('expected env:<VARIABLE>');
  });

  it('rejects an unknown scheme', () => {
    expect(() => parseKeySource('file:/tmp/key.json')).toThrow('must be doppler:<project>/<config>/<SECRET> or env:<VARIABLE>');
  });
});

describe('readSecret', () => {
  it('runs doppler secrets get with exact args and strips one trailing newline', () => {
    const { run, calls } = runner({ status: 0, stdout: 'value\n', stderr: '' });
    expect(readSecret('doppler:proj/prd/ASC_KEY', {}, run)).toEqual({ value: 'value', origin: 'doppler proj/prd/ASC_KEY' });
    expect(calls).toEqual([['doppler', ['secrets', 'get', 'ASC_KEY', '--project', 'proj', '--config', 'prd', '--plain']]]);
  });

  it('a non-zero doppler exit is an error naming the source and stderr', () => {
    const { run } = runner({ status: 1, stdout: '', stderr: 'Unable to fetch secret\n' });
    expect(() => readSecret('doppler:proj/prd/ASC_KEY', {}, run)).toThrow('doppler proj/prd/ASC_KEY: doppler exited 1: Unable to fetch secret');
  });

  // Bug: key.ts readSecret echoes stdout (the --plain secret channel) into the error when stderr is empty.
  it('a non-zero doppler exit never echoes stdout, which carries the secret value', () => {
    const { run } = runner({ status: 2, stdout: `{"key":"${SENTINEL}"}`, stderr: '' });
    expect(errorOf(() => readSecret('doppler:p/c/S', {}, run)).message).not.toContain(SENTINEL);
  });

  it('a doppler binary that cannot run is an error', () => {
    const { run } = runner({ status: null, stdout: '', stderr: '', error: new Error('spawn doppler ENOENT') });
    expect(() => readSecret('doppler:p/c/S', {}, run)).toThrow('doppler p/c/S: could not run doppler (spawn doppler ENOENT)');
  });

  it('an empty or whitespace doppler secret is an error, not an empty value', () => {
    expect(() => readSecret('doppler:p/c/S', {}, runner({ status: 0, stdout: '\n', stderr: '' }).run)).toThrow('doppler p/c/S: secret is empty');
    expect(() => readSecret('doppler:p/c/S', {}, runner({ status: 0, stdout: '  \n', stderr: '' }).run)).toThrow('secret is empty');
  });

  it('reads env:<VAR> from the given env without running anything', () => {
    expect(readSecret('env:MY_KEY', { MY_KEY: 'v' }, neverRun)).toEqual({ value: 'v', origin: 'env MY_KEY' });
  });

  it('an unset or empty env var is an error', () => {
    expect(() => readSecret('env:MY_KEY', {}, neverRun)).toThrow('env var MY_KEY is empty or unset');
    expect(() => readSecret('env:MY_KEY', { MY_KEY: '' }, neverRun)).toThrow('env var MY_KEY is empty or unset');
  });

  it('a blank source is an error', () => {
    expect(() => readSecret('  ', {}, neverRun)).toThrow('key source is empty');
  });
});

describe('parseApiKey', () => {
  it('reads key_id, issuer_id and an EC private key', () => {
    const k = parseApiKey(keyJson(), 'test');
    expect(k.keyId).toBe('KEYID123');
    expect(k.issuerId).toBe('issuer-uuid');
    expect(k.privateKey.asymmetricKeyType).toBe('ec');
  });

  it('rejects a value that is not JSON without echoing it', () => {
    const err = errorOf(() => parseApiKey(`not json ${SENTINEL}`, 'env X'));
    expect(err).toBeInstanceOf(AscCliError);
    expect(err.message).toBe('env X: value is not valid JSON');
  });

  it.each([
    ['key_id', { key_id: undefined }],
    ['issuer_id', { issuer_id: undefined }],
    ['key', { key: undefined }],
    ['empty key_id', { key_id: '' }],
    ['numeric issuer_id', { issuer_id: 42 }],
  ])('rejects a key missing %s', (_name, over) => {
    expect(() => parseApiKey(keyJson(over), 'o')).toThrow('o: not an App Store Connect API key (needs key_id, issuer_id and key)');
  });

  it('rejects a JSON array or scalar', () => {
    expect(() => parseApiKey('[]', 'o')).toThrow('not an App Store Connect API key');
    expect(() => parseApiKey('"x"', 'o')).toThrow('not an App Store Connect API key');
    expect(() => parseApiKey('null', 'o')).toThrow('not an App Store Connect API key');
  });

  it('rejects a key that is not PEM without echoing it', () => {
    const err = errorOf(() => parseApiKey(keyJson({ key: `-----BEGIN PRIVATE KEY-----\n${SENTINEL}\n-----END PRIVATE KEY-----` }), 'o'));
    expect(err.message).toBe('o: "key" is not a readable PEM private key');
  });

  it('rejects an RSA key', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    expect(() => parseApiKey(keyJson({ key: rsa }), 'o')).toThrow('o: "key" is not an EC (P-256) private key');
  });

  // Bug: key.ts parseApiKey checks asymmetricKeyType === 'ec' only, so a P-384 key passes and signs bad ES256 tokens.
  it('rejects an EC key on a curve other than P-256', () => {
    const p384 = generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    expect(() => parseApiKey(keyJson({ key: p384 }), 'o')).toThrow('not an EC (P-256) private key');
  });

  it('no rejection message contains the bad value', () => {
    const bad = [
      `{"key_id":"${SENTINEL}"`,
      JSON.stringify({ key_id: SENTINEL, issuer_id: 'i' }),
      JSON.stringify({ key_id: 'k', issuer_id: 'i', key: SENTINEL }),
      JSON.stringify({ key_id: 'k', issuer_id: 'i', key: `-----BEGIN EC PRIVATE KEY-----\n${SENTINEL}\n-----END EC PRIVATE KEY-----` }),
    ];
    for (const raw of bad) {
      expect(errorOf(() => parseApiKey(raw, 'o')).message).not.toContain(SENTINEL);
    }
  });
});

describe('loadApiKey', () => {
  it('without a source reads env ASC_API_KEY_JSON', () => {
    expect(loadApiKey(undefined, { [ENV_KEY]: keyJson() }, neverRun).keyId).toBe('KEYID123');
  });

  it('without a source or env is an error naming every way to give a key', () => {
    expect(() => loadApiKey(undefined, {}, neverRun)).toThrow(`no key: pass --key doppler:<project>/<config>/<SECRET>, set "key" in appstore.config.json, or set ${ENV_KEY}`);
  });

  it('an explicit source beats env ASC_API_KEY_JSON', () => {
    const { run, calls } = runner({ status: 0, stdout: keyJson({ key_id: 'FROM_DOPPLER' }), stderr: '' });
    expect(loadApiKey('doppler:p/c/S', { [ENV_KEY]: keyJson({ key_id: 'FROM_ENV' }) }, run).keyId).toBe('FROM_DOPPLER');
    expect(calls).toHaveLength(1);
  });

  it('an explicit env: source beats env ASC_API_KEY_JSON', () => {
    const env = { [ENV_KEY]: keyJson({ key_id: 'FROM_DEFAULT' }), OTHER: keyJson({ key_id: 'FROM_OTHER' }) };
    expect(loadApiKey('env:OTHER', env, neverRun).keyId).toBe('FROM_OTHER');
  });

  it('a named doppler source that fails never falls back to env', () => {
    const { run } = runner({ status: 1, stdout: '', stderr: 'denied' });
    expect(() => loadApiKey('doppler:p/c/S', { [ENV_KEY]: keyJson() }, run)).toThrow('doppler exited 1: denied');
  });

  it('a named env source that is unset never falls back to ASC_API_KEY_JSON', () => {
    expect(() => loadApiKey('env:MISSING', { [ENV_KEY]: keyJson() }, neverRun)).toThrow('env var MISSING is empty or unset');
  });

  it('an empty named source never falls back to env', () => {
    expect(() => loadApiKey('', { [ENV_KEY]: keyJson() }, neverRun)).toThrow('key source is empty');
  });

  it('a named source holding a bad key fails with its origin and without the value', () => {
    const { run } = runner({ status: 0, stdout: `{"key_id":"k","issuer_id":"i","key":"${SENTINEL}"}`, stderr: '' });
    const err = errorOf(() => loadApiKey('doppler:p/c/S', { [ENV_KEY]: keyJson() }, run));
    expect(err.message).toBe('doppler p/c/S: "key" is not a readable PEM private key');
  });

  it('a bad env ASC_API_KEY_JSON fails without the value', () => {
    const err = errorOf(() => loadApiKey(undefined, { [ENV_KEY]: `{${SENTINEL}` }, neverRun));
    expect(err.message).toBe(`env ${ENV_KEY}: value is not valid JSON`);
  });
});

describe('key source errors never show the value', () => {
  const PEM = 'SENTINEL-PEM-7f3a';
  it.each([
    `{"key_id":"K","issuer_id":"I","key":"-----BEGIN PRIVATE KEY-----${PEM}"}`,
    `hunter2-${PEM}`,
    `doppler:${PEM}`,
    `env:${PEM}-not-a-var`,
  ])('a source that does not parse is not echoed: %#', (source) => {
    expect(errorOf(() => parseKeySource(source)).message).not.toContain(PEM);
  });

  it('a doppler part that looks like an option is refused before doppler runs', () => {
    expect(() => parseKeySource('doppler:--api-host=x/c/S')).toThrow('expected doppler:<project>/<config>/<SECRET>');
  });
});
