import { createPublicKey, verify } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  HttpKeySafe,
  KeySafeUnavailable,
  type KeySafe,
  type SafeKeyType,
} from '../src/keys/key-safe';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs, resetDb } from './helpers/db';
import { keySafeEnv } from './helpers/env';
import {
  expoChain,
  makeRecoverySet,
  rawEd25519,
  rnKeyCertificate,
  type TestRecoverySet,
} from './helpers/recovery';
import { releaseFlow, type ReleaseOrg } from './helpers/release-flow';
import { request } from './helpers/users';

/** The real key safe, made to fail every sign call after `budget` successful ones. */
class FlakyKeySafe implements KeySafe {
  budget = Infinity;
  constructor(private readonly inner: KeySafe) {}
  createKey(name: string, type: SafeKeyType) {
    return this.inner.createKey(name, type);
  }
  publicKeyPem(name: string) {
    return this.inner.publicKeyPem(name);
  }
  /** Runs once, before the next sign call (to change things while a commit is in flight). */
  beforeSign?: () => Promise<void>;
  async sign(name: string, bytes: Buffer, type: SafeKeyType) {
    const hook = this.beforeSign;
    this.beforeSign = undefined;
    await hook?.();
    if (this.budget <= 0) throw new KeySafeUnavailable('test outage');
    this.budget--;
    return this.inner.sign(name, bytes, type);
  }
}

let t: TestApp;
let safe: FlakyKeySafe;
let flow: ReturnType<typeof releaseFlow>;
let A: ReleaseOrg;
let set: TestRecoverySet;

interface Key {
  id: string;
  keyId: string;
  publicKey: string;
  status: string;
  serial: number | null;
}
interface Details {
  keyId: string;
  descriptionSignature: string;
  rollbackSignature: string;
}

beforeAll(async () => {
  const env = keySafeEnv();
  safe = new FlakyKeySafe(
    new HttpKeySafe({ url: env.OTA_KEY_SAFE_URL!, token: env.OTA_KEY_SAFE_TOKEN! }),
  );
  t = await startTestApp(env, { keySafe: safe });
  flow = releaseFlow(t);
  set = makeRecoverySet();
});

afterAll(async () => {
  await t?.close();
  await closeDbs();
});

beforeEach(async () => {
  await resetDb();
  safe.budget = Infinity;
  safe.beforeSign = undefined;
  A = await flow.makeReleaseOrg('acme');
  const res = await request(t, '/v1/orgs/acme/recovery', {
    cookie: A.members.owner.cookie,
    body: set.body,
  });
  expect(res.status).toBe(201);
});

const admin = () => A.members.admin.cookie;
const keysOf = async (org: ReleaseOrg) =>
  (await (await request(t, `${org.appUrl}/keys`, { cookie: admin() })).json()) as Key[];
const keyOf = async (org: ReleaseOrg, keyId: string) =>
  (await keysOf(org)).find((k) => k.keyId === keyId)!;
const newManagedKey = async (org: ReleaseOrg, keyId: string) => {
  const res = await request(t, `${org.appUrl}/keys`, {
    cookie: admin(),
    body: { keyId, custody: 'managed' },
  });
  expect(res.status, await res.clone().text()).toBe(201);
  return keyOf(org, keyId);
};
const details = async (org: ReleaseOrg, id: string) =>
  (await (await request(t, `${org.appUrl}/releases/${id}`, { cookie: admin() })).json()) as Details;
const rnCert = async (org: ReleaseOrg, key: Key, serial: number) =>
  rnKeyCertificate(set.holders[0], {
    appId: await flow.publicIdOf(org),
    keyId: key.keyId,
    serial,
    publicKey: rawEd25519(createPublicKey(key.publicKey)),
  });
const certify = (org: ReleaseOrg, key: Key, body: object) =>
  request(t, `${org.appUrl}/keys/${key.id}/certificate`, { cookie: admin(), body });

