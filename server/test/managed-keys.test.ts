import { createPublicKey } from 'node:crypto';
import forge from 'node-forge';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs, resetDb } from './helpers/db';
import { keySafeEnv } from './helpers/env';
import { auditRows } from './helpers/fixtures';
import { releaseFlow, type ReleaseOrg } from './helpers/release-flow';
import { request } from './helpers/users';

let t: TestApp;
let down: TestApp;
let flow: ReturnType<typeof releaseFlow>;
let A: ReleaseOrg;

interface Key {
  id: string;
  keyId: string;
  algorithm: string;
  status: string;
  custody: string;
  publicKey: string;
  certificate: string | null;
}

beforeAll(async () => {
  t = await startTestApp(keySafeEnv());
  down = await startTestApp({ OTA_KEY_SAFE_URL: 'http://127.0.0.1:1', OTA_KEY_SAFE_TOKEN: 'x' });
  flow = releaseFlow(t);
});

afterAll(async () => {
  await t?.close();
  await down?.close();
  await closeDbs();
});

beforeEach(async () => {
  await resetDb();
  A = await flow.makeReleaseOrg('acme');
});

const spki = (pem: string) =>
  createPublicKey(pem).export({ type: 'spki', format: 'der' }).toString('base64');
const keysOf = async (appUrl: string, cookie = A.members.viewer.cookie) =>
  (await (await request(t, `${appUrl}/keys`, { cookie })).json()) as Key[];
const createApp = (app: TestApp, slug: string, framework: 'expo' | 'react-native') =>
  request(app, `/v1/orgs/acme/projects/shop/apps`, {
    cookie: A.members.owner.cookie,
    body: { name: slug, slug, framework, platforms: ['android'] },
  });

describe('managed keys', () => {
  test('a new React Native app gets managed Ed25519 key managed, no certificate', async () => {
    expect((await createApp(t, 'rn2', 'react-native')).status).toBe(201);
    const keys = await keysOf('/v1/orgs/acme/projects/shop/apps/rn2');
    expect(keys).toEqual([
      expect.objectContaining({
        keyId: 'managed',
        algorithm: 'ed25519',
        status: 'active',
        custody: 'managed',
        certificate: null,
      }),
    ]);
    expect(createPublicKey(keys[0]!.publicKey).asymmetricKeyType).toBe('ed25519');
  });

  test('a new Expo app gets an RSA key and a code-signing certificate for it', async () => {
    expect((await createApp(t, 'ex2', 'expo')).status).toBe(201);
    const [key] = await keysOf('/v1/orgs/acme/projects/shop/apps/ex2');
    expect(key).toMatchObject({
      keyId: 'managed',
      algorithm: 'rsa-v1_5-sha256',
      custody: 'managed',
    });
    const cert = forge.pki.certificateFromPem(key!.certificate!);
    // Self-signed by the key-safe key, valid now, for code signing (what expo-updates checks).
    expect(cert.verify(cert)).toBe(true);
    const now = new Date();
    expect(cert.validity.notBefore <= now && now < cert.validity.notAfter).toBe(true);
    expect((cert.getExtension('extKeyUsage') as { codeSigning?: boolean }).codeSigning).toBe(true);
    expect(cert.subject.getField('CN').value).toBe('ex2 OTA signing (managed)');
    expect(spki(forge.pki.publicKeyToPem(cert.publicKey))).toBe(spki(key!.publicKey));
  });

  test('customer keys say so', async () => {
    const keys = await keysOf(A.appUrl);
    expect(keys.find((k) => k.keyId === 'main')).toMatchObject({
      custody: 'customer',
      certificate: null,
    });
  });

  test('an admin adds a managed key k2; a developer may not', async () => {
    const body = { keyId: 'k2', custody: 'managed' };
    const dev = await request(t, `${A.appUrl}/keys`, { cookie: A.members.developer.cookie, body });
    expect(dev.status).toBe(403);
    const res = await request(t, `${A.appUrl}/keys`, { cookie: A.members.admin.cookie, body });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      keyId: 'k2',
      algorithm: 'ed25519',
      custody: 'managed',
    });
    expect(await auditRows(A.id, 'key.created')).toHaveLength(1);
    // A public key with custody managed is refused.
    const both = await request(t, `${A.appUrl}/keys`, {
      cookie: A.members.admin.cookie,
      body: { keyId: 'k3', custody: 'managed', publicKey: A.key.publicKeyPem },
    });
    expect(both.status).toBe(422);
  });

  test('key safe down: creating an app is 503 and leaves no app', async () => {
    const res = await createApp(down, 'nope', 'expo');
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'key_safe_unavailable',
    );
    const get = await request(t, '/v1/orgs/acme/projects/shop/apps/nope', {
      cookie: A.members.owner.cookie,
    });
    expect(get.status).toBe(404);
  });

  test('no key safe configured: a managed key is 422 managed_signing_unavailable, naming --own-key', async () => {
    const plain = await startTestApp();
    try {
      const res = await request(plain, `${A.appUrl}/keys`, {
        cookie: A.members.admin.cookie,
        body: { keyId: 'k2', custody: 'managed' },
      });
      expect(res.status).toBe(422);
      const body = (await res.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe('managed_signing_unavailable');
      expect(body.error.message).toMatch(/--own-key/);
    } finally {
      await plain.close();
    }
  });

  test('a managed key ID must end in a letter, digit or underscore (OpenBao key names)', async () => {
    for (const keyId of ['v2-', 'k.']) {
      const res = await request(t, `${A.appUrl}/keys`, {
        cookie: A.members.admin.cookie,
        body: { keyId, custody: 'managed' },
      });
      expect(res.status, keyId).toBe(422);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'validation_failed',
      );
    }
  });

  test('no key safe configured: apps are created without a managed key', async () => {
    const plain = await startTestApp();
    try {
      expect((await createApp(plain, 'rn3', 'react-native')).status).toBe(201);
      expect(await keysOf('/v1/orgs/acme/projects/shop/apps/rn3')).toEqual([]);
    } finally {
      await plain.close();
    }
  });
});
