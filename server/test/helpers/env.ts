import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { TEST_DATABASE } from '../../src/db/setup-roles';

/** Same local-only values as infra/.env.example, used when infra/.env doesn't set them. */
const LOCAL_DEFAULTS = {
  OTA_PG_PORT: '5432',
  OTA_MAIL_SMTP_PORT: '1025',
  OTA_MAIL_UI_PORT: '8025',
  OTA_OWNER_PASSWORD: 'ota_owner_local',
  OTA_APP_PASSWORD: 'ota_app_local',
  // compose SeaweedFS (infra/s3-config.json's local-only identity).
  S3_ENDPOINT: 'http://127.0.0.1:8333',
  S3_BUCKET: 'ota-artifacts',
  S3_ACCESS_KEY_ID: 'otaadmin',
  S3_SECRET_ACCESS_KEY: 'otaadmin123',
  // compose ClickHouse (infra/docker-compose.yml's local-only user).
  CLICKHOUSE_URL: 'http://127.0.0.1:8123',
  CLICKHOUSE_USER: 'ota',
  CLICKHOUSE_PASSWORD: 'ota',
  // Fallback 32-byte hex key for when infra/.env has none yet.
  OTA_SECRET_KEY: '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f',
};

function infraEnv(): Record<string, string | undefined> {
  const file = join(__dirname, '..', '..', '..', 'infra', '.env');
  return existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
}

/**
 * Environment for tests: local defaults, overridden by infra/.env, overridden by the process
 * environment. DATABASE_URL (ota_app) and DATABASE_OWNER_URL (ota_owner) point at the test database
 * (`ota_server_test`) in compose Postgres, built the way scripts/setup-env.sh builds the URLs of the
 * dev database (`ota_server`). They always win over infra/.env, so tests never touch dev data.
 * SMTP_URL defaults to compose Mailpit on 127.0.0.1 (see helpers/mailpit.ts for its API).
 */
export function testEnv(): NodeJS.ProcessEnv {
  const merged: Record<string, string | undefined> = { ...LOCAL_DEFAULTS };
  for (const source of [infraEnv(), process.env]) {
    for (const [key, value] of Object.entries(source)) {
      if (value) merged[key] = value;
    }
  }
  const port = merged.OTA_PG_PORT;
  const url = (user: string, password: string | undefined) =>
    `postgres://${user}:${encodeURIComponent(password ?? '')}@localhost:${port}/${TEST_DATABASE}`;
  return {
    ...merged,
    NODE_ENV: 'test',
    // Mailpit from infra/docker-compose.yml, on the port infra/.env gives it. An IPv4 address,
    // not localhost: compose publishes Mailpit on 127.0.0.1 only, and nodemailer resolves
    // localhost itself and caches the answer for 5 minutes, so one lookup giving only ::1 made
    // every later send in the file fail (the flaky invitations.test.ts, final review finding 3).
    SMTP_URL: merged.SMTP_URL ?? `smtp://127.0.0.1:${merged.OTA_MAIL_SMTP_PORT}`,
    DATABASE_URL: url('ota_app', merged.OTA_APP_PASSWORD),
    DATABASE_OWNER_URL: url('ota_owner', merged.OTA_OWNER_PASSWORD),
    // Events go to their own test database, never the dev one.
    CLICKHOUSE_DATABASE: 'ota_test',
    // Off by default, so most tests don't make a key-safe key per app; keySafeEnv() turns it on.
    OTA_KEY_SAFE_TOKEN: '',
  };
}

/** The compose OpenBao in dev mode (infra/.env.example's local-only root token). */
export function keySafeEnv(): NodeJS.ProcessEnv {
  const env = infraEnv();
  return {
    OTA_KEY_SAFE_URL: env.OTA_KEY_SAFE_URL || 'http://127.0.0.1:8200',
    OTA_KEY_SAFE_TOKEN: env.OTA_KEY_SAFE_TOKEN || 'ota-dev-root-token',
  };
}
