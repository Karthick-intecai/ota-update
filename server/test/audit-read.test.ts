import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { audit } from '../src/audit/audit';
import type { Principal } from '../src/authz/principal';
import { withTenant } from '../src/db/client';
import { auditEvents, ciTokens, personalTokens } from '../src/db/schema';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, resetDb } from './helpers/db';
import { addMember, bearer, makeCiToken, makeOrg, makePat, makeUser } from './helpers/fixtures';
import { request } from './helpers/users';

interface AuditEventItem {
  id: string;
  action: string;
  actor: { kind: string; userId?: string; sessionId?: string; tokenId?: string; prefix?: string };
  target: { type: string; id: string } | null;
  changes: unknown;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
  createdAt: string;
}

interface Page {
  items: AuditEventItem[];
  nextCursor: string | null;
}

let t: TestApp;

beforeAll(async () => {
  t = await startTestApp();
});

afterAll(async () => {
  await t?.close();
  await closeDbs();
});

beforeEach(async () => {
  await resetDb();
});

/**
 * Writes `count` audit rows straight to the database, two per second going back in time, so pairs
 * share a timestamp (the order must still be total). Row `i` has target ID `thing_<i>`.
 */
async function seed(
  orgId: string,
  count: number,
  row: (i: number) => Partial<typeof auditEvents.$inferInsert> = () => ({}),
): Promise<void> {
  await withTenant(appDb(), orgId, (tx) =>
    tx.insert(auditEvents).values(
      Array.from({ length: count }, (_, i) => ({
        orgId,
        actor: { type: 'user', userId: 'u1', sessionId: 's1' },
        action: 'test.event',
        targetType: 'thing',
        targetId: `thing_${i}`,
        createdAt: sql`now() - make_interval(secs => ${Math.floor(i / 2) + 1})`,
        ...row(i),
      })),
    ),
  );
}

async function list(path: string, init: { cookie?: string; headers?: Record<string, string> }) {
  const res = await request(t, path, init);
  return { status: res.status, body: (await res.json()) as Page };
}