describe('emergency rotation (React Native)', () => {
  test('serial 2 re-signs every committed release with the new key and retires the old one', async () => {
    const old = await keyOf(A, 'managed');
    expect((await certify(A, old, await rnCert(A, old, 1))).status).toBe(200);
    const r1 = await flow.publish(A, { keyId: 'managed', unsigned: true });
    const r2 = await flow.publish(A, { keyId: 'managed', unsigned: true });
    await flow.deploy(A, r2.id);

    const fresh = await newManagedKey(A, 'managed-2');
    const body = await rnCert(A, fresh, 2);
    const res = await certify(A, fresh, body);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ serial: 2, resigned: 2 });

    const pub = createPublicKey(fresh.publicKey);
    for (const r of [r1, r2]) {
      const d = await details(A, r.id);
      expect(d.keyId).toBe('managed-2');
      expect(verify(null, r.description, pub, Buffer.from(d.descriptionSignature, 'base64'))).toBe(
        true,
      );
      expect(verify(null, r.rollback, pub, Buffer.from(d.rollbackSignature, 'base64'))).toBe(true);
    }
    expect((await keyOf(A, 'managed')).status).toBe('retired');
    expect((await keyOf(A, 'main')).status).toBe('active');

    const pid = await flow.publicIdOf(A);
    const env = (await (
      await fetch(
        `${t.url}/v1/native/${pid}/manifest?platform=android&runtimeVersion=1.0.0&deviceId=d1`,
      )
    ).json()) as { keyId: string; keyCertificate: unknown };
    expect(env.keyId).toBe('managed-2');
    expect(env.keyCertificate).toEqual(body);
  });

  test('a key safe outage part-way is 503; sending the same certificate again finishes', async () => {
    const old = await keyOf(A, 'managed');
    await certify(A, old, await rnCert(A, old, 1));
    const ids = [];
    for (let i = 0; i < 3; i++)
      ids.push((await flow.publish(A, { keyId: 'managed', unsigned: true })).id);
    const fresh = await newManagedKey(A, 'managed-2');
    const body = await rnCert(A, fresh, 2);

    safe.budget = 2; // one release (description + rollback), then the outage
    const failed = await certify(A, fresh, body);
    expect(failed.status).toBe(503);
    expect((await keyOf(A, 'managed-2')).serial).toBe(2);

    safe.budget = Infinity;
    const res = await certify(A, fresh, body);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ resigned: 2 });
    for (const id of ids) expect((await details(A, id)).keyId).toBe('managed-2');
  });

  test('a commit on the retired key is refused after rotation', async () => {
    const old = await keyOf(A, 'managed');
    await certify(A, old, await rnCert(A, old, 1));
    const fresh = await newManagedKey(A, 'managed-2');
    await certify(A, fresh, await rnCert(A, fresh, 2));
    const r = await flow.publish(A, { keyId: 'managed', unsigned: true, expectCommit: 422 });
    expect(((await r.commit.json()) as { error: { code: string } }).error.code).toBe(
      'key_not_active',
    );
  });
});

describe('commits around a rotation', () => {
  const code = async (r: { commit: Response }) =>
    ((await r.commit.json()) as { error: { code: string } }).error.code;

  test('a key retired while the commit is being signed: the commit is refused, not stored on it', async () => {
    const old = await keyOf(A, 'managed');
    await certify(A, old, await rnCert(A, old, 1));
    safe.beforeSign = async () => {
      const res = await request(t, `${A.appUrl}/keys/${old.id}/retire`, {
        cookie: admin(),
        body: {},
      });
      expect(res.status, await res.clone().text()).toBe(200);
    };
    const r = await flow.publish(A, { keyId: 'managed', unsigned: true, expectCommit: 422 });
    expect(await code(r)).toBe('key_not_active');
  });

  test('once a key is certified, a commit with another (uncertified) managed key is refused', async () => {
    const old = await keyOf(A, 'managed');
    await certify(A, old, await rnCert(A, old, 1));
    await newManagedKey(A, 'spare');
    const r = await flow.publish(A, { keyId: 'spare', unsigned: true, expectCommit: 422 });
    expect(await code(r)).toBe('key_not_current');
    await flow.publish(A, { keyId: 'managed', unsigned: true });
  });

  test('before any certificate, every active managed key still commits', async () => {
    await newManagedKey(A, 'spare');
    await flow.publish(A, { keyId: 'spare', unsigned: true });
  });
});

describe('emergency rotation (Expo)', () => {
  test('serial 2 re-signs with the new RSA key', async () => {
    const EX = await flow.makeExpoApp(A);
    const old = await keyOf(EX, 'managed');
    await certify(EX, old, { chain: expoChain(set.holders[0], set, old.publicKey), serial: 1 });
    const r = await flow.publish(EX, { keyId: 'managed', unsigned: true });
    const fresh = await newManagedKey(EX, 'managed-2');
    const res = await certify(EX, fresh, {
      chain: expoChain(set.holders[1], set, fresh.publicKey),
      serial: 2,
    });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ resigned: 1 });
    const d = await details(EX, r.id);
    expect(
      verify(
        'sha256',
        r.description,
        fresh.publicKey,
        Buffer.from(d.descriptionSignature, 'base64'),
      ),
    ).toBe(true);
  });
});
