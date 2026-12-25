import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { assertAppRoleIsSafe, ConfigError } from '../src/config';
import {
  composeSuperuserUrl,
  SERVER_DATABASE,
  setupRoles,
  TEST_DATABASE,
} from '../src/db/setup-roles';
import { testEnv } from './helpers/env';

const env = testEnv();
/** The compose superuser on the maintenance database `ota` (what db:setup connects to). */
const superuserUrl = composeSuperuserUrl(env);
/** The compose superuser on the test database (throwaway roles and tables live there). */
const testDbSuperuserUrl = composeSuperuserUrl(env, TEST_DATABASE);
const passwords = { ownerPassword: env.OTA_OWNER_PASSWORD!, appPassword: env.OTA_APP_PASSWORD! };

/** Throwaway roles for the unsafe cases; dropped before and after the suite. */
const BYPASS_ROLE = 'ota_test_bypassrls';
const TABLE_OWNER_ROLE = 'ota_test_table_owner';
const OWNER_MEMBER_ROLE = 'ota_test_owner_member';
const TEST_ROLE_PASSWORD = 'ota_test_local';

async function withClient<T>(url: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

function roleUrl(role: string): string {
  return `postgres://${role}:${TEST_ROLE_PASSWORD}@localhost:${env.OTA_PG_PORT}/${TEST_DATABASE}`;
}

async function dropTestRoles(): Promise<void> {
  await withClient(testDbSuperuserUrl, async (c) => {
    for (const role of [BYPASS_ROLE, TABLE_OWNER_ROLE, OWNER_MEMBER_ROLE]) {
      const { rowCount } = await c.query('select 1 from pg_roles where rolname = $1', [role]);
      if (rowCount) {
        await c.query(`drop owned by ${role}`);
        await c.query(`drop role ${role}`);
      }
    }
  });
}

beforeAll(async () => {
  await setupRoles(superuserUrl, passwords); // what `pnpm --filter @ota/server db:setup` runs
  await dropTestRoles();
});

afterAll(dropTestRoles);

describe('db:setup', () => {
  test('is idempotent', async () => {
    await expect(setupRoles(superuserUrl, passwords)).resolves.toBeUndefined();
  });

  test('connecting as ota_app works', async () => {
    const user = await withClient(env.DATABASE_URL!, async (c) => {
      const { rows } = await c.query<{ current_user: string }>('select current_user');
      return rows[0]!.current_user;
    });
    expect(user).toBe('ota_app');
  });

  test('the server uses its own database, ota_server, and tests use ota_server_test; ota_owner owns both', async () => {
    expect(SERVER_DATABASE).toBe('ota_server');
    expect(TEST_DATABASE).toBe('ota_server_test');
    const owners = await withClient(superuserUrl, async (c) => {
      const { rows } = await c.query<{ db: string; owner: string }>(
        `select datname as db, pg_get_userbyid(datdba) as owner from pg_database
          where datname in ('ota_server', 'ota_server_test') order by datname`,
      );
      return rows;
    });
    expect(owners).toEqual([
      { db: 'ota_server', owner: 'ota_owner' },
      { db: 'ota_server_test', owner: 'ota_owner' },
    ]);
    // testEnv() points both roles at the test database, so resetDb() never wipes `pnpm dev` data.
    for (const url of [env.DATABASE_URL!, env.DATABASE_OWNER_URL!]) {
      const db = await withClient(url, async (c) => {
        const { rows } = await c.query<{ db: string }>('select current_database() as db');
        return rows[0]!.db;
      });
      expect(db).toBe('ota_server_test');
    }
  });

  test.each([SERVER_DATABASE, TEST_DATABASE])(
    '%s gets the same grants: CONNECT for both roles, CREATE on schema public for ota_owner only',
    async (database) => {
      const row = await withClient(composeSuperuserUrl(env, database), async (c) => {
        const { rows } = await c.query(
          `select has_database_privilege('ota_app', current_database(), 'CONNECT') as app_connect,
                  has_database_privilege('ota_app', current_database(), 'CREATE') as app_create_db,
                  has_schema_privilege('ota_app', 'public', 'USAGE') as app_usage,
                  has_schema_privilege('ota_app', 'public', 'CREATE') as app_create,
                  has_database_privilege('ota_owner', current_database(), 'CONNECT') as owner_connect,
                  has_schema_privilege('ota_owner', 'public', 'CREATE') as owner_create`,
        );
        return rows[0];
      });
      expect(row).toEqual({
        app_connect: true,
        app_create_db: false,
        app_usage: true,
        app_create: false,
        owner_connect: true,
        owner_create: true,
      });
    },
  );

  test('the test database’s apps table is the server’s (owned by ota_owner, with org_id), not POC 4’s', async () => {
    // The POC database `ota` has its own `apps`; a separate database means no clash.
    const row = await withClient(env.DATABASE_OWNER_URL!, async (c) => {
      const { rows } = await c.query<{ owner: string; has_org_id: boolean }>(
        `select tableowner as owner,
                exists (select 1 from information_schema.columns
                         where table_schema = 'public' and table_name = 'apps'
                           and column_name = 'org_id') as has_org_id
           from pg_tables where schemaname = 'public' and tablename = 'apps'`,
      );
      return rows[0];
    });
    expect(row).toEqual({ owner: 'ota_owner', has_org_id: true });
  });

  test('ota_owner can create a schema, as the drizzle migrator does for its journal', async () => {
    await withClient(env.DATABASE_OWNER_URL!, async (c) => {
      await c.query('begin');
      try {
        await c.query('create schema if not exists drizzle');
        await c.query('create schema if not exists public');
        const { rows } = await c.query<{ owner: string }>(
          "select pg_get_userbyid(nspowner) as owner from pg_namespace where nspname = 'drizzle'",
        );
        expect(rows[0]?.owner).toBe('ota_owner');
      } finally {
        await c.query('rollback');
      }
    });
  });

  test('ota_owner can create objects in schema public', async () => {
    await withClient(env.DATABASE_OWNER_URL!, async (c) => {
      await c.query('begin');
      try {
        await c.query('create table public.ota_setup_probe (id int)');
        const { rows } = await c.query<{ owner: string }>(
          "select tableowner as owner from pg_tables where schemaname = 'public' and tablename = 'ota_setup_probe'",
        );
        expect(rows[0]?.owner).toBe('ota_owner');
      } finally {
        await c.query('rollback');
      }
    });
  });

  test('neither role is a superuser, bypasses RLS, or can create roles or databases; ota_app cannot create in public or in the database', async () => {
    const rows = await withClient(testDbSuperuserUrl, async (c) => {
      const res = await c.query<{
        rolname: string;
        rolsuper: boolean;
        rolbypassrls: boolean;
        rolcreaterole: boolean;
        rolcreatedb: boolean;
        can_create: boolean;
        can_create_schema: boolean;
      }>(
        `select rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb,
                has_schema_privilege(rolname, 'public', 'CREATE') as can_create,
                has_database_privilege(rolname, current_database(), 'CREATE') as can_create_schema
           from pg_roles where rolname in ('ota_owner', 'ota_app') order by rolname`,
      );
      return res.rows;
    });
    expect(rows).toEqual([
      {
        rolname: 'ota_app',
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false,
        can_create: false,
        can_create_schema: false,
      },
      {
        rolname: 'ota_owner',
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false,
        can_create: true,
        can_create_schema: true,
      },
    ]);
  });

  test('ota_owner may pin ota.org_id in a function definition (SET ON PARAMETER); ota_app has no such grant', async () => {
    // Postgres checks this privilege when a non-superuser creates a function with
    // `SET ota.org_id = ''` (the SECURITY DEFINER functions in drizzle/*_definer_functions.sql).
    const rows = await withClient(testDbSuperuserUrl, async (c) => {
      const res = await c.query<{ rolname: string; can_set: boolean }>(
        `select rolname, has_parameter_privilege(rolname, 'ota.org_id', 'SET') as can_set
           from pg_roles where rolname in ('ota_owner', 'ota_app') order by rolname`,
      );
      return res.rows;
    });
    expect(rows).toEqual([
      { rolname: 'ota_app', can_set: false },
      { rolname: 'ota_owner', can_set: true },
    ]);
  });
});

describe('assertAppRoleIsSafe', () => {
  test('resolves for ota_app', async () => {
    await expect(assertAppRoleIsSafe(env.DATABASE_URL!)).resolves.toBeUndefined();
  });

  test('rejects a superuser', async () => {
    const err = await assertAppRoleIsSafe(superuserUrl).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as Error).message).toMatch(/superuser/);
  });

  test('rejects a role with BYPASSRLS', async () => {
    await withClient(testDbSuperuserUrl, (c) =>
      c.query(`create role ${BYPASS_ROLE} login bypassrls password '${TEST_ROLE_PASSWORD}'`),
    );
    const err = await assertAppRoleIsSafe(roleUrl(BYPASS_ROLE)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as Error).message).toMatch(/BYPASSRLS/);
  });

  test('rejects a role that owns a table in schema public', async () => {
    await withClient(testDbSuperuserUrl, async (c) => {
      await c.query(`create role ${TABLE_OWNER_ROLE} login password '${TEST_ROLE_PASSWORD}'`);
      await c.query(`create table public.ota_test_owned (id int)`);
      await c.query(`alter table public.ota_test_owned owner to ${TABLE_OWNER_ROLE}`);
    });
    const err = await assertAppRoleIsSafe(roleUrl(TABLE_OWNER_ROLE)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as Error).message).toMatch(/owns/);
  });

  test('rejects a role that is a member of the role owning the tables (ota_owner)', async () => {
    // A member of ota_owner inherits the owner's privileges and every policy written for ota_owner
    // (those the SECURITY DEFINER functions rely on), so it is as unsafe as the owner itself.
    await withClient(testDbSuperuserUrl, async (c) => {
      await c.query(`create role ${OWNER_MEMBER_ROLE} login password '${TEST_ROLE_PASSWORD}'`);
      await c.query(`grant ota_owner to ${OWNER_MEMBER_ROLE}`);
    });
    const err = await assertAppRoleIsSafe(roleUrl(OWNER_MEMBER_ROLE)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as Error).message).toMatch(/is a member of ota_owner/);
  });

  test('never echoes the password from the URL', async () => {
    const err = await assertAppRoleIsSafe(superuserUrl).catch((e: unknown) => e);
    expect((err as Error).message).not.toContain('ota:ota@');
  });
});
