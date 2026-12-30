import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { withTenant, withTx, type Db } from '../src/db/client';
import * as schema from '../src/db/schema';
import { apps, auditEvents, organizations, projects, rateLimitHits } from '../src/db/schema';
import { newIngestKey, newPublicId } from '../src/ids';
import { appDb, closeDbs, ownerDb, resetDb } from './helpers/db';
import { testEnv } from './helpers/env';

const orgA = randomUUID();
const orgB = randomUUID();

/** Seeds an organization with one project, as ota_owner (RLS is forced, so inside its tenant). */
async function seedOrg(orgId: string, slug: string): Promise<void> {
  await withTenant(ownerDb(), orgId, async (tx) => {
    await tx
      .insert(organizations)
      .values({ id: orgId, publicId: newPublicId('org'), slug, name: slug });
    await tx.insert(projects).values({
      publicId: newPublicId('prj'),
      orgId,
      slug: `${slug}-shop`,
      name: `${slug} shop`,
    });
  });
}

/** The Postgres error a promise rejects with, as `code: message` (drizzle wraps it as `cause`). */
async function pgError(p: Promise<unknown>): Promise<string | undefined> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!err) return undefined;
  const e = err as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const pg = e.code ? e : (e.cause ?? e);
  return `${pg.code}: ${pg.message}`;
}

const RLS_VIOLATION = /^42501: new row violates row-level security policy for table/;
const PERMISSION_DENIED = /^42501: permission denied for table/;

beforeAll(async () => {
  await resetDb();
  await seedOrg(orgA, 'org-a');
  await seedOrg(orgB, 'org-b');
});

afterAll(async () => {
  await resetDb();
  await closeDbs();
});

describe('row-level security as ota_app', () => {
  test('withTenant(A) sees A’s project and not B’s', async () => {
    const seen = await withTenant(appDb(), orgA, (tx) =>
      tx.select({ orgId: projects.orgId, slug: projects.slug }).from(projects),
    );
    expect(seen).toEqual([{ orgId: orgA, slug: 'org-a-shop' }]);
  });

  test('withTenant(A) sees only organization A', async () => {
    const seen = await withTenant(appDb(), orgA, (tx) =>
      tx.select({ slug: organizations.slug }).from(organizations),
    );
    expect(seen).toEqual([{ slug: 'org-a' }]);
  });

  test('inserting a project with org_id = B inside withTenant(A) fails the WITH CHECK', async () => {
    const insert = withTenant(appDb(), orgA, (tx) =>
      tx
        .insert(projects)
        .values({ publicId: newPublicId('prj'), orgId: orgB, slug: 'sneaky', name: 'x' }),
    );
    expect(await pgError(insert)).toMatch(RLS_VIOLATION);
    const bProjects = await withTenant(appDb(), orgB, (tx) =>
      tx.select({ slug: projects.slug }).from(projects),
    );
    expect(bProjects).toEqual([{ slug: 'org-b-shop' }]);
  });

  test('updating or deleting B’s rows inside withTenant(A) changes nothing', async () => {
    await withTenant(appDb(), orgA, async (tx) => {
      await tx.update(projects).set({ name: 'hijacked' }).where(eq(projects.orgId, orgB));
      await tx.delete(projects).where(eq(projects.orgId, orgB));
    });
    const bProjects = await withTenant(appDb(), orgB, (tx) =>
      tx.select({ name: projects.name }).from(projects),
    );
    expect(bProjects).toEqual([{ name: 'org-b shop' }]);
  });

  test('moving A’s project to org B inside withTenant(A) fails the WITH CHECK', async () => {
    const move = withTenant(appDb(), orgA, (tx) =>
      tx.update(projects).set({ orgId: orgB }).where(eq(projects.orgId, orgA)),
    );
    expect(await pgError(move)).toMatch(RLS_VIOLATION);
  });

  test('a child row can’t point at another organization’s parent (composite foreign key)', async () => {
    const [bProject] = await withTenant(ownerDb(), orgB, (tx) =>
      tx.select({ id: projects.id }).from(projects),
    );
    // org_id = A passes RLS inside withTenant(A); the parent belongs to B, so the FK rejects it.
    const link = withTenant(appDb(), orgA, (tx) =>
      tx.insert(apps).values({
        publicId: newPublicId('app'),
        ingestKey: newIngestKey(),
        orgId: orgA,
        projectId: bProject!.id,
        slug: 'cross-org',
        name: 'x',
        framework: 'expo',
        platforms: ['android'],
      }),
    );
    expect(await pgError(link)).toMatch(
      /^23503: .*violates foreign key constraint "apps_project_fk"/,
    );
  });

  test('with no ota.org_id setting, tenant tables look empty', async () => {
    const { rows } = await appDb().execute<{ projects: number; orgs: number }>(
      sql`select (select count(*)::int from projects) as projects,
                 (select count(*)::int from organizations) as orgs`,
    );
    expect(rows[0]).toEqual({ projects: 0, orgs: 0 });
    // The owner sees both, so the empty result above is RLS, not missing data.
    const [a, b] = await Promise.all(
      [orgA, orgB].map((id) =>
        withTenant(ownerDb(), id, (tx) => tx.select({ id: projects.id }).from(projects)),
      ),
    );
    expect([a!.length, b!.length]).toEqual([1, 1]);
  });

  test('the setting is local to the withTenant transaction and does not leak to the connection', async () => {
    // One connection, so the follow-up query surely runs where the transaction ran.
    const client = new Client({ connectionString: testEnv().DATABASE_URL });
    await client.connect();
    try {
      const db: Db = drizzle(client, { schema });
      const inside = await withTenant(db, orgA, (tx) => tx.select().from(projects));
      expect(inside).toHaveLength(1);
      const { rows } = await client.query<{ setting: string | null; n: number }>(
        `select current_setting('ota.org_id', true) as setting, (select count(*)::int from projects) as n`,
      );
      expect(rows[0]!.n).toBe(0);
      expect(rows[0]!.setting ?? '').toBe('');
    } finally {
      await client.end();
    }
  });

  test('withTenant rolls back everything when the callback throws', async () => {
    const boom = withTenant(appDb(), orgA, async (tx) => {
      await tx
        .insert(projects)
        .values({ publicId: newPublicId('prj'), orgId: orgA, slug: 'rolled-back', name: 'x' });
      throw new Error('boom');
    });
    await expect(boom).rejects.toThrow('boom');
    const slugs = await withTenant(appDb(), orgA, (tx) =>
      tx.select({ slug: projects.slug }).from(projects),
    );
    expect(slugs).toEqual([{ slug: 'org-a-shop' }]);
  });
});

