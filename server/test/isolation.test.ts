import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { withTenant } from '../src/db/client';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, ownerDb, resetDb } from './helpers/db';
import {
  buildWorld,
  CALLERS,
  callerIn,
  callerLabel,
  ROUTES,
  send,
  type World,
} from './helpers/world';

/**
 * The isolation suite, wall 1 seen from outside (spec 5.8): every org-scoped route, called on
 * organization A's URLs with each of organization B's credentials (every role's sessions and
 * personal token, both CI tokens), is 404 and changes no row of A.
 */

let t: TestApp;
let w: World;
let tenantTables: string[];

beforeAll(async () => {
  t = await startTestApp();
  await resetDb();
  w = await buildWorld(t);
  // Every table with an org_id column, as the guard test finds them.
  const { rows } = await ownerDb().execute<{ table: string }>(sql`
    select c.relname as table from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid
     where n.nspname = 'public' and c.relkind = 'r'
       and a.attname = 'org_id' and a.attnum > 0 and not a.attisdropped
     order by 1`);
  tenantTables = rows.map((r) => r.table);
}, 120_000);

afterAll(async () => {
  await t?.close();
  await closeDbs();
});

/** Per tenant table, A's row count and a digest of A's rows (read under A's ota.org_id). */
async function snapshotOfA(): Promise<Record<string, string>> {
  return withTenant(appDb(), w.A.id, async (tx) => {
    const out: Record<string, string> = {};
    for (const table of tenantTables) {
      const { rows } = await tx.execute<{ n: number; digest: string | null }>(sql`
        select count(*)::int as n, md5(string_agg(t::text, '|' order by t::text)) as digest
          from ${sql.identifier(table)} t`);
      out[table] = `${rows[0]!.n} ${rows[0]!.digest ?? ''}`;
    }
    return out;
  });
}

const orgRoutes = ROUTES.filter((r) => r.pattern.startsWith('/v1/orgs/:org'));

describe('organization B on organization A', () => {
  test('the world has rows of A in every tenant table, so an unchanged snapshot means something', async () => {
    const snapshot = await snapshotOfA();
    const empty = Object.entries(snapshot)
      .filter(([, value]) => value.startsWith('0 '))
      .map(([table]) => table);
    expect(empty).toEqual([]);
  });

  test.each(
    orgRoutes.flatMap((route) =>
      CALLERS.map(
        (spec) =>
          [
            `${route.method} ${route.pattern}${route.env ? ` (${route.env})` : ''}`,
            callerLabel(spec),
            route,
            spec,
          ] as const,
      ),
    ),
  )('%s with B’s %s: 404, and no row of A changes', async (_route, _caller, route, spec) => {
    const as = callerIn(w, 'B', spec);
    // What the request would act on exists in A, so 404 can only come from the wall.
    await route.prepare?.(w, 'A', as);
    const before = await snapshotOfA();
    const res = await send(w, route, 'A', as);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('not_found');
    expect(await snapshotOfA()).toEqual(before);
  });
});
