import { createPublicKey } from 'node:crypto';
import forge from 'node-forge';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs, resetDb } from './helpers/db';
import { keySafeEnv } from './helpers/env';
import { auditRows } from './helpers/fixtures';
import { parseMultipart } from './helpers/multipart';
import {
  expoChain,
  makeRecoverySet,
  rawEd25519,
  rnKeyCertificate,
  type TestRecoverySet,
} from './helpers/recovery';
import { releaseFlow, type ReleaseOrg } from './helpers/release-flow';
import { request } from './helpers/users';

let t: TestApp;
let flow: ReturnType<typeof releaseFlow>;
let A: ReleaseOrg;
let set: TestRecoverySet;

interface Key {
  id: string;
  keyId: string;
  publicKey: string;
  status: string;
  serial: number | null;
  certified: boolean;
  certificateNotAfter: string | null;
}

beforeAll(async () => {
  t = await startTestApp(keySafeEnv());
  flow = releaseFlow(t);
  set = makeRecoverySet();
});

afterAll(async () => {
  await t?.close();
  await closeDbs();
});

beforeEach(async () => {
  await resetDb();
  A = await flow.makeReleaseOrg('acme');
});

const code = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;
const registerSet = async (s: TestRecoverySet = set, replace = false) => {
  const res = await request(t, '/v1/orgs/acme/recovery', {
    cookie: A.members.owner.cookie,
    body: { ...s.body, replace },
  });
  expect(res.status, await res.clone().text()).toBe(201);
};
const keysOf = async (org: ReleaseOrg) =>
  (await (
    await request(t, `${org.appUrl}/keys`, { cookie: A.members.viewer.cookie })
  ).json()) as Key[];
const keyOf = async (org: ReleaseOrg, keyId = 'managed') =>
  (await keysOf(org)).find((k) => k.keyId === keyId)!;
const certify = (
  org: ReleaseOrg,
  keyPublicId: string,
  body: object,
  cookie = A.members.admin.cookie,
) => request(t, `${org.appUrl}/keys/${keyPublicId}/certificate`, { cookie, body });
const rnBody = async (
  org: ReleaseOrg,
  o: {
    holder?: 0 | 1;
    serial?: number;
    appId?: string;
    keyId?: string;
    publicKey?: string;
    s?: TestRecoverySet;
  } = {},
) => {
  const key = await keyOf(org);
  return rnKeyCertificate((o.s ?? set).holders[o.holder ?? 0], {
    appId: o.appId ?? (await flow.publicIdOf(org)),
    keyId: o.keyId ?? key.keyId,
    serial: o.serial ?? 1,
    publicKey: o.publicKey ?? rawEd25519(createPublicKey(key.publicKey)),
  });
};
const recoveryView = async () =>
  (await (
    await request(t, '/v1/orgs/acme/recovery', { cookie: A.members.owner.cookie })
  ).json()) as {
    holders: { holder: number; lastCheckedAt: string | null }[];
  };

describe('React Native key certificates', () => {
  test('holder 1 certifies the managed key at serial 1', async () => {
    await registerSet();
    const key = await keyOf(A);
    const res = await certify(A, key.id, await rnBody(A));
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await keyOf(A)).toMatchObject({ serial: 1, certified: true, certificateNotAfter: null });
    expect((await recoveryView()).holders[0]!.lastCheckedAt).not.toBeNull();
    expect(await auditRows(A.id, 'key.certified')).toHaveLength(1);
  });

  test('holder 2 can certify too', async () => {
    await registerSet();
    const key = await keyOf(A);
    expect((await certify(A, key.id, await rnBody(A, { holder: 1 }))).status).toBe(200);
    expect((await recoveryView()).holders[1]!.lastCheckedAt).not.toBeNull();
  });

  test.each([
    ['another app id', { appId: 'app_other' }],
    ['another key id', { keyId: 'main' }],
    ['another public key', { publicKey: Buffer.alloc(32, 7).toString('base64') }],
  ])('%s is 422 bad_key_certificate', async (_n, o) => {
    await registerSet();
    const key = await keyOf(A);
    const res = await certify(A, key.id, await rnBody(A, o));
    expect(res.status).toBe(422);
    expect(await code(res)).toBe('bad_key_certificate');
  });

  test('a certificate signed by a key outside the set is refused', async () => {
    await registerSet();
    const key = await keyOf(A);
    const res = await certify(A, key.id, await rnBody(A, { s: makeRecoverySet('x') }));
    expect(await code(res)).toBe('bad_key_certificate');
  });

  test('a certificate signed by a retired set is refused', async () => {
    const old = makeRecoverySet();
    await registerSet(old);
    await registerSet(set, true);
    const key = await keyOf(A);
    const res = await certify(A, key.id, await rnBody(A, { s: old }));
    expect(await code(res)).toBe('bad_key_certificate');
  });

  test('a first certificate must be serial 1', async () => {
    await registerSet();
    const key = await keyOf(A);
    const res = await certify(A, key.id, await rnBody(A, { serial: 3 }));
    expect(res.status).toBe(409);
    expect(await code(res)).toBe('serial_conflict');
  });

  test('a key you hold cannot be certified', async () => {
    await registerSet();
    const key = await keyOf(A, 'main');
    const res = await certify(A, key.id, await rnBody(A, { keyId: 'main' }));
    expect(await code(res)).toBe('bad_key_certificate');
  });

  test('no recovery set → 404 no_recovery_set', async () => {
    const key = await keyOf(A);
    const res = await certify(A, key.id, await rnBody(A));
    expect(res.status).toBe(404);
    expect(await code(res)).toBe('no_recovery_set');
  });

  test('a developer cannot certify', async () => {
    await registerSet();
    const key = await keyOf(A);
    expect((await certify(A, key.id, await rnBody(A), A.members.developer.cookie)).status).toBe(
      403,
    );
  });

  test('the device reply carries the key certificate', async () => {
    await registerSet();
    const key = await keyOf(A);
    const body = await rnBody(A);
    await certify(A, key.id, body);
    const r = await flow.publish(A, { keyId: 'managed', unsigned: true });
    await flow.deploy(A, r.id);
    const pid = await flow.publicIdOf(A);
    const res = await fetch(
      `${t.url}/v1/native/${pid}/manifest?platform=android&runtimeVersion=1.0.0&deviceId=d1`,
    );
    const env = (await res.json()) as { keyId: string; keyCertificate?: unknown };
    expect(env.keyId).toBe('managed');
    expect(env.keyCertificate).toEqual(body);
  });

  test('a release on an uncertified key carries no key certificate', async () => {
    const r = await flow.publish(A, { keyId: 'managed', unsigned: true });
    await flow.deploy(A, r.id);
    const pid = await flow.publicIdOf(A);
    const res = await fetch(
      `${t.url}/v1/native/${pid}/manifest?platform=android&runtimeVersion=1.0.0&deviceId=d1`,
    );
    expect((await res.json()) as object).not.toHaveProperty('keyCertificate');
  });
});