describe('GET /v1/orgs/:org/audit-events', () => {
  test('120 events: pages of 50 by default, newest first, three pages cover all once', async () => {
    const { userId, cookie } = await makeUser(t, 'owner@example.com');
    const orgId = await makeOrg(userId, 'acme');
    await seed(orgId, 120);

    const pages: Page[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor ? `?cursor=${cursor}` : '';
      const { status, body } = await list(`/v1/orgs/acme/audit-events${query}`, { cookie });
      expect(status).toBe(200);
      pages.push(body);
      cursor = body.nextCursor;
    } while (cursor && pages.length < 5);

    expect(pages.map((p) => p.items.length)).toEqual([50, 50, 20]);
    expect(pages[0]!.nextCursor).toBe(pages[0]!.items[49]!.id);
    expect(pages[2]!.nextCursor).toBeNull();
    const items = pages.flatMap((p) => p.items);
    expect(new Set(items.map((e) => e.id)).size).toBe(120);
    // Newest first: row 0 is the newest, then each second back holds two rows.
    const times = items.map((e) => Date.parse(e.createdAt));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(new Set(items.slice(0, 2).map((e) => e.target!.id))).toEqual(
      new Set(['thing_0', 'thing_1']),
    );
  });

  test('limit is honoured up to 200; limit=500 is 422', async () => {
    const { userId, cookie } = await makeUser(t, 'owner@example.com');
    const orgId = await makeOrg(userId, 'acme');
    await seed(orgId, 5);

    const { body } = await list('/v1/orgs/acme/audit-events?limit=2', { cookie });
    expect(body.items).toHaveLength(2);
    expect(body.nextCursor).toBe(body.items[1]!.id);

    const res = await request(t, '/v1/orgs/acme/audit-events?limit=500', { cookie });
    expect(res.status).toBe(422);
    const error = ((await res.json()) as { error: { code: string; fields: { path: string }[] } })
      .error;
    expect(error.code).toBe('validation_failed');
    expect(error.fields.map((f) => f.path)).toEqual(['limit']);

    const unknown = await request(t, '/v1/orgs/acme/audit-events?colour=red', { cookie });
    expect(unknown.status).toBe(422);
  });

  test('filters by action, actor, target and time', async () => {
    const { userId, cookie } = await makeUser(t, 'owner@example.com');
    const orgId = await makeOrg(userId, 'acme');
    await seed(orgId, 10, (i) =>
      i % 3 === 0
        ? {
            action: 'member.role_changed',
            actor: { type: 'user', userId: 'alice', sessionId: 's1' },
            targetType: 'user',
          }
        : {},
    );

    const ids = async (query: string) => {
      const { status, body } = await list(`/v1/orgs/acme/audit-events?${query}`, { cookie });
      expect(status, query).toBe(200);
      return body.items.map((e) => e.target!.id);
    };
    const roleChanges = ['thing_0', 'thing_3', 'thing_6', 'thing_9'];
    expect(await ids('action=member.role_changed')).toEqual(roleChanges);
    expect(await ids('actorId=alice')).toEqual(roleChanges);
    expect(await ids('targetType=user')).toEqual(roleChanges);
    expect(await ids('targetId=thing_4')).toEqual(['thing_4']);
    expect(await ids('action=member.role_changed&targetId=thing_4')).toEqual([]);

    // Rows 4 and 5 are 3 s old, 6 and 7 are 4 s old: since is inclusive, until exclusive.
    const [row4] = await withTenant(appDb(), orgId, (tx) =>
      tx.select().from(auditEvents).where(eq(auditEvents.targetId, 'thing_4')),
    );
    const at = (offsetMs: number) =>
      encodeURIComponent(new Date(row4!.createdAt.getTime() + offsetMs).toISOString());
    expect((await ids(`until=${at(0)}`)).sort()).toEqual([
      'thing_6',
      'thing_7',
      'thing_8',
      'thing_9',
    ]);
    expect((await ids(`since=${at(0)}&until=${at(1)}`)).sort()).toEqual(['thing_4', 'thing_5']);

    const bad = await request(t, '/v1/orgs/acme/audit-events?since=yesterday', { cookie });
    expect(bad.status).toBe(422);
  });

  test('a viewer can read; another organization never sees these events', async () => {
    const owner = await makeUser(t, 'owner@example.com');
    const viewer = await makeUser(t, 'viewer@example.com');
    const outsider = await makeUser(t, 'outsider@example.com');
    const orgA = await makeOrg(owner.userId, 'org-a');
    const orgB = await makeOrg(outsider.userId, 'org-b');
    await addMember(orgA, viewer.userId, 'viewer');
    await seed(orgA, 3, () => ({ action: 'a.event' }));
    // B's rows are an hour newer than all of A's, so the cursor check below is meaningful.
    await seed(orgB, 4, () => ({ action: 'b.event', createdAt: new Date(Date.now() + 3_600_000) }));

    const a = await list('/v1/orgs/org-a/audit-events', { cookie: viewer.cookie });
    expect(a.status).toBe(200);
    expect(a.body.items.map((e) => e.action)).toEqual(['a.event', 'a.event', 'a.event']);

    const b = await list('/v1/orgs/org-b/audit-events', { cookie: outsider.cookie });
    expect(b.body.items.map((e) => e.action)).toEqual(['b.event', 'b.event', 'b.event', 'b.event']);

    // A foreign organization is 404.
    const foreign = await request(t, '/v1/orgs/org-b/audit-events', { cookie: viewer.cookie });
    expect(foreign.status).toBe(404);

    // A cursor from org B shows nothing. Every org A row is older than B's newest row, so a cursor
    // subquery that read B's row past RLS would return all three a.event rows.
    const bCursor = b.body.items[0]!.id;
    const bTime = new Date(b.body.items[0]!.createdAt).getTime();
    expect(a.body.items.every((e) => new Date(e.createdAt).getTime() < bTime)).toBe(true);
    const viaCursor = await list(`/v1/orgs/org-a/audit-events?cursor=${bCursor}`, {
      cookie: viewer.cookie,
    });
    expect(viaCursor.status).toBe(200);
    expect(viaCursor.body).toEqual({ items: [], nextCursor: null });

    // A well-formed cursor that names no event is an empty page, not 422.
    const unknown = await list(`/v1/orgs/org-a/audit-events?cursor=${randomUUID()}`, {
      cookie: viewer.cookie,
    });
    expect(unknown.status).toBe(200);
    expect(unknown.body).toEqual({ items: [], nextCursor: null });
  });

  test('a CI token is refused and sees no events, even with read scope (spec 5.5)', async () => {
    const { userId, cookie } = await makeUser(t, 'owner@example.com');
    const orgId = await makeOrg(userId, 'acme');
    await seed(orgId, 3, () => ({ action: 'member.role_changed' }));
    const ci = await makeCiToken(orgId, userId, [
      { env: 'development', actions: ['read', 'publish'] },
      { env: 'staging', actions: ['read'] },
      { env: 'production', actions: ['read'] },
    ]);

    const res = await request(t, '/v1/orgs/acme/audit-events', { headers: bearer(ci) });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string }; items?: unknown };
    expect(body.error.code).toBe('forbidden');
    expect(body.items).toBeUndefined();

    // The same events are there for a member.
    const member = await list('/v1/orgs/acme/audit-events', { cookie });
    expect(member.body.items).toHaveLength(3);
  });

  test('events carry actor.kind session, pat or ci, with public token IDs and prefixes', async () => {
    const { userId, cookie } = await makeUser(t, 'owner@example.com');
    const orgId = await makeOrg(userId, 'acme');
    const pat = await makePat(userId);
    const ci = await makeCiToken(orgId, userId, [{ env: 'staging', actions: ['read'] }]);
    const [patRow] = await appDb()
      .select()
      .from(personalTokens)
      .where(eq(personalTokens.userId, userId));
    const [ciRow] = await withTenant(appDb(), orgId, (tx) => tx.select().from(ciTokens));

    const principals: Principal[] = [
      { kind: 'session', userId, sessionId: 'sess_1', createdAt: new Date() },
      { kind: 'pat', userId, tokenId: patRow!.id, prefix: patRow!.tokenPrefix },
      {
        kind: 'ci',
        tokenId: ciRow!.id,
        prefix: ciRow!.tokenPrefix,
        orgId,
        projectId: ciRow!.projectId,
        scopes: [],
      },
    ];
    for (const principal of principals) {
      await withTenant(appDb(), orgId, (tx) =>
        audit(
          tx,
          {
            principal,
            org: { id: orgId, slug: 'acme' },
            requestId: `req-${principal.kind}`,
            ip: '203.0.113.9',
            userAgent: 'test-agent',
          },
          `test.by_${principal.kind}`,
          { type: 'thing', id: 'thing_1' },
          { name: { from: 'a', to: 'b' } },
        ),
      );
    }

    const { body } = await list('/v1/orgs/acme/audit-events', { cookie });
    const byAction = Object.fromEntries(body.items.map((e) => [e.action, e]));
    expect(byAction['test.by_session']!.actor).toEqual({
      kind: 'session',
      userId,
      sessionId: 'sess_1',
    });
    expect(byAction['test.by_pat']!.actor).toEqual({
      kind: 'pat',
      userId,
      tokenId: patRow!.publicId,
      prefix: pat.slice(0, 8),
    });
    expect(byAction['test.by_ci']!.actor).toEqual({
      kind: 'ci',
      tokenId: ciRow!.publicId,
      prefix: ci.slice(0, 8),
    });
    expect(byAction['test.by_ci']).toMatchObject({
      target: { type: 'thing', id: 'thing_1' },
      changes: { name: { from: 'a', to: 'b' } },
      ip: '203.0.113.9',
      userAgent: 'test-agent',
      requestId: 'req-ci',
    });

    // actorId matches a user ID or a token's public ID.
    const byCi = await list(`/v1/orgs/acme/audit-events?actorId=${ciRow!.publicId}`, { cookie });
    expect(byCi.body.items.map((e) => e.action)).toEqual(['test.by_ci']);
    // A personal token reads the log too.
    expect((await request(t, '/v1/orgs/acme/audit-events', { headers: bearer(pat) })).status).toBe(
      200,
    );
  });
});
