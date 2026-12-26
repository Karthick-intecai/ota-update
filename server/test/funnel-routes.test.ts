import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { withTenant, type Tx } from '../src/db/client';
import { FunnelRecorder } from '../src/funnel/funnel-recorder.service';
import { PatchWorker } from '../src/patches/worker';
import { BlobStore } from '../src/storage/blob-store';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, resetDb } from './helpers/db';
import { releaseFlow, type ReleaseOrg } from './helpers/release-flow';

class FailingRecorder extends FunnelRecorder {
  protected override async writeCheck(): Promise<void> {
    throw new Error('relation "release_devices" does not exist');
  }
  protected override async writeDownload(): Promise<void> {
    throw new Error('relation "release_downloads" does not exist');
  }
}

let t: TestApp;
let broken: TestApp;
let flow: ReturnType<typeof releaseFlow>;
let A: ReleaseOrg;
let pid: string;

beforeAll(async () => {
  t = await startTestApp();
  broken = await startTestApp({}, { funnel: new FailingRecorder() });
  flow = releaseFlow(t);
});

afterAll(async () => {
  await t?.close();
  await broken?.close();
  await closeDbs();
});

beforeEach(async () => {
  await resetDb();
  A = await flow.makeReleaseOrg('acme');
  pid = await flow.publicIdOf(A);
});

async function q<T>(org: ReleaseOrg, query: ReturnType<typeof sql>): Promise<T[]> {
  return withTenant(appDb(), org.id, async (tx: Tx) => (await tx.execute(query)).rows as T[]);
}

interface Row {
  release_id: string;
  device_id: string;
  offered: boolean;
  running: boolean;
}

const rows = (org: ReleaseOrg) =>
  q<Row>(
    org,
    sql`select release_id, device_id, offered_at is not null as offered,
               running_at is not null as running
          from release_devices order by device_id`,
  );

const downloads = (org: ReleaseOrg) =>
  q<{ release_id: string; count: number }>(
    org,
    sql`select release_id, count::int as count from release_downloads order by release_id`,
  );

function native(app: TestApp, appId: string, extra: Record<string, string> = {}) {
  const q = new URLSearchParams({
    platform: 'android',
    runtimeVersion: '1.0.0',
    deviceId: 'device-1',
    ...extra,
  });
  return fetch(`${app.url}/v1/native/${appId}/manifest?${q}`);
}

function expo(appId: string, extra: Record<string, string> = {}) {
  return fetch(`${t.url}/v1/expo/${appId}/manifest`, {
    headers: {
      'expo-platform': 'android',
      'expo-runtime-version': '1.0.0',
      'expo-protocol-version': '1',
      'eas-client-id': 'expo-device',
      ...extra,
    },
  });
}

describe('funnel recording from device routes', () => {
  test('native: offered on the answer, running on the next check', async () => {
    const r1 = await flow.publish(A);
    await flow.deploy(A, r1.id);
    expect((await native(t, pid)).status).toBe(200);
    expect(await rows(A)).toEqual([
      { release_id: r1.id, device_id: 'device-1', offered: true, running: false },
    ]);
    expect((await native(t, pid, { currentUpdateId: r1.id })).status).toBe(204);
    expect(await rows(A)).toEqual([
      { release_id: r1.id, device_id: 'device-1', offered: true, running: true },
    ]);
  });

  test('expo: offered on the answer, running on the next check', async () => {
    const EX = await flow.makeExpoApp(A);
    const expoPid = await flow.publicIdOf(EX);
    const r1 = await flow.publish(EX);
    await flow.deploy(EX, r1.id);
    expect((await expo(expoPid)).status).toBe(200);
    expect((await rows(A)).map((r) => [r.offered, r.running])).toEqual([[true, false]]);
    expect((await expo(expoPid, { 'expo-current-update-id': r1.id })).status).toBe(204);
    expect((await rows(A)).map((r) => [r.device_id, r.offered, r.running])).toEqual([
      ['expo-device', true, true],
    ]);
  });

  test('a 204 answer and a rollback answer record no offered row', async () => {
    expect((await native(t, pid)).status).toBe(204);
    const r1 = await flow.publish(A);
    await flow.deploy(A, r1.id);
    await flow.rollback(A);
    const res = await native(t, pid, { deviceId: 'device-2' });
    expect(((await res.json()) as { kind: string }).kind).toBe('rollback');
    expect(await rows(A)).toEqual([]);
  });

  test('downloads: the launch file counts, and a 226 patch counts for the target release', async () => {
    const store = new BlobStore(t.config.s3);
    const base = randomBytes(64 * 1024);
    const next = Buffer.from(base);
    next.write('changed!', 1000);
    const r1 = await flow.publish(A, { bytes: base });
    const r2 = await flow.publish(A, { bytes: next });
    const worker = new PatchWorker(appDb(), store);
    for (let i = 0; i < 10 && (await worker.runOnce()) !== 'idle'; i++);

    const plain = await fetch(`${t.url}/v1/assets/${pid}/${r1.launchSha256}`);
    expect(plain.status).toBe(200);
    await plain.arrayBuffer();
    const patched = await fetch(`${t.url}/v1/assets/${pid}/${r2.launchSha256}`, {
      headers: { 'a-im': 'bsdiff', 'expo-current-update-id': r1.id },
    });
    expect(patched.status).toBe(226);
    await patched.arrayBuffer();
    expect(await downloads(A)).toEqual(
      [
        { release_id: r1.id, count: 1 },
        { release_id: r2.id, count: 1 },
      ].sort((a, b) => a.release_id.localeCompare(b.release_id)),
    );
  });

  test('a recorder failure does not fail the check or the download', async () => {
    const r1 = await flow.publish(A);
    await flow.deploy(A, r1.id);
    const res = await native(broken, pid);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { kind: string }).kind).toBe('release');
    const file = await fetch(`${broken.url}/v1/assets/${pid}/${r1.launchSha256}`);
    expect(file.status).toBe(200);
    await file.arrayBuffer();
    expect(await rows(A)).toEqual([]);
  });

  test('the worker cleans the funnel at most once a day', async () => {
    const worker = new PatchWorker(appDb(), new BlobStore(t.config.s3));
    const day0 = new Date('2027-01-01T00:00:00Z');
    expect(await worker.cleanFunnelIfDue(day0)).toBe(true);
    expect(await worker.cleanFunnelIfDue(new Date(day0.getTime() + 60_000))).toBe(false);
    expect(await worker.cleanFunnelIfDue(new Date(day0.getTime() + 24 * 3600_000))).toBe(true);
  });
});
