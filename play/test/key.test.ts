import { describe, expect, it } from 'vitest';
import { ENV_KEY, loadServiceAccount, parseKeySource, type Runner } from '../src/key';

const account = { type: 'service_account', client_email: 'ci@x.iam.gserviceaccount.com', private_key: 'KEY' };
const accountJson = JSON.stringify(account);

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

describe('loadServiceAccount: doppler', () => {
  it('runs doppler secrets get with project and config', () => {
    const { run, calls } = runner({ status: 0, stdout: accountJson, stderr: '' });
    expect(loadServiceAccount('doppler:proj/prd/PLAY_KEY', {}, run)).toEqual(account);
    expect(calls).toEqual([['doppler', ['secrets', 'get', 'PLAY_KEY', '--project', 'proj', '--config', 'prd', '--plain']]]);
  });

  it('a non-zero doppler exit is an error even when the env var is set', () => {
    const { run } = runner({ status: 1, stdout: '', stderr: 'Unable to fetch secret' });
    expect(() => loadServiceAccount('doppler:proj/prd/PLAY_KEY', { [ENV_KEY]: accountJson }, run)).toThrow(
      'doppler proj/prd/PLAY_KEY: doppler exited 1: Unable to fetch secret',
    );
  });

  it('a doppler binary that cannot run is an error', () => {
    const { run } = runner({ status: null, stdout: '', stderr: '', error: new Error('spawn doppler ENOENT') });
    expect(() => loadServiceAccount('doppler:p/c/S', { [ENV_KEY]: accountJson }, run)).toThrow('could not run doppler');
  });

  it('an empty doppler secret is an error', () => {
    const { run } = runner({ status: 0, stdout: '\n', stderr: '' });
    expect(() => loadServiceAccount('doppler:p/c/S', {}, run)).toThrow('secret is empty');
  });

  it('a doppler value that is not a service account is an error', () => {
    const { run } = runner({ status: 0, stdout: '{"type":"user"}', stderr: '' });
    expect(() => loadServiceAccount('doppler:p/c/S', {}, run)).toThrow('not a service-account key');
  });
});

describe('loadServiceAccount: env', () => {
  it('with no source reads PLAY_SERVICE_ACCOUNT_JSON', () => {
    expect(loadServiceAccount(undefined, { [ENV_KEY]: accountJson }, neverRun)).toEqual(account);
  });

  it('with no source and no env var is an error naming the options', () => {
    expect(() => loadServiceAccount(undefined, {}, neverRun)).toThrow(/no key: pass --key/);
  });

  it('env:<VAR> reads that variable', () => {
    expect(loadServiceAccount('env:MY_KEY', { MY_KEY: accountJson }, neverRun)).toEqual(account);
  });

  it('env:<VAR> unset is an error and does not fall back to PLAY_SERVICE_ACCOUNT_JSON', () => {
    expect(() => loadServiceAccount('env:MY_KEY', { [ENV_KEY]: accountJson }, neverRun)).toThrow(
      'env var MY_KEY is empty or unset',
    );
  });

  it('invalid JSON is an error', () => {
    expect(() => loadServiceAccount('env:K', { K: '{oops' }, neverRun)).toThrow('env K: value is not valid JSON');
  });
});

describe('parseKeySource', () => {
  it.each(['doppler:a/b', 'doppler:a//c', 'env:1BAD', 'vault:x', 'PLAY_KEY'])('rejects %j', (source) => {
    expect(() => parseKeySource(source)).toThrow(/key source/);
  });
});
