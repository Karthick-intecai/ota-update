import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs, resetDb } from './helpers/db';
import { parseMultipart } from './helpers/multipart';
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
  A = await flow.makeExpoApp(await flow.makeReleaseOrg('acme'));
  B = await flow.makeExpoApp(await flow.makeReleaseOrg('beta'));
});

const manifest = (appId: string, headers: Record<string, string> = {}) =>
  fetch(`${t.url}/v1/expo/${appId}/manifest`, {
    headers: {
      'expo-platform': 'android',
      'expo-runtime-version': '1.0.0',
      'expo-protocol-version': '1',
      'eas-client-id': 'device-1',
      ...headers,
    },
  });

describe('device routes across organizations', () => {
  test("a device request for org A's app never returns org B's release or file", async () => {
    const aId = await flow.publicIdOf(A);
    const rb = await flow.publish(B);
    await flow.deploy(B, rb.id);

    // Nothing deployed in A: B's deployment is invisible.
    expect((await manifest(aId)).status).toBe(204);
    // B's file through A's app id.
    expect((await fetch(`${t.url}/v1/assets/${aId}/${rb.launchSha256}`)).status).toBe(404);

    const ra = await flow.publish(A);
    await flow.deploy(A, ra.id);
    // B's release id as the device's current update is ignored, not used.
    const res = await manifest(aId, { 'expo-current-update-id': rb.id });
    const [part] = parseMultipart(
      Buffer.from(await res.arrayBuffer()),
      res.headers.get('content-type')!,
    );
    expect(JSON.parse(part!.body.toString()).id).toBe(ra.id);
    // B's release as a patch base for A's file: full file, no patch.
    const asset = await fetch(`${t.url}/v1/assets/${aId}/${ra.launchSha256}`, {
      headers: { 'a-im': 'bsdiff', 'expo-current-update-id': rb.id },
    });
    expect(asset.status).toBe(200);
  });
});
