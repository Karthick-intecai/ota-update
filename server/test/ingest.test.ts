import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { DEFAULT_DEVICE_LIMITS } from '../src/delivery/rate-limit';
import { ClickHouseEventStore, type EventStore } from '../src/events/event-store';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs, resetDb } from './helpers/db';
import { releaseFlow, type ReleaseOrg } from './helpers/release-flow';
import { request } from './helpers/users';

const VECTORS = join(__dirname, '..', '..', 'sdk', 'test-vectors', 'observability');
type Ev = Record<string, unknown> & {
  eventId: string;
  identity: Record<string, unknown>;
  tags?: Record<string, string>;
  message?: string;
};
const vectorEvent = (name: string): Ev =>
  (JSON.parse(readFileSync(join(VECTORS, name), 'utf8')) as { events: Ev[] }).events[0]!;

let t: TestApp;
let store: ClickHouseEventStore;
let A: ReleaseOrg;
let app: { id: string; ingestKey: string; internalOrg: string };

beforeAll(async () => {
  t = await startTestApp({}, { deviceLimits: { ...DEFAULT_DEVICE_LIMITS, ingestPerInstall: 30 } });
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
  const res = await request(t, A.appUrl, { cookie: A.members.viewer.cookie });
  const v = (await res.json()) as { id: string; ingestKey: string };
  app = { ...v, internalOrg: A.id };
});

/** An event from the vectors, re-addressed to the test app with a fresh id and install. */
function ev(name = 'js-error.json', over: Partial<Ev> = {}, installId = 'install-1'): Ev {
  const e = vectorEvent(name);
  return {
    ...e,
    eventId: randomUUID(),
    identity: { ...e.identity, appId: app.id, platform: 'android', installId },
    ...over,
  };
}

const envelope = (events: Ev[]) => ({
  sdk: { name: 'ota-observability', version: '0.0.0' },
  sentAt: new Date().toISOString(),
  events,
});

function post(body: Buffer | string, headers: Record<string, string> = {}, key = app.ingestKey) {
  return fetch(`${t.url}/i/v1/envelope`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ota-ingest-key': key, ...headers },
    body: typeof body === 'string' ? body : new Uint8Array(body),
  });
}
const postJson = (events: Ev[], key?: string) =>
  post(gzipSync(JSON.stringify(envelope(events))), { 'content-encoding': 'gzip' }, key);

const listed = () => store.listAllForTests(app.internalOrg);

