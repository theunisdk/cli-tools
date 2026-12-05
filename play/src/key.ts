import { spawnSync } from 'node:child_process';
import { PlayCliError } from './errors';

export const ENV_KEY = 'PLAY_SERVICE_ACCOUNT_JSON';

export type KeySource =
  | { kind: 'doppler'; project: string; config: string; secret: string }
  | { kind: 'env'; variable: string };

export function parseKeySource(source: string): KeySource {
  if (source.startsWith('doppler:')) {
    const parts = source.slice('doppler:'.length).split('/');
    if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
      throw new PlayCliError(`key source "${source}": expected doppler:<project>/<config>/<SECRET>`);
    }
    const [project, config, secret] = parts as [string, string, string];
    return { kind: 'doppler', project, config, secret };
  }
  if (source.startsWith('env:')) {
    const variable = source.slice('env:'.length);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(variable)) {
      throw new PlayCliError(`key source "${source}": expected env:<VARIABLE>`);
    }
    return { kind: 'env', variable };
  }
  throw new PlayCliError(`key source "${source}": must start with doppler: or env:`);
}

export type Runner = (cmd: string, args: string[]) => { status: number | null; stdout: string; stderr: string; error?: Error };

const defaultRunner: Runner = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1024 * 1024 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error };
};

function parseServiceAccount(raw: string, origin: string): Record<string, unknown> {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new PlayCliError(`${origin}: value is not valid JSON`);
  }
  const obj = data as Record<string, unknown>;
  if (obj?.type !== 'service_account' || typeof obj.client_email !== 'string' || typeof obj.private_key !== 'string') {
    throw new PlayCliError(`${origin}: not a service-account key (needs type, client_email, private_key)`);
  }
  return obj;
}

/**
 * Loads the service-account JSON. Precedence: explicit source (--key or config "key"),
 * else env PLAY_SERVICE_ACCOUNT_JSON. A named source that fails never falls back to the env.
 */
export function loadServiceAccount(
  source: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
  run: Runner = defaultRunner,
): Record<string, unknown> {
  if (source !== undefined && source.trim() === '') throw new PlayCliError('key source is empty');
  const parsed: KeySource = source !== undefined ? parseKeySource(source) : { kind: 'env', variable: ENV_KEY };
  if (parsed.kind === 'env') {
    const value = env[parsed.variable];
    if (!value) {
      throw new PlayCliError(
        source !== undefined
          ? `env var ${parsed.variable} is empty or unset`
          : `no key: pass --key doppler:<project>/<config>/<SECRET>, set "key" in play.config.json, or set ${ENV_KEY}`,
      );
    }
    return parseServiceAccount(value, `env ${parsed.variable}`);
  }
  const origin = `doppler ${parsed.project}/${parsed.config}/${parsed.secret}`;
  const r = run('doppler', [
    'secrets',
    'get',
    parsed.secret,
    '--project',
    parsed.project,
    '--config',
    parsed.config,
    '--plain',
  ]);
  if (r.error) {
    throw new PlayCliError(`${origin}: could not run doppler (${r.error.message})`);
  }
  if (r.status !== 0) {
    throw new PlayCliError(
      `${origin}: doppler exited ${r.status}: ${r.stderr.trim() || r.stdout.trim()}\n` +
        '  (doppler is scoped by folder: run play from inside ~/dev/noldor or ~/dev/private)',
    );
  }
  if (!r.stdout.trim()) {
    throw new PlayCliError(`${origin}: secret is empty`);
  }
  return parseServiceAccount(r.stdout, origin);
}
