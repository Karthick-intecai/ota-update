import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { assertAppRoleIsSafe, ConfigError } from '../src/config';
import { composeSuperuserUrl, setupRoles } from '../src/db/setup-roles';
import { testEnv } from './helpers/env';

const env = testEnv();
const superuserUrl = composeSuperuserUrl(env);
const passwords = { ownerPassword: env.OTA_OWNER_PASSWORD!, appPassword: env.OTA_APP_PASSWORD! };

/** Throwaway roles for the unsafe cases; dropped before and after the suite. */
const BYPASS_ROLE = 'ota_test_bypassrls';
const TABLE_OWNER_ROLE = 'ota_test_table_owner';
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
  return `postgres://${role}:${TEST_ROLE_PASSWORD}@localhost:${env.OTA_PG_PORT}/ota`;
}

async function dropTestRoles(): Promise<void> {
  await withClient(superuserUrl, async (c) => {
    for (const role of [BYPASS_ROLE, TABLE_OWNER_ROLE]) {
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

  test('neither role is a superuser, bypasses RLS, or can create roles or databases; ota_app cannot create in public', async () => {
    const rows = await withClient(superuserUrl, async (c) => {
      const res = await c.query<{
        rolname: string;
        rolsuper: boolean;
        rolbypassrls: boolean;
        rolcreaterole: boolean;
        rolcreatedb: boolean;
        can_create: boolean;
      }>(
        `select rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb,
                has_schema_privilege(rolname, 'public', 'CREATE') as can_create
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
      },
      {
        rolname: 'ota_owner',
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false,
        can_create: true,
      },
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
    await withClient(superuserUrl, (c) =>
      c.query(`create role ${BYPASS_ROLE} login bypassrls password '${TEST_ROLE_PASSWORD}'`),
    );
    const err = await assertAppRoleIsSafe(roleUrl(BYPASS_ROLE)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as Error).message).toMatch(/BYPASSRLS/);
  });

  test('rejects a role that owns a table in schema public', async () => {
    await withClient(superuserUrl, async (c) => {
      await c.query(`create role ${TABLE_OWNER_ROLE} login password '${TEST_ROLE_PASSWORD}'`);
      await c.query(`create table public.ota_test_owned (id int)`);
      await c.query(`alter table public.ota_test_owned owner to ${TABLE_OWNER_ROLE}`);
    });
    const err = await assertAppRoleIsSafe(roleUrl(TABLE_OWNER_ROLE)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as Error).message).toMatch(/owns/);
  });

  test('never echoes the password from the URL', async () => {
    const err = await assertAppRoleIsSafe(superuserUrl).catch((e: unknown) => e);
    expect((err as Error).message).not.toContain('ota:ota@');
  });
});
