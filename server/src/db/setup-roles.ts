/**
 * `pnpm --filter @ota/server db:setup`: creates the two login roles, the server's database and the
 * test database in the local compose Postgres, connecting as its superuser. Idempotent: re-running
 * resets role attributes, passwords, database ownership and grants.
 *  - `ota_owner` owns the databases `ota_server` and `ota_server_test` (so also their schema
 *    `public`) and runs migrations.
 *  - `ota_app` is what the server connects as: not a superuser, no BYPASSRLS, owns nothing.
 * The server gets its own database because the compose database `ota` holds the POC 4 tables
 * (`apps`, `releases`, ...), owned by the superuser, which would clash with the server schema.
 * Passwords come from OTA_OWNER_PASSWORD / OTA_APP_PASSWORD (infra/.env via scripts/setup-env.sh).
 */
import { Client } from 'pg';

/** The server's own database. scripts/setup-env.sh builds DATABASE_URL with the same name. */
export const SERVER_DATABASE = 'ota_server';

/** The tests' database (test/helpers/env.ts), so resetting it never wipes `pnpm dev` data. */
export const TEST_DATABASE = 'ota_server_test';

/**
 * The compose superuser (local-only credentials from infra/docker-compose.yml), on the
 * maintenance database `ota` by default.
 */
export function composeSuperuserUrl(
  env: NodeJS.ProcessEnv = process.env,
  database = 'ota',
): string {
  return `postgres://ota:ota@localhost:${env.OTA_PG_PORT || '5432'}/${database}`;
}

const ROLE_ATTRIBUTES = 'LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION';

async function withClient<T>(url: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function upsertRoles(
  client: Client,
  passwords: { ownerPassword: string; appPassword: string },
): Promise<void> {
  await client.query('begin');
  try {
    for (const [role, password] of [
      ['ota_owner', passwords.ownerPassword],
      ['ota_app', passwords.appPassword],
    ] as const) {
      const { rowCount } = await client.query('select 1 from pg_roles where rolname = $1', [role]);
      // Role names are constants; the password can't be a bind parameter in DDL, so escape it.
      const verb = rowCount ? 'ALTER' : 'CREATE';
      await client.query(
        `${verb} ROLE ${role} WITH ${ROLE_ATTRIBUTES} PASSWORD ${client.escapeLiteral(password)}`,
      );
    }
    await client.query('commit');
  } catch (err) {
    await client.query('rollback');
    throw err;
  }
}

/**
 * Connects to `superuserUrl` (a maintenance database such as `ota`), creates or updates the roles,
 * then creates each of `databases` if missing and grants the roles the same things in each.
 */
export async function setupRoles(
  superuserUrl: string,
  passwords: { ownerPassword: string; appPassword: string },
  databases: readonly string[] = [SERVER_DATABASE, TEST_DATABASE],
): Promise<void> {
  await withClient(superuserUrl, async (client) => {
    // Roles and databases are cluster-wide: serialize concurrent runs. A session lock, because
    // CREATE DATABASE can't run inside a transaction. Closing the connection releases it.
    await client.query("select pg_advisory_lock(hashtext('ota:setup-roles'))");
    await upsertRoles(client, passwords);
    // The SECURITY DEFINER functions that switch tenant declare `SET ota.org_id = ''`, so the
    // caller's value comes back when they return. ota.org_id is a custom setting (a placeholder to
    // Postgres), and a non-superuser may only pin a placeholder in a function definition with this
    // grant. Cluster-wide, like the roles. ota_app needs none: it sets it with set_config().
    await client.query('GRANT SET ON PARAMETER ota.org_id TO ota_owner');

    for (const database of databases) {
      const db = client.escapeIdentifier(database);
      const { rowCount } = await client.query('select 1 from pg_database where datname = $1', [
        database,
      ]);
      // ota_owner owns the database: the drizzle migrator first runs CREATE SCHEMA IF NOT EXISTS
      // for its journal, and Postgres checks the database CREATE privilege before it checks
      // whether the schema exists. Owning the database also makes it the owner of schema public
      // (pg_database_owner). ota_app gets CONNECT only: it must not create schemas.
      if (!rowCount) await client.query(`CREATE DATABASE ${db} OWNER ota_owner`);
      else await client.query(`ALTER DATABASE ${db} OWNER TO ota_owner`);
      await client.query(`GRANT CONNECT ON DATABASE ${db} TO ota_owner, ota_app`);
    }
  });

  for (const database of databases) {
    const url = new URL(superuserUrl);
    url.pathname = `/${database}`;
    await withClient(url.toString(), async (client) => {
      await client.query('GRANT USAGE, CREATE ON SCHEMA public TO ota_owner');
      await client.query('GRANT USAGE ON SCHEMA public TO ota_app');
    });
  }
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set: run scripts/setup-env.sh to create infra/.env`);
  }
  return value;
}

async function main(): Promise<void> {
  await setupRoles(composeSuperuserUrl(), {
    ownerPassword: requiredEnv('OTA_OWNER_PASSWORD'),
    appPassword: requiredEnv('OTA_APP_PASSWORD'),
  });
  console.log(
    `✓ roles ota_owner and ota_app and databases ${SERVER_DATABASE}, ${TEST_DATABASE} are ready`,
  );
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
