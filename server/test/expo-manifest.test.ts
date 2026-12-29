import { verify } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs, resetDb } from './helpers/db';
import { parseMultipart } from './helpers/multipart';
import { releaseFlow, type ReleaseOrg } from './helpers/release-flow';

let t: TestApp;
let flow: ReturnType<typeof releaseFlow>;
let A: ReleaseOrg;
let EX: ReleaseOrg;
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
  EX = await flow.makeExpoApp(A);
  pid = await flow.publicIdOf(EX);
});

const HEADERS = {
  'expo-platform': 'android',
  'expo-runtime-version': '1.0.0',
  'expo-protocol-version': '1',
  'eas-client-id': 'device-1',
};

function check(
  app: TestApp,
  appId: string,
  headers: Record<string, string | undefined> = {},
): Promise<Response> {
  const h: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...HEADERS, ...headers })) if (v !== undefined) h[k] = v;
  return fetch(`${app.url}/v1/expo/${appId}/manifest`, { headers: h });
}

async function parts(res: Response) {
  return parseMultipart(Buffer.from(await res.arrayBuffer()), res.headers.get('content-type')!);
}

/** Parses `sig="…", keyid="…"`. */
function sigHeader(h: string): { sig: string; keyid: string } {
  const m = /^sig="([^"]+)", keyid="([^"]+)"$/.exec(h);
  expect(m, h).not.toBeNull();
  return { sig: m![1]!, keyid: m![2]! };
}

describe('GET /v1/expo/:appId/manifest', () => {
  test.each([
    ['no expo-platform', { 'expo-platform': undefined }],
    ['bad expo-platform', { 'expo-platform': 'web' }],
    ['no expo-runtime-version', { 'expo-runtime-version': undefined }],
    ['protocol version 0', { 'expo-protocol-version': '0' }],
    ['no EAS-Client-ID', { 'eas-client-id': undefined }],
    ['channel with an empty name', { 'expo-channel-name': 'production/' }],
    ['channel with an unknown environment', { 'expo-channel-name': 'nope' }],
  ])('400 for %s', async (_name, headers) => {
    const res = await check(t, pid, headers);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'bad_request' } });
  });

  test('404 for an unknown app, a react-native app, or a platform the app lacks', async () => {
    expect((await check(t, 'app_doesnotexist')).status).toBe(404);
    expect((await check(t, await flow.publicIdOf(A))).status).toBe(404);
    const androidOnly = await flow.makeExpoApp(A, 'ex-android', ['android']);
    const res = await check(t, await flow.publicIdOf(androidOnly), { 'expo-platform': 'ios' });
    expect(res.status).toBe(404);
  });

  test('204 with no body when nothing is deployed, or the channel does not exist', async () => {
    let res = await check(t, pid);
    expect(res.status).toBe(204);
    expect((await res.arrayBuffer()).byteLength).toBe(0);
    // expo-updates treats a 204 as "no update" only with a protocol version > 0; without the
    // header it logs "Invalid update response" on every launch.
    expect(res.headers.get('expo-protocol-version')).toBe('1');
    expect(res.headers.get('cache-control')).toBe('private, max-age=0');
    const r1 = await flow.publish(EX);
    await flow.deploy(EX, r1.id);
    res = await check(t, pid, { 'expo-channel-name': 'production/missing' });
    expect(res.status).toBe(204);
  });

  test('a release is the stored signed manifest plus extensions', async () => {
    const r1 = await flow.publish(EX);
    await flow.deploy(EX, r1.id);
    const res = await check(t, pid);
    expect(res.status).toBe(200);
    expect(res.headers.get('expo-protocol-version')).toBe('1');
    expect(res.headers.get('expo-sfv-version')).toBe('0');
    expect(res.headers.get('cache-control')).toBe('private, max-age=0');
    expect(res.headers.get('content-type')).toMatch(/^multipart\/mixed; boundary=/);
    const [manifest, extensions, ...rest] = await parts(res);
    expect(rest).toEqual([]);
    expect(manifest!.name).toBe('manifest');
    expect(manifest!.body.equals(r1.description)).toBe(true);
    const { sig, keyid } = sigHeader(manifest!.headers['expo-signature']!);
    expect(keyid).toBe('main');
    expect(verify('sha256', manifest!.body, EX.key.publicKeyPem, Buffer.from(sig, 'base64'))).toBe(
      true,
    );
    expect(extensions!.name).toBe('extensions');
    expect(extensions!.body.toString()).toBe('{"assetRequestHeaders":{}}');
    expect(extensions!.headers['expo-signature']).toBeUndefined();
  });

  test('a device already on the current release gets 204, whatever the id case', async () => {
    const r1 = await flow.publish(EX);
    await flow.deploy(EX, r1.id);
    expect((await check(t, pid, { 'expo-current-update-id': r1.id })).status).toBe(204);
    const upper = await check(t, pid, { 'expo-current-update-id': r1.id.toUpperCase() });
    expect(upper.status).toBe(204);
  });

  test('a rolled-back deployment sends the stored signed directive, the same every time', async () => {
    const r1 = await flow.publish(EX);
    await flow.deploy(EX, r1.id);
    await flow.rollback(EX);
    const bodies: Buffer[] = [];
    for (const current of [r1.id, undefined, undefined]) {
      const res = await check(t, pid, { 'expo-current-update-id': current });
      expect(res.status).toBe(200);
      const [directive, ...rest] = await parts(res);
      expect(rest).toEqual([]);
      expect(directive!.name).toBe('directive');
      expect(directive!.body.equals(r1.rollback)).toBe(true);
      const { sig } = sigHeader(directive!.headers['expo-signature']!);
      expect(
        verify('sha256', directive!.body, EX.key.publicKeyPem, Buffer.from(sig, 'base64')),
      ).toBe(true);
      bodies.push(directive!.body);
    }
    expect(bodies[1]!.equals(bodies[2]!)).toBe(true);
  });

  test('expo-channel-name picks the environment and channel', async () => {
    const prod = await flow.publish(EX);
    await flow.deploy(EX, prod.id);
    await flow.makeChannel(EX, 'staging', 'beta');
    const beta = await flow.publish(EX);
    await flow.deploy(EX, beta.id, { env: 'staging', channel: 'beta' });
    const idOf = async (res: Response) =>
      JSON.parse((await parts(res))[0]!.body.toString()).id as string;
    expect(await idOf(await check(t, pid, { 'expo-channel-name': 'staging/beta' }))).toBe(beta.id);
    expect(await idOf(await check(t, pid))).toBe(prod.id);
    expect(await idOf(await check(t, pid, { 'expo-channel-name': 'production' }))).toBe(prod.id);
  });

  test('a 50% rollout splits devices by EAS-Client-ID', async () => {
    const r1 = await flow.publish(EX);
    await flow.deploy(EX, r1.id);
    const r2 = await flow.publish(EX);
    await flow.deploy(EX, r2.id, { rolloutPercent: 50 });
    const seen = new Map<string, number>();
    for (let i = 0; i < 200; i++) {
      const res = await check(t, pid, { 'eas-client-id': `device-${i}` });
      const id = JSON.parse((await parts(res))[0]!.body.toString()).id as string;
      seen.set(id, (seen.get(id) ?? 0) + 1);
    }
    expect(seen.get(r1.id)).toBeGreaterThanOrEqual(60);
    expect(seen.get(r2.id)).toBeGreaterThanOrEqual(60);
  });
});

describe('manifest rate limit', () => {
  let small: TestApp;

  beforeAll(async () => {
    small = await startTestApp(
      {},
      { deviceLimits: { manifestPerDevice: 3, manifestPerIp: 1000, assetsPerIp: 1000 } },
    );
  });

  afterAll(async () => {
    await small?.close();
  });

  test('429 with retry-after once a device passes its limit', async () => {
    for (let i = 0; i < 3; i++) expect((await check(small, pid)).status).toBe(204);
    const res = await check(small, pid);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect((await check(small, pid, { 'eas-client-id': 'device-2' })).status).toBe(204);
  });
});
