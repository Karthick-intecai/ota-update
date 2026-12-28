/**
 * The production stack's one-shot `db-init` (`node dist/db/init.js`): creates or updates the
 * roles `ota_owner` / `ota_app` and the server's database, then applies migrations as `ota_owner`.
 * Idempotent: a re-run updates role passwords and applies only new migrations. No test database.
 *
 * Env: POSTGRES_SUPERUSER_URL (a maintenance database, e.g. `postgres`), OTA_OWNER_PASSWORD,
 * OTA_APP_PASSWORD, and OTA_DATABASE (default `ota_server`).
 */
import { runMigrations } from './migrate';
import { SERVER_DATABASE, setupRoles } from './setup-roles';

export interface InitOptions {
  superuserUrl: string;
  database: string;
  ownerPassword: string;
  appPassword: string;
}

/** ota_owner's URL on `database`, on the superuser URL's host and port. */
function ownerUrl(o: InitOptions): string {
  const u = new URL(o.superuserUrl);
  u.username = 'ota_owner';
  u.password = o.ownerPassword;
  u.pathname = `/${o.database}`;
  return u.toString();
}

export async function initDatabase(o: InitOptions): Promise<void> {
  await setupRoles(o.superuserUrl, { ownerPassword: o.ownerPassword, appPassword: o.appPassword }, [
    o.database,
  ]);
  await runMigrations(ownerUrl(o));
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

async function main(): Promise<void> {
  const database = process.env.OTA_DATABASE || SERVER_DATABASE;
  await initDatabase({
    superuserUrl: requiredEnv('POSTGRES_SUPERUSER_URL'),
    database,
    ownerPassword: requiredEnv('OTA_OWNER_PASSWORD'),
    appPassword: requiredEnv('OTA_APP_PASSWORD'),
  });
  console.log(`✓ database ${database}: roles ready, migrations applied`);
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
