import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { loadConfig } from '../src/config';
import { ClickHouseEventStore, type EventRow, type SessionRow } from '../src/events/event-store';
import { testEnv } from './helpers/env';

let store: ClickHouseEventStore;

beforeAll(() => {
  store = new ClickHouseEventStore(loadConfig(testEnv()).clickhouse);
});
afterAll(async () => {
  await store.close();
});
beforeEach(async () => {
  await store.truncateForTests();
});

const orgA = randomUUID();
const orgB = randomUUID();
const app = randomUUID();
const project = randomUUID();

function event(over: Partial<EventRow> = {}): EventRow {
  return {
    orgId: orgA,
    projectId: project,
    appId: app,
    eventId: randomUUID(),
    type: 'error',
    level: 'error',
    timestamp: '2026-12-30T10:00:00.000Z',
    receivedAt: '2026-12-30T10:00:01.000Z',
    platform: 'android',
    nativeVersion: '1.0.0',
    nativeBuild: '1',
    runtimeVersion: '1.0.0',
    updateId: 'embedded',
    channel: 'production',
    installId: 'install-1',
    identitySource: 'native',
    exceptionType: 'Error',
    exceptionValue: 'boom',
    mechanism: 'js',
    handled: false,
    message: '',
    payload: '{}',
    ...over,
  };
}

function session(over: Partial<SessionRow> = {}): SessionRow {
  const {
    eventId: _e,
    type: _t,
    level: _l,
    exceptionType: _x,
    exceptionValue: _v,
    mechanism: _m,
    handled: _h,
    message: _msg,
    payload: _p,
    timestamp: _ts,
    ...identity
  } = event();
  return {
    ...identity,
    sessionId: 's1',
    seq: 1,
    status: 'ok',
    startedAt: '2026-12-30T10:00:00.000Z',
    durationMs: 1000,
    errors: 0,
    ...over,
  };
}

describe('ClickHouseEventStore', () => {
  test("listEvents returns only the org's events, newest first", async () => {
    await store.insertEvents([
      event({ timestamp: '2026-12-30T10:00:00.000Z', message: 'older' }),
      event({ timestamp: '2026-12-30T11:00:00.000Z', message: 'newer' }),
      event({ orgId: orgB, message: 'other org' }),
    ]);
    const rows = await store.listEvents(orgA, { appId: app, limit: 10 });
    expect(rows.map((r) => r.message)).toEqual(['newer', 'older']);
    expect(rows.every((r) => r.orgId === orgA)).toBe(true);
  });

  test('the same event id inserted twice is listed once', async () => {
    const e = event();
    await store.insertEvents([e]);
    await store.insertEvents([e]);
    expect(await store.listEvents(orgA, { appId: app, limit: 10 })).toHaveLength(1);
  });

  test('filters by type and update id', async () => {
    await store.insertEvents([
      event({ type: 'crash', updateId: 'r1' }),
      event({ type: 'error', updateId: 'r1' }),
      event({ type: 'crash', updateId: 'embedded' }),
    ]);
    const crashes = await store.listEvents(orgA, { appId: app, type: 'crash', limit: 10 });
    expect(crashes).toHaveLength(2);
    const r1 = await store.listEvents(orgA, { appId: app, updateId: 'r1', limit: 10 });
    expect(r1).toHaveLength(2);
    const both = await store.listEvents(orgA, {
      appId: app,
      type: 'crash',
      updateId: 'r1',
      limit: 10,
    });
    expect(both).toHaveLength(1);
  });

  test('before + limit pages through events', async () => {
    await store.insertEvents(
      [1, 2, 3, 4, 5].map((h) =>
        event({ timestamp: `2026-12-30T0${h}:00:00.000Z`, message: `h${h}` }),
      ),
    );
    const first = await store.listEvents(orgA, { appId: app, limit: 2 });
    expect(first.map((r) => r.message)).toEqual(['h5', 'h4']);
    const next = await store.listEvents(orgA, {
      appId: app,
      limit: 2,
      before: first[1]!.timestamp,
    });
    expect(next.map((r) => r.message)).toEqual(['h3', 'h2']);
  });

  test('a session keeps its latest update (highest seq)', async () => {
    await store.insertSessions([session({ seq: 1, status: 'ok' })]);
    await store.insertSessions([session({ seq: 2, status: 'crashed' })]);
    expect(await store.latestSessionForTests(orgA, 's1')).toMatchObject({
      seq: 2,
      status: 'crashed',
    });
  });

  test('ping answers when ClickHouse is up', async () => {
    await expect(store.ping(2000)).resolves.toBeUndefined();
  });
});
