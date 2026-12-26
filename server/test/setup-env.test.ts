import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { loadConfig } from '../src/config';
import { testEnv } from './helpers/env';

const repoRoot = join(__dirname, '..', '..');
let dir: string;

/** A scratch copy of the repository parts scripts/setup-env.sh touches. */
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ota-setup-env-'));
  mkdirSync(join(dir, 'scripts'));
  mkdirSync(join(dir, 'infra'));
  copyFileSync(join(repoRoot, 'scripts', 'setup-env.sh'), join(dir, 'scripts', 'setup-env.sh'));
  copyFileSync(join(repoRoot, 'infra', '.env.example'), join(dir, 'infra', '.env.example'));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const envFile = () => join(dir, 'infra', '.env');
const runSetupEnv = () =>
  execFileSync('bash', [join(dir, 'scripts', 'setup-env.sh')], { encoding: 'utf8' });
const readEnv = () => parseEnv(readFileSync(envFile(), 'utf8')) as NodeJS.ProcessEnv;

describe('scripts/setup-env.sh', () => {
  test('a fresh infra/.env gets both database URLs and a secret key that loadConfig accepts', () => {
    runSetupEnv();
    const env = readEnv();
    expect(env.DATABASE_URL).toBe('postgres://ota_app:ota_app_local@localhost:5432/ota_server');
    expect(env.DATABASE_OWNER_URL).toBe(
      'postgres://ota_owner:ota_owner_local@localhost:5432/ota_server',
    );
    const config = loadConfig(env);
    expect(config.databaseUrl).toBe(env.DATABASE_URL);
    expect(config.databaseOwnerUrl).toBe(env.DATABASE_OWNER_URL);
    expect(config.secretKey.length).toBe(32);
    expect(config.s3).toMatchObject({
      endpoint: 'http://127.0.0.1:8333',
      bucket: 'ota-artifacts',
      accessKeyId: 'otaadmin',
    });
  });

  test('builds the URLs from the port and passwords in infra/.env, percent-encoding the passwords', () => {
    writeFileSync(
      envFile(),
      'OTA_PG_PORT=15432\nOTA_OWNER_PASSWORD=own:ér/pw\nOTA_APP_PASSWORD=p@ss w%rd\n',
    );
    runSetupEnv();
    const env = readEnv();
    expect(env.DATABASE_URL).toBe('postgres://ota_app:p%40ss%20w%25rd@localhost:15432/ota_server');
    expect(env.DATABASE_OWNER_URL).toBe(
      'postgres://ota_owner:own%3A%C3%A9r%2Fpw@localhost:15432/ota_server',
    );
    expect(decodeURIComponent(new URL(env.DATABASE_URL!).password)).toBe('p@ss w%rd');
    expect(decodeURIComponent(new URL(env.DATABASE_OWNER_URL!).password)).toBe('own:ér/pw');
  });

  test('builds the URLs the tests use (testEnv), on the dev database instead of the test one', () => {
    const t = testEnv();
    writeFileSync(
      envFile(),
      `OTA_PG_PORT=${t.OTA_PG_PORT}\nOTA_OWNER_PASSWORD=${t.OTA_OWNER_PASSWORD}\nOTA_APP_PASSWORD=${t.OTA_APP_PASSWORD}\n`,
    );
    runSetupEnv();
    const env = readEnv();
    // testEnv() targets ota_server_test; infra/.env targets ota_server (`pnpm dev`, db:migrate).
    const onTestDb = (url: string | undefined) => url!.replace(/\/ota_server$/, '/ota_server_test');
    expect(env.DATABASE_URL).toMatch(/\/ota_server$/);
    expect(onTestDb(env.DATABASE_URL)).toBe(t.DATABASE_URL);
    expect(onTestDb(env.DATABASE_OWNER_URL)).toBe(t.DATABASE_OWNER_URL);
  });

  test('never overwrites existing values, and a re-run changes nothing', () => {
    writeFileSync(
      envFile(),
      'DATABASE_URL=postgres://custom_app@db/x\nDATABASE_OWNER_URL=postgres://custom_owner@db/x\nOTA_SECRET_KEY=keep-me\n',
    );
    runSetupEnv();
    const first = readFileSync(envFile(), 'utf8');
    const env = readEnv();
    expect(env.DATABASE_URL).toBe('postgres://custom_app@db/x');
    expect(env.DATABASE_OWNER_URL).toBe('postgres://custom_owner@db/x');
    expect(env.OTA_SECRET_KEY).toBe('keep-me');
    runSetupEnv();
    expect(readFileSync(envFile(), 'utf8')).toBe(first);
  });
});

describe('server/package.json scripts', () => {
  const scripts = (
    JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    }
  ).scripts;

  test.each(['dev', 'db:setup', 'db:migrate'])(
    '%s loads infra/.env (real env vars still win)',
    (name) => {
      expect(scripts[name]).toContain('--env-file-if-exists=../infra/.env');
    },
  );
});
