import { spawnSync } from 'node:child_process';
import { createPrivateKey, type KeyObject } from 'node:crypto';
import { AscCliError } from './errors';

export const ENV_KEY = 'ASC_API_KEY_JSON';

export type KeySource =
  | { kind: 'doppler'; project: string; config: string; secret: string }
  | { kind: 'env'; variable: string };

const DOPPLER_PART_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

/** A key source that does not parse may be the secret itself, pasted by mistake, so errors never show it. */
export function parseKeySource(source: string): KeySource {
  if (source.startsWith('doppler:')) {
    const parts = source.slice('doppler:'.length).split('/');
    if (parts.length !== 3 || !parts.every((p) => DOPPLER_PART_RE.test(p))) {
      throw new AscCliError('key source: expected doppler:<project>/<config>/<SECRET> (value not shown)');
    }
    const [project, config, secret] = parts as [string, string, string];
    return { kind: 'doppler', project, config, secret };
  }
  if (source.startsWith('env:')) {
    const variable = source.slice('env:'.length);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(variable)) {
      throw new AscCliError('key source: expected env:<VARIABLE> (value not shown)');
    }
    return { kind: 'env', variable };
  }
  throw new AscCliError(
    'key source: must be doppler:<project>/<config>/<SECRET> or env:<VARIABLE>, not the key or password itself (value not shown)',
  );
}

export type Runner = (cmd: string, args: string[]) => { status: number | null; stdout: string; stderr: string; error?: Error };

export const defaultRunner: Runner = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1024 * 1024 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error };
};

export interface Secret {
  value: string;
  /** Where it came from, for messages; never the value. */
  origin: string;
}

/** Reads a secret named by a key source. Errors name the source, never the value. */
export function readSecret(
  source: string,
  env: NodeJS.ProcessEnv = process.env,
  run: Runner = defaultRunner,
): Secret {
  if (source.trim() === '') throw new AscCliError('key source is empty');
  const parsed = parseKeySource(source);
  if (parsed.kind === 'env') {
    const value = env[parsed.variable];
    if (!value) throw new AscCliError(`env var ${parsed.variable} is empty or unset`);
    return { value, origin: `env ${parsed.variable}` };
  }
  const origin = `doppler ${parsed.project}/${parsed.config}/${parsed.secret}`;
  const r = run('doppler', ['secrets', 'get', parsed.secret, '--project', parsed.project, '--config', parsed.config, '--plain']);
  if (r.error) throw new AscCliError(`${origin}: could not run doppler (${r.error.message})`);
  if (r.status !== 0) {
    throw new AscCliError(
      `${origin}: doppler exited ${r.status}: ${r.stderr.trim() || '(no error output)'}\n` +
        '  (doppler is scoped by folder: run appstore from inside ~/dev/noldor or ~/dev/private)',
    );
  }
  const value = r.stdout.replace(/\r?\n$/, '');
  if (!value.trim()) throw new AscCliError(`${origin}: secret is empty`);
  return { value, origin };
}

export interface ApiKey {
  keyId: string;
  issuerId: string;
  privateKey: KeyObject;
}

/** Parses fastlane's api_key JSON: {"key_id", "issuer_id", "key"} with key the .p8 PEM. */
export function parseApiKey(raw: string, origin: string): ApiKey {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new AscCliError(`${origin}: value is not valid JSON`);
  }
  const obj = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  const { key_id: keyId, issuer_id: issuerId, key } = obj;
  if (typeof keyId !== 'string' || typeof issuerId !== 'string' || typeof key !== 'string' || !keyId || !issuerId || !key) {
    throw new AscCliError(`${origin}: not an App Store Connect API key (needs key_id, issuer_id and key)`);
  }
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey(key);
  } catch {
    throw new AscCliError(`${origin}: "key" is not a readable PEM private key`);
  }
  if (privateKey.asymmetricKeyType !== 'ec' || privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new AscCliError(`${origin}: "key" is not an EC (P-256) private key`);
  }
  return { keyId, issuerId, privateKey };
}

/**
 * Loads the API key. Precedence: explicit source (--key or config "key"), else env ASC_API_KEY_JSON.
 * A named source that fails never falls back to the env.
 */
export function loadApiKey(
  source: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  run: Runner = defaultRunner,
): ApiKey {
  if (source === undefined) {
    const value = env[ENV_KEY];
    if (!value) {
      throw new AscCliError(
        `no key: pass --key doppler:<project>/<config>/<SECRET>, set "key" in appstore.config.json, or set ${ENV_KEY}`,
      );
    }
    return parseApiKey(value, `env ${ENV_KEY}`);
  }
  const secret = readSecret(source, env, run);
  return parseApiKey(secret.value, secret.origin);
}
