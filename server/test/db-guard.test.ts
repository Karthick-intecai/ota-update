import { sql } from 'drizzle-orm';
import { afterAll, describe, expect, test } from 'vitest';
import { closeDbs, ownerDb } from './helpers/db';

afterAll(closeDbs);

/** The tenant tables the schema has today. New tables with org_id are checked automatically. */
const KNOWN_TENANT_TABLES = [
  'app_keys',
  'apps',
  'audit_events',
  'channels',
  'ci_tokens',
  'environments',
  'invitations',
  'memberships',
  'organizations',
  'projects',
];

const APPEND_ONLY = ['audit_events', 'security_events'];

/**
 * Tables in schema public with an org_id column, from pg_attribute rather than
 * information_schema.columns: information_schema hides tables the querying role has no privilege
 * on, so a table that slipped out of ota_owner's hands would also slip past the guard.
 */
const TENANT_TABLES = sql`
  select c.relname as table, c.relrowsecurity as enabled, c.relforcerowsecurity as forced
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid
   where n.nspname = 'public' and c.relkind in ('r', 'p')
     and a.attname = 'org_id' and a.attnum > 0 and not a.attisdropped
   order by c.relname`;

async function rows<T>(query: ReturnType<typeof sql>): Promise<T[]> {
  return (await ownerDb().execute(query)).rows as T[];
}

describe('schema guard', () => {
  test('every table with an org_id column has row-level security enabled and forced', async () => {
    const tables = await rows<{ table: string; enabled: boolean; forced: boolean }>(TENANT_TABLES);
    expect(tables.map((t) => t.table)).toEqual(expect.arrayContaining(KNOWN_TENANT_TABLES));
    const unprotected = tables.filter((t) => !t.enabled || !t.forced).map((t) => t.table);
    expect(unprotected).toEqual([]);
  });

  test('every table with an org_id column has the tenant_isolation policy for all commands, keyed on ota.org_id', async () => {
    const policies = await rows<{ table: string; cmd: string; qual: string; check: string }>(sql`
      select p.tablename as table, p.cmd, p.qual, p.with_check as check
        from pg_policies p
       where p.schemaname = 'public' and p.policyname = 'tenant_isolation'`);
    expect(policies.length).toBeGreaterThan(0);
    const tenantTables = await rows<{ table: string }>(TENANT_TABLES);
    for (const { table } of tenantTables) {
      const policy = policies.find((p) => p.table === table);
      expect(policy, `${table} has no tenant_isolation policy`).toBeDefined();
      expect(policy!.cmd).toBe('ALL');
      for (const expr of [policy!.qual, policy!.check]) {
        expect(expr).toContain('org_id');
        expect(expr).toContain("current_setting('ota.org_id'::text, true)");
      }
    }
  });

  test('organizations.org_id is generated from id, so the rule is the same on every tenant table', async () => {
    const [col] = await rows<{ is_generated: string; generation_expression: string }>(sql`
      select is_generated, generation_expression from information_schema.columns
       where table_schema = 'public' and table_name = 'organizations' and column_name = 'org_id'`);
    expect(col).toEqual({ is_generated: 'ALWAYS', generation_expression: 'id' });
  });

  test('ota_app is not the owner of any table, and ota_owner owns them all', async () => {
    const owners = await rows<{ owner: string }>(sql`
      select distinct pg_get_userbyid(c.relowner) as owner
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')`);
    expect(owners.map((o) => o.owner)).toEqual(['ota_owner']);
  });

  test('ota_app may read and write every table, but only insert and read the append-only logs', async () => {
    const grants = await rows<{
      table: string;
      select: boolean;
      insert: boolean;
      update: boolean;
      delete: boolean;
      truncate: boolean;
    }>(sql`
      select tablename as table,
             has_table_privilege('ota_app', format('public.%I', tablename), 'SELECT') as select,
             has_table_privilege('ota_app', format('public.%I', tablename), 'INSERT') as insert,
             has_table_privilege('ota_app', format('public.%I', tablename), 'UPDATE') as update,
             has_table_privilege('ota_app', format('public.%I', tablename), 'DELETE') as delete,
             has_table_privilege('ota_app', format('public.%I', tablename), 'TRUNCATE') as truncate
        from pg_tables where schemaname = 'public' order by tablename`);
    expect(grants.length).toBeGreaterThan(0);
    for (const g of grants) {
      const appendOnly = APPEND_ONLY.includes(g.table);
      expect(g, g.table).toEqual({
        table: g.table,
        select: true,
        insert: true,
        update: !appendOnly,
        delete: !appendOnly,
        truncate: false,
      });
    }
    expect(grants.map((g) => g.table)).toEqual(expect.arrayContaining(APPEND_ONLY));
  });
});
