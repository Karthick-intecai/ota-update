import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { withTenant } from '../src/db/client';
import { cleanupFunnel, recordCheck, recordDownload } from '../src/funnel/recorder';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, resetDb } from './helpers/db';
import { releaseFlow, type ReleaseOrg } from './helpers/release-flow';

let t: TestApp;
let flow: ReturnType<typeof releaseFlow>;
let A: ReleaseOrg;
let appId: string;

beforeAll(async () => {
  t = await startTestApp();
  flow = releaseFlow(t);
});

afterAll(async () => {
  await t?.close();
  await closeDbs();
});

beforeEach(async () => {
  await resetDb();
  A = await flow.makeReleaseOrg('acme');
});

interface DeviceRow {
  release_id: string;
  device_id: string;
  offered_at: string | null;
  running_at: string | null;
  failed_at: string | null;
}

async function q<T>(orgId: string, query: ReturnType<typeof sql>): Promise<T[]> {
  return withTenant(appDb(), orgId, async (tx) => (await tx.execute(query)).rows as T[]);
}

async function appIdOf(releaseId: string): Promise<string> {
  const [r] = await q<{ app_id: string }>(
    A.id,
    sql`select app_id from releases where id = ${releaseId}`,
  );
  return r!.app_id;
}

const devices = (orgId = A.id) =>
  q<DeviceRow>(orgId, sql`select * from release_devices order by release_id, device_id`);

function check(f: {
  deviceId?: string;
  current?: string;
  offered?: string;
  env?: 'development' | 'staging' | 'production';
  channel?: string;
}) {
  return withTenant(appDb(), A.id, (tx) =>
    recordCheck(tx, {
      orgId: A.id,
      appId,
      platform: 'android',
      runtimeVersion: '1.0.0',
      deviceId: f.deviceId ?? 'device-1',
      environment: f.env ?? 'production',
      channel: f.channel ?? 'default',
      currentReleaseId: f.current,
      offeredReleaseId: f.offered,
    }),
  );
}

