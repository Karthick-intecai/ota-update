import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createClient } from '@clickhouse/client';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { DEFAULT_DEVICE_LIMITS } from '../src/delivery/rate-limit';
import { ClickHouseEventStore } from '../src/events/event-store';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs, resetDb } from './helpers/db';
import { releaseFlow } from './helpers/release-flow';
import { request } from './helpers/users';

// Review finding 3 (a public ingest key must not fill the disk) and 4 (the phone's clock must
// not decide how long a report is kept, or which partition it lands in).
const VECTORS = join(__dirname, '..', '..', 'sdk', 'test-vectors', 'observability');
type Ev = Record<string, unknown> & { eventId: string; identity: Record<string, unknown> };
const vector = (name: string): Ev =>
  (JSON.parse(readFileSync(join(VECTORS, name), 'utf8')) as { events: Ev[] }).events[0]!;

/** ClickHouse returns `YYYY-MM-DD hh:mm:ss.sss` in UTC, without a zone. */
const ms = (v: unknown) => {
  const x = String(v);
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(x) ? x : `${x.replace(' ', 'T')}Z`);
};

const BYTES_PER_DAY = 40_000;
let t: TestApp;
let store: ClickHouseEventStore;
let app: { id: string; ingestKey: string; internalOrg: string };

beforeAll(async () => {
  t = await startTestApp(
    {},
    {
      deviceLimits: {
        ...DEFAULT_DEVICE_LIMITS,
        ingestPerInstall: 2,
        ingestBytesPerAppPerDay: BYTES_PER_DAY,
      },
    },
  );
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
  const org = await releaseFlow(t).makeReleaseOrg('acme');
  const res = await request(t, org.appUrl, { cookie: org.members.viewer.cookie });
  const v = (await res.json()) as { id: string; ingestKey: string };
  app = { ...v, internalOrg: org.id };
});

function ev(installId: string, over: Partial<Ev> = {}, name = 'js-error.json'): Ev {
  const e = vector(name);
  return {
    ...e,
    eventId: randomUUID(),
    identity: { ...e.identity, appId: app.id, platform: 'android', installId },
    ...over,
  };
}
const post = (events: Ev[], sentAt = new Date().toISOString()) =>
  fetch(`${t.url}/i/v1/envelope`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'content-encoding': 'gzip',
      'x-ota-ingest-key': app.ingestKey,
    },
    body: new Uint8Array(
      gzipSync(
        JSON.stringify({ sdk: { name: 'ota-observability', version: '0.0.0' }, sentAt, events }),
      ),
    ),
  });

describe('ingest abuse limits', () => {
  test('every install id in an envelope counts against its own limit', async () => {
    expect((await post([ev('a'), ev('b')])).status).toBe(200);
    expect((await post([ev('a'), ev('b')])).status).toBe(200);
    // A random id first can't hide the real one behind it.
    expect((await post([ev(randomUUID()), ev('b')])).status).toBe(429);
  });

  test('an app over its daily byte budget gets 429 with retry-after, and nothing more is stored', async () => {
    const big = () => ev(randomUUID(), { message: 'm'.repeat(9_000) });
    let status = 200;
    let sent = 0;
    while (status === 200 && sent < 20) {
      status = (await post([big(), big()])).status;
      sent++;
    }
    expect(status).toBe(429);
    const stored = (await store.listAllForTests(app.internalOrg)).events.length;
    expect(stored).toBeLessThanOrEqual(Math.ceil(BYTES_PER_DAY / 9_000) + 2);
    const again = await post([big()]);
    expect(again.status).toBe(429);
    expect(Number(again.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});

describe('the phone clock', () => {
  const day = 24 * 3600 * 1000;

  test('a clock years behind is corrected by the envelope send time', async () => {
    const skew = 9 * 365 * day; // a phone reset to ~2018
    const sentAt = new Date(Date.now() - skew).toISOString();
    const occurred = new Date(Date.now() - skew - 5 * 60_000).toISOString();
    const e = ev('clock', { timestamp: occurred });
    expect((await post([e], sentAt)).status).toBe(200);
    const [row] = (await store.listAllForTests(app.internalOrg)).events;
    const stored = ms(row!.timestamp);
    expect(Math.abs(stored - (Date.now() - 5 * 60_000))).toBeLessThan(2 * 60_000);
  });

  test('a good clock is left exactly as sent, so retries collapse', async () => {
    const occurred = new Date(Date.now() - 3 * 3600_000).toISOString();
    const e = ev('clock', { timestamp: occurred });
    expect((await post([e])).status).toBe(200);
    expect((await post([e])).status).toBe(200);
    const { events: rows } = await store.listAllForTests(app.internalOrg);
    expect(rows).toHaveLength(1);
    expect(new Date(ms(rows[0]!.timestamp)).toISOString()).toBe(occurred);
  });

  test('a timestamp the send time cannot explain is clamped to the receive time', async () => {
    const e = ev('clock', { timestamp: '2099-01-01T00:00:00.000Z' });
    expect((await post([e])).status).toBe(200);
    const [row] = (await store.listAllForTests(app.internalOrg)).events;
    expect(Math.abs(ms(row!.timestamp) - Date.now())).toBeLessThan(60_000);
  });

  test('both tables expire rows by receive time, not by the phone clock', async () => {
    const ch = createClient({
      url: t.config.clickhouse.url,
      username: t.config.clickhouse.user,
      password: t.config.clickhouse.password,
      database: t.config.clickhouse.database,
    });
    try {
      for (const table of ['events', 'sessions']) {
        const r = await ch.query({ query: `SHOW CREATE TABLE ${table}`, format: 'TabSeparatedRaw' });
        const ddl = await r.text();
        expect(ddl).toMatch(/TTL toDateTime\(received_at\) \+ toIntervalDay\(30\)/);
      }
    } finally {
      await ch.close();
    }
  });
});