describe('Expo key certificates', () => {
  let EX: ReleaseOrg;
  beforeEach(async () => {
    EX = await flow.makeExpoApp(A);
    await registerSet();
  });

  test('a leaf from the root (holder 1) is accepted with its expiry', async () => {
    const key = await keyOf(EX);
    const res = await certify(EX, key.id, {
      chain: expoChain(set.holders[0], set, key.publicKey),
      serial: 1,
    });
    expect(res.status, await res.clone().text()).toBe(200);
    const k = await keyOf(EX);
    expect(k).toMatchObject({ serial: 1, certified: true });
    expect(new Date(k.certificateNotAfter!).getTime()).toBeGreaterThan(
      Date.now() + 360 * 86_400_000,
    );
  });

  test('a leaf from holder 2, with holder 2 in the chain, is accepted and served', async () => {
    const key = await keyOf(EX);
    const chain = expoChain(set.holders[1], set, key.publicKey);
    expect((await certify(EX, key.id, { chain, serial: 1 })).status).toBe(200);
    const r = await flow.publish(EX, { keyId: 'managed', unsigned: true });
    await flow.deploy(EX, r.id);
    const pid = await flow.publicIdOf(EX);
    const res = await fetch(`${t.url}/v1/expo/${pid}/manifest`, {
      headers: {
        'expo-platform': 'android',
        'expo-runtime-version': '1.0.0',
        'expo-protocol-version': '1',
        'eas-client-id': 'device-1',
      },
    });
    const parts = parseMultipart(
      Buffer.from(await res.arrayBuffer()),
      res.headers.get('content-type')!,
    );
    const part = parts.find((p) => p.name === 'certificate_chain');
    expect(part?.body.toString('utf8')).toBe(chain.join(''));
  });

  test('a leaf for another key is refused', async () => {
    const key = await keyOf(EX);
    const otherRsa = forge.pki.publicKeyToPem(set.holders[1].rsaPublic);
    const res = await certify(EX, key.id, {
      chain: expoChain(set.holders[0], set, otherRsa),
      serial: 1,
    });
    expect(await code(res)).toBe('bad_key_certificate');
  });

  test('a leaf longer than 366 days is 422 certificate_too_long', async () => {
    const key = await keyOf(EX);
    const res = await certify(EX, key.id, {
      chain: expoChain(set.holders[0], set, key.publicKey, 400),
      serial: 1,
    });
    expect(await code(res)).toBe('certificate_too_long');
  });

  test("a chain to another organization's root is refused", async () => {
    const key = await keyOf(EX);
    const other = makeRecoverySet('other');
    const res = await certify(EX, key.id, {
      chain: expoChain(other.holders[0], other, key.publicKey),
      serial: 1,
    });
    expect(await code(res)).toBe('bad_key_certificate');
  });

  test('renewal keeps the serial; another serial is 409', async () => {
    const key = await keyOf(EX);
    const chain = () => expoChain(set.holders[0], set, key.publicKey);
    expect((await certify(EX, key.id, { chain: chain(), serial: 1 })).status).toBe(200);
    expect((await certify(EX, key.id, { chain: chain(), serial: 1 })).status).toBe(200);
    const res = await certify(EX, key.id, { chain: chain(), serial: 2 });
    expect(await code(res)).toBe('serial_conflict');
  });
});