describe('withTx (global tables)', () => {
  test('commits on success and rolls back when the callback throws', async () => {
    const key = `test:${randomUUID()}`;
    await withTx(appDb(), (tx) => tx.insert(rateLimitHits).values({ key, failures: 1 }));
    const failing = withTx(appDb(), async (tx) => {
      await tx.update(rateLimitHits).set({ failures: 99 }).where(eq(rateLimitHits.key, key));
      throw new Error('boom');
    });
    await expect(failing).rejects.toThrow('boom');
    const rows = await appDb()
      .select({ failures: rateLimitHits.failures })
      .from(rateLimitHits)
      .where(eq(rateLimitHits.key, key));
    expect(rows).toEqual([{ failures: 1 }]);
  });
});

describe('audit_events is append-only for ota_app', () => {
  test('ota_app can insert and read audit rows in its tenant', async () => {
    const rows = await withTenant(appDb(), orgA, async (tx) => {
      await tx.insert(auditEvents).values({
        orgId: orgA,
        actor: { type: 'user', userId: 'u1' },
        action: 'project.created',
        targetType: 'project',
        targetId: 'prj_x',
      });
      return tx.select({ action: auditEvents.action }).from(auditEvents);
    });
    expect(rows).toEqual([{ action: 'project.created' }]);
  });

  test('update on audit_events as ota_app is a permission error', async () => {
    const update = withTenant(appDb(), orgA, (tx) =>
      tx.update(auditEvents).set({ action: 'tampered' }),
    );
    expect(await pgError(update)).toMatch(PERMISSION_DENIED);
  });

  test('delete on audit_events as ota_app is a permission error', async () => {
    const del = withTenant(appDb(), orgA, (tx) => tx.delete(auditEvents));
    expect(await pgError(del)).toMatch(PERMISSION_DENIED);
    const rows = await withTenant(appDb(), orgA, (tx) => tx.select().from(auditEvents));
    expect(rows).toHaveLength(1);
  });

  test('update and delete on security_events as ota_app are permission errors', async () => {
    expect(await pgError(appDb().execute(sql`update security_events set action = 'x'`))).toMatch(
      PERMISSION_DENIED,
    );
    expect(await pgError(appDb().execute(sql`delete from security_events`))).toMatch(
      PERMISSION_DENIED,
    );
  });
});
