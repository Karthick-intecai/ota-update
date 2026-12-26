import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs, resetDb } from './helpers/db';
import { releaseFlow, type ReleaseOrg } from './helpers/release-flow';
import { request } from './helpers/users';

let t: TestApp;
let flow: ReturnType<typeof releaseFlow>;
let A: ReleaseOrg;
let pid: string;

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
  pid = await flow.publicIdOf(A);
});

const get = (path: string, cookie = A.members.viewer.cookie) => request(t, path, { cookie });

function native(deviceId: string, extra: Record<string, string> = {}) {
  const q = new URLSearchParams({
    platform: 'android',
    runtimeVersion: '1.0.0',
    deviceId,
    ...extra,
  });
  return fetch(`${t.url}/v1/native/${pid}/manifest?${q}`).then((r) => r.arrayBuffer());
}

interface Funnel {
  offered: number;
  downloads: number;
  running: number;
  failed: number;
}

describe('funnel read routes', () => {
  test('funnel numbers after a scripted check sequence, on the route, the list and the detail', async () => {
    const r1 = await flow.publish(A);
    const r2 = await flow.publish(A);
    await flow.deploy(A, r2.id);
    await native('d1');
    await native('d2');
    await native('d3');
    await fetch(`${t.url}/v1/assets/${pid}/${r2.launchSha256}`).then((r) => r.arrayBuffer());
    await native('d1', { currentUpdateId: r2.id });
    await native('d2', { currentUpdateId: r2.id });
    await native('d2', { currentUpdateId: r1.id }); // fell back on the phone
    const expected: Funnel = { offered: 3, downloads: 1, running: 2, failed: 1 };

    const res = await get(`${A.appUrl}/releases/${r2.id}/funnel`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(expected);

    const list = (await (await get(`${A.appUrl}/releases`)).json()) as {
      items: { id: string; funnel: Funnel }[];
    };
    expect(list.items.find((i) => i.id === r2.id)!.funnel).toEqual(expected);
    // d2 fell back to R1, so R1 counts it as running.
    expect(list.items.find((i) => i.id === r1.id)!.funnel).toEqual({
      offered: 0,
      downloads: 0,
      running: 1,
      failed: 0,
    });
    const detail = (await (await get(`${A.appUrl}/releases/${r2.id}`)).json()) as {
      funnel: Funnel;
    };
    expect(detail.funnel).toEqual(expected);
  });

  test('an unknown release id is 404', async () => {
    const res = await get(`${A.appUrl}/releases/00000000-0000-4000-8000-000000000000/funnel`);
    expect(res.status).toBe(404);
  });

  test('app deployments list every channel with environment and channel names, sorted', async () => {
    const r1 = await flow.publish(A);
    const r2 = await flow.publish(A, { platform: 'ios' });
    await flow.makeChannel(A, 'staging', 'beta');
    await flow.deploy(A, r1.id, { env: 'staging', channel: 'beta', rolloutPercent: 20 });
    await flow.deploy(A, r2.id, { platform: 'ios' });
    await flow.deploy(A, r1.id);
    const res = await get(`${A.appUrl}/deployments`);
    expect(res.status).toBe(200);
    const items = (await res.json()) as {
      environment: string;
      channel: string;
      platform: string;
      currentReleaseId: string;
      rolloutPercent: number;
    }[];
    expect(items.map((d) => [d.environment, d.channel, d.platform, d.currentReleaseId])).toEqual([
      ['production', 'default', 'android', r1.id],
      ['production', 'default', 'ios', r2.id],
      ['staging', 'beta', 'android', r1.id],
    ]);
    expect(items[2]!.rolloutPercent).toBe(20);
  });

  test('org B gets 404 for org A app routes', async () => {
    const r1 = await flow.publish(A);
    const B = await flow.makeReleaseOrg('bravo');
    const asB = B.members.owner.cookie;
    expect((await get(`/v1/orgs/acme/projects/shop/apps/rn-app/deployments`, asB)).status).toBe(
      404,
    );
    expect((await get(`${A.appUrl}/releases/${r1.id}/funnel`, asB)).status).toBe(404);
  });
});
