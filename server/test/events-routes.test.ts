import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { apps } from '../src/db/schema/tenancy';
import { ClickHouseEventStore, type EventRow } from '../src/events/event-store';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs, ownerDb, resetDb } from './helpers/db';
import { releaseFlow, type ReleaseOrg } from './helpers/release-flow';
import { request } from './helpers/users';

let t: TestApp;
let store: ClickHouseEventStore;
let A: ReleaseOrg;
let B: ReleaseOrg;
let appId: string;

beforeAll(async () => {
  t = await startTestApp();
  store = new ClickHouseEventStore(t.config.clickhouse);
});
afterAll(async () => {
  await store?.close();
  await t?.close();
  await closeDbs();
});
beforeEach(async () => {
  await resetDb();
  await store.truncateForTests();
  A = await releaseFlow(t).makeReleaseOrg('acme');
  B = await releaseFlow(t).makeReleaseOrg('beta');
  const [app] = await ownerDb()
    .select({ id: apps.id })
    .from(apps)
    .where(and(eq(apps.orgId, A.id), eq(apps.slug, 'rn-app')));
  appId = app!.id;
});

function row(hour: number, over: Partial<EventRow> = {}): EventRow {
  return {
    orgId: A.id,
    projectId: randomUUID(),
    appId,
    eventId: randomUUID(),
    type: 'crash',
    level: 'fatal',
    timestamp: `2026-12-30T${String(hour).padStart(2, '0')}:00:00.000Z`,
    receivedAt: '2026-12-30T23:00:00.000Z',
    platform: 'android',
    nativeVersion: '1.0.0',
    nativeBuild: '3',
    runtimeVersion: '1.0.0',
    updateId: 'embedded',
    channel: 'production',
    installId: 'i1',
    identitySource: 'native',
    exceptionType: 'TypeError',
    exceptionValue: 'boom',
    mechanism: 'js',
    handled: false,
    message: `h${hour}`,
    payload: '{"secret":"never listed"}',
    ...over,
  };
}

describe('GET …/apps/:app/events', () => {
  test('newest first, paged with nextBefore, without the payload', async () => {
    await store.insertEvents([1, 2, 3].map((h) => row(h)));
    const first = await request(t, `${A.appUrl}/events?limit=2`, {
      cookie: A.members.viewer.cookie,
    });
    expect(first.status).toBe(200);
    const page = (await first.json()) as { items: Record<string, unknown>[]; nextBefore: string };
    expect(page.items.map((e) => e.message)).toEqual(['h3', 'h2']);
    expect(page.items[0]).not.toHaveProperty('payload');
    expect(page.items[0]).toMatchObject({
      nativeVersion: '1.0.0',
      nativeBuild: '3',
      updateId: 'embedded',
      mechanism: 'js',
    });
    const next = await request(
      t,
      `${A.appUrl}/events?limit=2&before=${encodeURIComponent(page.nextBefore)}`,
      {
        cookie: A.members.viewer.cookie,
      },
    );
    const page2 = (await next.json()) as {
      items: { message: string }[];
      nextBefore: string | null;
    };
    expect(page2.items.map((e) => e.message)).toEqual(['h1']);
    expect(page2.nextBefore).toBeNull();
  });

  test('filters by type', async () => {
    await store.insertEvents([row(1), row(2, { type: 'anr' })]);
    const res = await request(t, `${A.appUrl}/events?type=anr`, {
      cookie: A.members.viewer.cookie,
    });
    expect(((await res.json()) as { items: unknown[] }).items).toHaveLength(1);
  });

  test("another org's member gets 404", async () => {
    const res = await request(t, `${A.appUrl}/events`, { cookie: B.members.owner.cookie });
    expect(res.status).toBe(404);
  });

  test('unknown app is 404', async () => {
    const res = await request(t, `/v1/orgs/acme/projects/shop/apps/nope/events`, {
      cookie: A.members.viewer.cookie,
    });
    expect(res.status).toBe(404);
  });

  test('limit over 200 is 422 (validation)', async () => {
    const res = await request(t, `${A.appUrl}/events?limit=201`, {
      cookie: A.members.viewer.cookie,
    });
    expect(res.status).toBe(422);
  });
});