describe('funnel recorder', () => {
  test('offered is recorded once per device and release', async () => {
    const r1 = await flow.publish(A);
    appId = await appIdOf(r1.id);
    await check({ offered: r1.id });
    const [first] = await devices();
    await check({ offered: r1.id });
    await check({ offered: r1.id });
    const rows = await devices();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.offered_at).toBe(first!.offered_at);
    expect(rows[0]!.running_at).toBeNull();
  });

  test('running is recorded for a committed release of this app, platform and runtime only', async () => {
    const r1 = await flow.publish(A);
    const ios = await flow.publish(A, { platform: 'ios' });
    const other = await flow.makeExpoApp(A);
    const otherRelease = await flow.publish(other);
    appId = await appIdOf(r1.id);
    await check({ deviceId: 'd-ok', current: r1.id });
    await check({ deviceId: 'd-ios', current: ios.id });
    await check({ deviceId: 'd-other', current: otherRelease.id });
    await check({ deviceId: 'd-unknown', current: randomUUID() });
    await check({ deviceId: 'd-garbage', current: 'not-a-uuid' });
    const rows = await devices();
    expect(rows.map((r) => r.device_id)).toEqual(['d-ok']);
    expect(rows[0]!.running_at).not.toBeNull();
  });

  test('failed: running R2, then reports R1 while R2 is the deployment current', async () => {
    const r1 = await flow.publish(A);
    const r2 = await flow.publish(A);
    appId = await appIdOf(r1.id);
    await flow.deploy(A, r2.id);
    await check({ current: r2.id });
    await check({ current: r1.id });
    const row = (await devices()).find((r) => r.release_id === r2.id)!;
    expect(row.failed_at).not.toBeNull();
  });

  test('failed: running R2, then reports an unknown id (embedded)', async () => {
    const r2 = await flow.publish(A);
    appId = await appIdOf(r2.id);
    await flow.deploy(A, r2.id);
    await check({ current: r2.id });
    await check({ current: randomUUID() });
    expect((await devices())[0]!.failed_at).not.toBeNull();
    await check({});
    expect(await devices()).toHaveLength(1);
  });

  test('not failed: running R1, then reports R2 (newer)', async () => {
    const r1 = await flow.publish(A);
    const r2 = await flow.publish(A);
    appId = await appIdOf(r1.id);
    await flow.deploy(A, r1.id);
    await check({ current: r1.id });
    await check({ current: r2.id });
    expect((await devices()).every((r) => r.failed_at === null)).toBe(true);
  });

  test('not failed: server rolled back R2 deployment, device reports embedded', async () => {
    const r2 = await flow.publish(A);
    appId = await appIdOf(r2.id);
    await flow.deploy(A, r2.id);
    await check({ current: r2.id });
    await flow.rollback(A);
    await check({});
    expect((await devices())[0]!.failed_at).toBeNull();
  });

  test('not failed: R2 rolled back on production while still live on staging', async () => {
    const r2 = await flow.publish(A);
    appId = await appIdOf(r2.id);
    await flow.deploy(A, r2.id, { env: 'staging' });
    await flow.deploy(A, r2.id);
    await check({ current: r2.id });
    await flow.rollback(A);
    await check({});
    expect((await devices())[0]!.failed_at).toBeNull();
  });

  test('failed: the device falls back on staging while R2 is live there', async () => {
    const r2 = await flow.publish(A);
    appId = await appIdOf(r2.id);
    await flow.deploy(A, r2.id, { env: 'staging' });
    await flow.deploy(A, r2.id);
    await flow.rollback(A);
    await check({ current: r2.id, env: 'staging' });
    await check({ env: 'staging' });
    expect((await devices())[0]!.failed_at).not.toBeNull();
  });

  test('repeat checks write no new row version (no-op upsert)', async () => {
    const r1 = await flow.publish(A);
    appId = await appIdOf(r1.id);
    await check({ offered: r1.id, current: r1.id });
    const xmin = () =>
      q<{ xmin: string }>(A.id, sql`select xmin::text as xmin from release_devices`);
    const before = await xmin();
    await check({ offered: r1.id, current: r1.id });
    expect(await xmin()).toEqual(before);
  });

  test('not failed: R2 is not deployed anywhere', async () => {
    const r2 = await flow.publish(A);
    appId = await appIdOf(r2.id);
    await check({ current: r2.id });
    await check({});
    expect((await devices())[0]!.failed_at).toBeNull();
  });

  test('downloads count the launch file of the newest committed release of that platform', async () => {
    const asset = Buffer.from('png-bytes');
    const bytes = Buffer.from('// same bundle');
    const r1 = await flow.publish(A, { bytes });
    const r2 = await flow.publish(A, { bytes, assets: [asset] });
    appId = await appIdOf(r1.id);
    const hit = (sha256: string) =>
      withTenant(appDb(), A.id, (tx) => recordDownload(tx, { orgId: A.id, appId, sha256 }));
    await hit(r2.launchSha256);
    await hit(r2.launchSha256);
    await hit(createHashHex(asset));
    const rows = await q<{ release_id: string; count: number }>(
      A.id,
      sql`select release_id, count::int as count from release_downloads`,
    );
    expect(rows).toEqual([{ release_id: r2.id, count: 2 }]);
  });

  test('cleanup removes rows older than 90 days', async () => {
    const r1 = await flow.publish(A);
    appId = await appIdOf(r1.id);
    await check({ deviceId: 'old', offered: r1.id });
    await check({ deviceId: 'new', offered: r1.id });
    await withTenant(appDb(), A.id, (tx) =>
      recordDownload(tx, { orgId: A.id, appId, sha256: r1.launchSha256 }),
    );
    await q(
      A.id,
      sql`update release_devices set offered_at = now() - interval '91 days' where device_id = 'old'`,
    );
    await q(A.id, sql`update release_downloads set day = current_date - 91`);
    expect(await cleanupFunnel(appDb())).toEqual({ devices: 1, downloads: 1 });
    expect((await devices()).map((r) => r.device_id)).toEqual(['new']);
  });

  test('org B cannot read org A funnel rows', async () => {
    const r1 = await flow.publish(A);
    appId = await appIdOf(r1.id);
    await check({ offered: r1.id });
    const B = await flow.makeReleaseOrg('bravo');
    expect(await devices(B.id)).toEqual([]);
    expect(await q(B.id, sql`select * from release_downloads`)).toEqual([]);
  });
});

function createHashHex(b: Buffer): string {
  return createHash('sha256').update(b).digest('hex');
}