describe('POST /i/v1/envelope', () => {
  test("a gzip envelope is stored under the key's org and app", async () => {
    const res = await postJson([ev(), ev('anr-android.json'), ev('session.json')]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ accepted: 3, dropped: 0 });
    const rows = await listed();
    expect(rows.events).toHaveLength(2);
    expect(rows.sessions).toHaveLength(1);
    expect(rows.events.every((r) => r.orgId === A.id)).toBe(true);
  });

  test('plain JSON (no gzip) works too', async () => {
    const res = await post(JSON.stringify(envelope([ev()])));
    expect(res.status).toBe(200);
  });

  test('the same envelope sent twice is stored once', async () => {
    const events = [ev(), ev(), ev()];
    expect((await postJson(events)).status).toBe(200);
    expect((await postJson(events)).status).toBe(200);
    expect((await listed()).events).toHaveLength(3);
  });

  test('an unknown key is 401', async () => {
    expect((await postJson([ev()], `oik_${'0'.repeat(32)}`)).status).toBe(401);
    expect((await post(JSON.stringify(envelope([ev()])), {}, '')).status).toBe(401);
  });

  test('an event naming another app is 401', async () => {
    const e = ev();
    e.identity.appId = 'app_someoneelsesappxxxxxxxxx';
    expect((await postJson([e])).status).toBe(401);
  });

  test("a platform the app doesn't have is 401", async () => {
    const res = await request(t, '/v1/orgs/acme/projects/shop/apps', {
      method: 'POST',
      cookie: A.members.owner.cookie,
      body: { name: 'iOS only', slug: 'ios-only', framework: 'expo', platforms: ['ios'] },
    });
    const iosApp = (await res.json()) as { id: string; ingestKey: string };
    const e = ev();
    e.identity.appId = iosApp.id;
    e.identity.platform = 'android';
    expect((await postJson([e], iosApp.ingestKey)).status).toBe(401);
    e.identity.platform = 'ios';
    expect((await postJson([e], iosApp.ingestKey)).status).toBe(200);
  });

  test('a bad shape is 400', async () => {
    expect((await post(JSON.stringify({ hello: 'world' }))).status).toBe(400);
  });

  test('a 2 MB body is 413', async () => {
    const big = Buffer.alloc(2 * 1024 * 1024, 'a');
    expect((await post(big)).status).toBe(413);
  });

  test('a gzip bomb is 413 quickly', async () => {
    const bomb = gzipSync(Buffer.alloc(30 * 1024 * 1024, ' '));
    expect(bomb.length).toBeLessThan(1024 * 1024);
    const t0 = performance.now();
    const res = await post(bomb, { 'content-encoding': 'gzip' });
    expect(res.status).toBe(413);
    expect(performance.now() - t0).toBeLessThan(1000);
  });

  test('an event that breaks a limit is dropped, the rest stored', async () => {
    const res = await postJson([ev(), ev('js-error.json', { message: 'x'.repeat(10_001) }), ev()]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ accepted: 2, dropped: 1 });
  });

  test('an event over 256 KB is dropped, the rest stored', async () => {
    const res = await postJson([ev(), ev('js-error.json', { message: 'x'.repeat(9000) }), ev()]);
    expect((await res.json()) as object).toEqual({ accepted: 3, dropped: 0 });
    const huge = ev();
    huge.jsStack = 'y'.repeat(99_000);
    huge.contexts = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`c${i}`, { v: 'z'.repeat(5000) }]),
    );
    const res2 = await postJson([ev(), huge]);
    expect(res2.status).toBe(200);
    expect(await res2.json()).toEqual({ accepted: 1, dropped: 1 });
  });

  test('secret values are redacted and the sender IP is never stored', async () => {
    const e = ev('js-error.json', { tags: { session_id: 'abc', screen: 'Home' } });
    const res = await post(JSON.stringify(envelope([e])), { 'x-forwarded-for': '203.0.113.9' });
    expect(res.status).toBe(200);
    const [row] = (await listed()).events;
    expect(row!.payload).toContain('[redacted]');
    expect(row!.payload).not.toContain('abc');
    expect(row!.payload).not.toContain('203.0.113.9');
    expect(row!.payload).not.toContain('127.0.0.1');
  });

  test('storage down → 503 with Retry-After', async () => {
    const failing: EventStore = {
      insertEvents: () => Promise.reject(new Error('down')),
      insertSessions: () => Promise.reject(new Error('down')),
      listEvents: () => Promise.resolve([]),
      ping: () => Promise.reject(new Error('down')),
    };
    const t2 = await startTestApp({}, { events: failing });
    try {
      const res = await fetch(`${t2.url}/i/v1/envelope`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-ota-ingest-key': app.ingestKey },
        body: JSON.stringify(envelope([ev()])),
      });
      expect(res.status).toBe(503);
      expect(res.headers.get('retry-after')).toBe('60');
    } finally {
      await t2.close();
    }
  });

  test('the 31st request in a minute from one install is 429', async () => {
    const id = `install-${randomUUID()}`;
    for (let i = 0; i < 30; i++) {
      expect((await postJson([ev('js-error.json', {}, id)])).status).toBe(200);
    }
    const res = await postJson([ev('js-error.json', {}, id)]);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});

describe('ingest body guard', () => {
  test('a body that is not gzip but says so is 400', async () => {
    expect((await post('not gzip', { 'content-encoding': 'gzip' })).status).toBe(400);
  });
  test('an unknown content-encoding is 415', async () => {
    expect((await post('{}', { 'content-encoding': 'br' })).status).toBe(415);
  });
  test('other routes keep normal parsing', async () => {
    const res = await fetch(`${t.url}/health`);
    expect(res.status).toBe(200);
  });
});
