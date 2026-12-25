/**
 * `pnpm --filter @ota/server db:setup`: creates the two login roles in the local compose
 * Postgres, connecting as its superuser. Idempotent: re-running resets attributes and passwords.
 *  - `ota_owner` owns the schema objects and runs migrations (CREATE on schema public).
 *  - `ota_app` is what the server connects as: not a superuser, no BYPASSRLS, owns nothing.
 * Passwords come from OTA_OWNER_PASSWORD / OTA_APP_PASSWORD (infra/.env via scripts/setup-env.sh).
 */
import { Client } from 'pg';

/** The compose superuser (local-only credentials from infra/docker-compose.yml). */
export function composeSuperuserUrl(env: NodeJS.ProcessEnv = process.env): string {
  return `postgres://ota:ota@localhost:${env.OTA_PG_PORT || '5432'}/ota`;
}

const ROLE_ATTRIBUTES = 'LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION';

export async function setupRoles(
  superuserUrl: string,
  passwords: { ownerPassword: string; appPassword: string },
): Promise<void> {
  const client = new Client({ connectionString: superuserUrl });
  await client.connect();
  try {
    await client.query('begin');
    // Roles are cluster-wide: serialize concurrent runs so both don't try CREATE ROLE.
    await client.query("select pg_advisory_xact_lock(hashtext('ota:setup-roles'))");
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
    const { rows } = await client.query<{ db: string }>('select current_database() as db');
    const db = client.escapeIdentifier(rows[0]!.db);
    await client.query(`GRANT CONNECT ON DATABASE ${db} TO ota_owner, ota_app`);
    await client.query('GRANT USAGE, CREATE ON SCHEMA public TO ota_owner');
    await client.query('GRANT USAGE ON SCHEMA public TO ota_app');
    await client.query('commit');
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    await client.end();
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
  console.log('✓ roles ota_owner and ota_app are ready');
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
