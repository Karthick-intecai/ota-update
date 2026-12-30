import { loadConfig } from '../src/config';
import { runMigrations } from '../src/db/migrate';
import { runClickHouseMigrations } from '../src/events/migrate';
import { composeSuperuserUrl, setupRoles } from '../src/db/setup-roles';
import { testEnv } from './helpers/env';

/**
 * Runs once before the suite: makes sure the roles and the test database exist (what db:setup
 * does, so a fresh checkout needs no extra step), then applies the migrations to the test
 * database as ota_owner (what db:migrate does for the dev database).
 */
export default async function setup(): Promise<void> {
  const env = testEnv();
  await setupRoles(composeSuperuserUrl(env), {
    ownerPassword: env.OTA_OWNER_PASSWORD!,
    appPassword: env.OTA_APP_PASSWORD!,
  });
  await runMigrations(env.DATABASE_OWNER_URL!);
  await runClickHouseMigrations(loadConfig(env).clickhouse);
}
