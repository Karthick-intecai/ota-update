import { verify } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs, resetDb } from './helpers/db';
import { releaseFlow, type ReleaseOrg } from './helpers/release-flow';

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

const QUERY = { platform: 'android', runtimeVersion: '1.0.0', deviceId: 'device-1' };

function check(
  app: TestApp,
  appId: string,
  query: Record<string, string | undefined> = {},
): Promise<Response> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...QUERY, ...query })) if (v !== undefined) q.set(k, v);
  return fetch(`${app.url}/v1/native/${appId}/manifest?${q}`);
}

interface Envelope {
  kind: string;
  payload: string;
  signature: string;
  keyId: string;
}

function verifies(org: ReleaseOrg, e: Envelope): boolean {
  return verify(
    null,
    Buffer.from(e.payload, 'base64'),
    org.key.publicKeyPem,
    Buffer.from(e.signature, 'base64'),
  );
}

describe('GET /v1/native/:appId/manifest', () => {
  test.each([
    ['no platform', { platform: undefined }],
    ['bad platform', { platform: 'web' }],
    ['no runtimeVersion', { runtimeVersion: undefined }],
    ['a 256-char runtimeVersion', { runtimeVersion: 'x'.repeat(256) }],
    ['no deviceId', { deviceId: undefined }],
    ['a 129-char deviceId', { deviceId: 'd'.repeat(129) }],
    ['channel with an empty name', { channel: 'production/' }],
    ['channel with an unknown environment', { channel: 'nope' }],
  ])('400 for %s', async (_name, query) => {
    const res = await check(t, pid, query);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'bad_request' } });
  });

  test('404 for an unknown app or an Expo app', async () => {
    expect((await check(t, 'app_doesnotexist')).status).toBe(404);
    const ex = await flow.makeExpoApp(A);
    expect((await check(t, await flow.publicIdOf(ex))).status).toBe(404);
  });

  test('204 with no body when nothing is deployed; cache-control private', async () => {
    const res = await check(t, pid);
    expect(res.status).toBe(204);
    expect(res.headers.get('cache-control')).toBe('private, max-age=0');
    expect((await res.arrayBuffer()).byteLength).toBe(0);
  });

  test('a release is the stored signed description in the envelope', async () => {
    const r1 = await flow.publish(A);
    await flow.deploy(A, r1.id);
    const res = await check(t, pid);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(res.headers.get('cache-control')).toBe('private, max-age=0');
    const e = (await res.json()) as Envelope;
    expect(e.kind).toBe('release');
    expect(e.keyId).toBe('main');
    expect(Buffer.from(e.payload, 'base64').equals(r1.description)).toBe(true);
    expect(verifies(A, e)).toBe(true);
  });

  test('a device already on the current release gets 204', async () => {
    const r1 = await flow.publish(A);
    await flow.deploy(A, r1.id);
    expect((await check(t, pid, { currentUpdateId: r1.id })).status).toBe(204);
  });

  test('after a rollback the reply is the stored signed rollback', async () => {
    const r1 = await flow.publish(A);
    await flow.deploy(A, r1.id);
    await flow.rollback(A);
    const e = (await (await check(t, pid, { currentUpdateId: r1.id })).json()) as Envelope;
    expect(e.kind).toBe('rollback');
    expect(Buffer.from(e.payload, 'base64').equals(r1.rollback)).toBe(true);
    expect(verifies(A, e)).toBe(true);
  });

  test('channel staging/beta selects that channel; the default is production/default', async () => {
    await flow.makeChannel(A, 'staging', 'beta');
    const r1 = await flow.publish(A);
    await flow.deploy(A, r1.id, { env: 'staging', channel: 'beta' });
    expect((await check(t, pid)).status).toBe(204);
    const e = (await (await check(t, pid, { channel: 'staging/beta' })).json()) as Envelope;
    expect(Buffer.from(e.payload, 'base64').equals(r1.description)).toBe(true);
  });
});

describe('native manifest rate limit', () => {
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
    expect((await check(small, pid, { deviceId: 'device-2' })).status).toBe(204);
  });
});
