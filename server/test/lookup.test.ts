import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { withTenant } from '../src/db/client';
import { apps } from '../src/db/schema';
import { lookup, rolloutBucket, type LookupResult } from '../src/deployments/lookup';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, resetDb } from './helpers/db';
import { releaseFlow, type ReleaseOrg } from './helpers/release-flow';
import { request } from './helpers/users';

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
  appId = await withTenant(appDb(), A.id, async (tx) => {
    const [row] = await tx
      .select({ id: apps.id })
      .from(apps)
      .where(and(eq(apps.orgId, A.id), eq(apps.slug, 'rn-app')));
    return row!.id;
  });
});

const dep = (platform = 'android', runtime = '1.0.0') =>
  `${A.appUrl}/environments/production/channels/default/deployments/${platform}/${runtime}`;
const deploy = async (
  releaseId: string,
  rolloutPercent = 100,
  platform = 'android',
  runtime = '1.0.0',
) => {
  const res = await request(t, dep(platform, runtime), {
    method: 'PUT',
    cookie: A.members.admin.cookie,
    body: { releaseId, rolloutPercent },
  });
  expect(res.status, await res.clone().text()).toBe(200);
};
const patch = (body: object) =>
  request(t, dep(), { method: 'PATCH', cookie: A.members.admin.cookie, body });

const ask = (
  deviceId: string,
  extra: { currentReleaseId?: string; platform?: 'android' | 'ios'; runtimeVersion?: string } = {},
) =>
  withTenant(appDb(), A.id, (tx) =>
    lookup(tx, {
      appId,
      environment: 'production',
      channel: 'default',
      platform: extra.platform ?? 'android',
      runtimeVersion: extra.runtimeVersion ?? '1.0.0',
      deviceId,
      currentReleaseId: extra.currentReleaseId,
    }),
  );
const releaseIdOf = (r: LookupResult) => (r.kind === 'release' ? r.release.id : r.kind);

describe('rolloutBucket', () => {
  test('is stable and matches the formula', () => {
    const expected =
      parseInt(createHash('sha256').update('device-1:rel-1').digest('hex').slice(0, 8), 16) % 100;
    expect(rolloutBucket('device-1', 'rel-1')).toBe(expected);
    expect(rolloutBucket('device-1', 'rel-1')).toBe(expected);
    expect(expected).toBeGreaterThanOrEqual(0);
    expect(expected).toBeLessThan(100);
  });
});

describe('lookup', () => {
  test('no deployment → none', async () => {
    expect((await ask('d1')).kind).toBe('none');
  });

  test('100% serves current; 0% serves previous', async () => {
    const r1 = await flow.publish(A);
    const r2 = await flow.publish(A);
    await deploy(r1.id);
    expect(releaseIdOf(await ask('d1'))).toBe(r1.id);
    await deploy(r2.id, 0);
    expect(releaseIdOf(await ask('d1'))).toBe(r1.id);
    await deploy(r2.id, 100);
    expect(releaseIdOf(await ask('d1'))).toBe(r2.id);
  });

  test('about half of 2000 device ids land in a 50% rollout', async () => {
    const r1 = await flow.publish(A);
    const r2 = await flow.publish(A);
    await deploy(r1.id);
    await deploy(r2.id, 50);
    let onNew = 0;
    for (let i = 0; i < 2000; i++) {
      if (releaseIdOf(await ask(`device-${i}`)) === r2.id) onNew++;
    }
    expect(onNew).toBeGreaterThanOrEqual(900);
    expect(onNew).toBeLessThanOrEqual(1100);
  });

  test('paused serves previous to devices not on current, none when there is no previous', async () => {
    const r1 = await flow.publish(A);
    await deploy(r1.id);
    await patch({ paused: true });
    expect((await ask('d1')).kind).toBe('none');
    const r2 = await flow.publish(A);
    await deploy(r2.id);
    await patch({ paused: true });
    expect(releaseIdOf(await ask('d1'))).toBe(r1.id);
    expect((await ask('d1', { currentReleaseId: r2.id })).kind).toBe('none');
  });

  test('rolled back serves the rollback bytes to every device, including one with no current release', async () => {
    const r1 = await flow.publish(A);
    await deploy(r1.id);
    await request(t, `${dep()}/rollback`, { cookie: A.members.admin.cookie, body: {} });
    for (const current of [undefined, r1.id]) {
      const r = await ask('d1', { currentReleaseId: current });
      expect(r.kind).toBe('rollback');
      if (r.kind !== 'rollback') return;
      expect(r.releaseId).toBe(r1.id);
      expect(r.keyId).toBe('main');
      const body = JSON.parse(r.bytes.toString()) as { type: string; sequence: number };
      expect(body).toMatchObject({ type: 'rollBackToEmbedded', sequence: r1.sequence + 1 });
      expect(A.key.publicKeyPem).toBeTruthy();
    }
  });

  test('a device already on the chosen release → none', async () => {
    const r1 = await flow.publish(A);
    await deploy(r1.id);
    expect((await ask('d1', { currentReleaseId: r1.id })).kind).toBe('none');
  });

  test('a chosen release older than the device’s current one → none', async () => {
    const r1 = await flow.publish(A);
    const r2 = await flow.publish(A);
    await deploy(r1.id);
    await deploy(r2.id, 0);
    expect((await ask('d1', { currentReleaseId: r2.id })).kind).toBe('none');
  });

  test('a currentReleaseId from another runtime, another app, or garbage is ignored, not an error', async () => {
    const r1 = await flow.publish(A);
    const other = await flow.publish(A, { runtimeVersion: '2.0.0' });
    const B = await flow.makeReleaseOrg('beta');
    const foreign = await flow.publish(B);
    await deploy(r1.id);
    for (const current of [other.id, foreign.id, 'not-a-uuid']) {
      expect(releaseIdOf(await ask('d1', { currentReleaseId: current })), current).toBe(r1.id);
    }
  });

  test('another platform’s or runtime’s deployment is never used', async () => {
    const r1 = await flow.publish(A);
    await deploy(r1.id);
    expect((await ask('d1', { platform: 'ios' })).kind).toBe('none');
    expect((await ask('d1', { runtimeVersion: '2.0.0' })).kind).toBe('none');
  });

  test('an unknown channel → none', async () => {
    const r1 = await flow.publish(A);
    await deploy(r1.id);
    const r = await withTenant(appDb(), A.id, (tx) =>
      lookup(tx, {
        appId,
        environment: 'production',
        channel: 'nope',
        platform: 'android',
        runtimeVersion: '1.0.0',
        deviceId: 'd',
      }),
    );
    expect(r.kind).toBe('none');
  });
});
