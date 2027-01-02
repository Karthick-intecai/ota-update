import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { deviceResolveIngestKey } from '../src/db/definer';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, ownerDb, resetDb } from './helpers/db';
import { releaseFlow, type ReleaseOrg } from './helpers/release-flow';
import { request } from './helpers/users';

let t: TestApp;
let A: ReleaseOrg;

beforeAll(async () => {
  t = await startTestApp();
});

afterAll(async () => {
  await t?.close();
  await closeDbs();
});

beforeEach(async () => {
  await resetDb();
  A = await releaseFlow(t).makeReleaseOrg('acme');
});

const KEY = /^oik_[0-9A-Za-z]{32}$/;

async function view(url: string, cookie: string) {
  const res = await request(t, url, { cookie });
  expect(res.status).toBe(200);
  return (await res.json()) as { id: string; ingestKey: string };
}

describe('ingest key', () => {
  test("a created app's view has an ingest key", async () => {
    expect((await view(A.appUrl, A.members.viewer.cookie)).ingestKey).toMatch(KEY);
  });

  test('two apps get different keys', async () => {
    const res = await request(t, '/v1/orgs/acme/projects/shop/apps', {
      method: 'POST',
      cookie: A.members.owner.cookie,
      body: { name: 'Second', slug: 'second', framework: 'expo', platforms: ['ios'] },
    });
    expect(res.status).toBe(201);
    const second = (await res.json()) as { ingestKey: string };
    expect(second.ingestKey).toMatch(KEY);
    expect(second.ingestKey).not.toBe((await view(A.appUrl, A.members.viewer.cookie)).ingestKey);
  });

  test('deviceResolveIngestKey resolves its app and nothing else', async () => {
    const app = await view(A.appUrl, A.members.viewer.cookie);
    const found = await deviceResolveIngestKey(appDb(), app.ingestKey);
    expect(found).toMatchObject({ orgId: A.id, publicId: app.id, platforms: ['android', 'ios'] });
    expect(found!.appId).toMatch(/^[0-9a-f-]{36}$/);
    expect(found!.projectId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await deviceResolveIngestKey(appDb(), `oik_${'0'.repeat(32)}`)).toBeNull();
    expect(await deviceResolveIngestKey(appDb(), "'; drop table apps; --")).toBeNull();
  });

  test('regenerate replaces the key; the old one stops resolving', async () => {
    const old = (await view(A.appUrl, A.members.viewer.cookie)).ingestKey;
    const res = await request(t, `${A.appUrl}/ingest-key/regenerate`, {
      method: 'POST',
      cookie: A.members.admin.cookie,
    });
    expect(res.status).toBe(201);
    const { ingestKey } = (await res.json()) as { ingestKey: string };
    expect(ingestKey).toMatch(KEY);
    expect(ingestKey).not.toBe(old);
    expect(await deviceResolveIngestKey(appDb(), old)).toBeNull();
    expect(await deviceResolveIngestKey(appDb(), ingestKey)).not.toBeNull();
    expect((await view(A.appUrl, A.members.viewer.cookie)).ingestKey).toBe(ingestKey);
  });

  test('a viewer cannot regenerate', async () => {
    const res = await request(t, `${A.appUrl}/ingest-key/regenerate`, {
      method: 'POST',
      cookie: A.members.viewer.cookie,
    });
    expect(res.status).toBe(403);
  });

  test('every app has a non-null, unique key after migration', async () => {
    const rows = await ownerDb().execute(
      sql`select count(*)::int as n, count(distinct ingest_key)::int as d,
                 count(*) filter (where ingest_key is null)::int as missing from apps`,
    );
    const r = (rows as unknown as { rows: { n: number; d: number; missing: number }[] }).rows[0]!;
    expect(r.missing).toBe(0);
    expect(r.d).toBe(r.n);
  });
});
