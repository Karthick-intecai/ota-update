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
  'deployment_requests',
  'environment_releasers',
  'environments',
  'invitations',
  'memberships',
  'organizations',
  'projects',
  'recovery_keys',
];

const APPEND_ONLY = ['audit_events', 'security_events'];

/** The allowlisted SECURITY DEFINER functions (spec 5.8): the only lookups that skip ota.org_id. */
const DEFINER_ALLOWLIST = [
  'audit_mirror_security_event',
  'auth_accept_invitation',
  'auth_create_org',
  'auth_env_release_rule',
  'auth_member_orgs',
  'auth_resolve_ci_token',
  'auth_resolve_membership',
  'device_resolve_app',
  'device_resolve_ingest_key',
  'funnel_cleanup_orgs',
  'patch_due_orgs',
];

/** SECURITY DEFINER functions in every schema but Postgres's own. */
const DEFINER_FUNCTIONS = sql`
  select p.proname as name, pg_get_userbyid(p.proowner) as owner,
         coalesce(p.proconfig, '{}') as config,
         has_function_privilege('ota_app', p.oid, 'EXECUTE') as app_execute,
         exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                  where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_execute
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where p.prosecdef and n.nspname not in ('pg_catalog', 'information_schema')
   order by p.proname`;

/** The tenant rule exactly as Postgres prints it back (pg_policies.qual and with_check). */
const TENANT_RULE =
  "(org_id = (NULLIF(current_setting('ota.org_id'::text, true), ''::text))::uuid)";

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

  test('every table with an org_id column has the tenant_isolation policy, for all commands and every role, exactly keyed on ota.org_id', async () => {
    const policies = await rows<{
      table: string;
      permissive: string;
      roles: string[];
      cmd: string;
      qual: string;
      check: string;
    }>(sql`
      select p.tablename as table, p.permissive, p.roles::text[] as roles, p.cmd,
             p.qual, p.with_check as check
        from pg_policies p
       where p.schemaname = 'public' and p.policyname = 'tenant_isolation'`);
    expect(policies.length).toBeGreaterThan(0);
    const tenantTables = await rows<{ table: string }>(TENANT_TABLES);
    for (const { table } of tenantTables) {
      const policy = policies.find((p) => p.table === table);
      expect(policy, `${table} has no tenant_isolation policy`).toBeDefined();
      // The exact expression, not "mentions org_id": an extra OR (say a bypass setting that
      // ota_app could set itself) would void the policy while still mentioning both names.
      expect(policy, table).toEqual({
        table,
        permissive: 'PERMISSIVE',
        roles: ['public'],
        cmd: 'ALL',
        qual: TENANT_RULE,
        check: TENANT_RULE,
      });
    }
  });

  test('any other policy on a tenant table only lets ota_owner select or insert', async () => {
    // Permissive policies OR together, so an extra policy for ota_app or PUBLIC (USING (true), say)
    // would void tenant_isolation. The SECURITY DEFINER functions (owned by ota_owner) may need
    // extra SELECT/INSERT policies for ota_owner; ota_app is not a member of ota_owner (next test),
    // so they never apply to the server's own queries.
    const tenantTables = (await rows<{ table: string }>(TENANT_TABLES)).map((t) => t.table);
    const others = await rows<{ table: string; policy: string; roles: string[]; cmd: string }>(sql`
      select p.tablename as table, p.policyname as policy, p.roles::text[] as roles, p.cmd
        from pg_policies p
       where p.schemaname = 'public' and p.policyname <> 'tenant_isolation'
       order by p.tablename, p.policyname`);
    const ownerOnly = (p: { roles: string[] }) =>
      p.roles.length === 1 && p.roles[0] === 'ota_owner';
    const unsafe = others
      .filter((p) => tenantTables.includes(p.table))
      .filter((p) => !ownerOnly(p) || !['SELECT', 'INSERT'].includes(p.cmd))
      .map((p) => `${p.table}.${p.policy} (${p.cmd} to ${p.roles.join(', ')})`);
    expect(unsafe).toEqual([]);
  });

  test('ota_app is not a member of ota_owner, so policies for ota_owner never reach it', async () => {
    const [membership] = await rows<{ member: boolean; usage: boolean; set: boolean }>(sql`
      select pg_has_role('ota_app', 'ota_owner', 'MEMBER') as member,
             pg_has_role('ota_app', 'ota_owner', 'USAGE') as usage,
             pg_has_role('ota_app', 'ota_owner', 'SET') as set`);
    expect(membership).toEqual({ member: false, usage: false, set: false });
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

  test('the only SECURITY DEFINER functions are the allowlisted ones', async () => {
    const functions = await rows<{ name: string }>(DEFINER_FUNCTIONS);
    expect(functions.map((f) => f.name)).toEqual(DEFINER_ALLOWLIST);
  });

  test('each SECURITY DEFINER function is owned by ota_owner, pins search_path, and is executable by ota_app but not PUBLIC', async () => {
    const functions = await rows<{
      name: string;
      owner: string;
      config: string[];
      app_execute: boolean;
      public_execute: boolean;
    }>(DEFINER_FUNCTIONS);
    expect(functions.length).toBeGreaterThan(0);
    for (const f of functions) {
      expect(f.owner, f.name).toBe('ota_owner');
      expect(f.config, f.name).toContain('search_path=public, pg_temp');
      expect({ app: f.app_execute, public: f.public_execute }, f.name).toEqual({
        app: true,
        public: false,
      });
    }
  });
});
