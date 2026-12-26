import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs, resetDb } from './helpers/db';
import { releaseFlow, type ReleaseOrg } from './helpers/release-flow';

let t: TestApp;
let flow: ReturnType<typeof releaseFlow>;
let A: ReleaseOrg;
let B: ReleaseOrg;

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
  B = await flow.makeReleaseOrg('beta');
});

const manifest = (appId: string, query: Record<string, string> = {}) =>
  fetch(
    `${t.url}/v1/native/${appId}/manifest?${new URLSearchParams({
      platform: 'android',
      runtimeVersion: '1.0.0',
      deviceId: 'device-1',
      ...query,
    })}`,
  );

describe('native device route across organizations', () => {
  test("a request for org A's app never returns org B's release", async () => {
    const aId = await flow.publicIdOf(A);
    const rb = await flow.publish(B);
    await flow.deploy(B, rb.id);
    await flow.makeChannel(B, 'staging', 'beta');
    await flow.deploy(B, rb.id, { env: 'staging', channel: 'beta' });

    // Nothing deployed in A: B's deployments (same channel names) are invisible.
    expect((await manifest(aId)).status).toBe(204);
    expect((await manifest(aId, { channel: 'staging/beta' })).status).toBe(204);

    const ra = await flow.publish(A);
    await flow.deploy(A, ra.id);
    // B's release id as the current update is ignored; A's release is offered.
    const res = await manifest(aId, { currentUpdateId: rb.id });
    const e = (await res.json()) as { payload: string };
    expect(Buffer.from(e.payload, 'base64').equals(ra.description)).toBe(true);
  });
});
