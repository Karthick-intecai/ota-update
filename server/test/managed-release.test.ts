import { createPublicKey, randomUUID, verify } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { HttpKeySafe, transitKeyName, type KeySafe } from '../src/keys/key-safe';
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
let B: ReleaseOrg;

interface Key {
  id: string;
  keyId: string;
  publicKey: string;
}
interface Details {
  status: string;
  keyId: string;
  descriptionSignature: string;
  rollbackSignature: string;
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
  B = await flow.makeReleaseOrg('bravo');
});

const managed = { keyId: 'managed', unsigned: true } as const;
const code = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;
const managedKey = async (org: ReleaseOrg) =>
  (
    (await (
      await request(t, `${org.appUrl}/keys`, { cookie: org.members.viewer.cookie })
    ).json()) as Key[]
  ).find((k) => k.keyId === 'managed')!;
const details = async (id: string) =>
  (await (
    await request(t, `${A.appUrl}/releases/${id}`, { cookie: A.members.viewer.cookie })
  ).json()) as Details;

describe('releases signed by the key safe', () => {
  test('a commit without signatures on a managed key is signed by the key safe', async () => {
    const r = await flow.publish(A, managed);
    const key = await managedKey(A);
    const d = await details(r.id);
    expect(d).toMatchObject({ status: 'committed', keyId: 'managed' });
    const pub = createPublicKey(key.publicKey);
    expect(verify(null, r.description, pub, Buffer.from(d.descriptionSignature, 'base64'))).toBe(
      true,
    );
    expect(verify(null, r.rollback, pub, Buffer.from(d.rollbackSignature, 'base64'))).toBe(true);
    const [row] = await auditRows(A.id, 'release.created');
    expect(row).toMatchObject({ changes: { custody: { to: 'managed' } } });
  });

  test('an Expo app on its managed key gets RSA signatures', async () => {
    const ex = await flow.makeExpoApp(A);
    const r = await flow.publish(ex, managed);
    const key = await managedKey(ex);
    const d = (await (
      await request(t, `${ex.appUrl}/releases/${r.id}`, { cookie: A.members.viewer.cookie })
    ).json()) as Details;
    expect(
      verify('sha256', r.description, key.publicKey, Buffer.from(d.descriptionSignature, 'base64')),
    ).toBe(true);
  });

  test('signatures sent for a managed key are refused', async () => {
    const r = await flow.publish(A, { keyId: 'managed', expectCommit: 422 });
    expect(await code(r.commit)).toBe('signature_not_expected');
    expect((await details(r.id)).status).toBe('draft');
  });

  test('a customer key still needs its signatures', async () => {
    const r = await flow.publish(A, { unsigned: true, expectCommit: 422 });
    expect(await code(r.commit)).toBe('validation_failed');
  });

  test('a retired managed key is refused', async () => {
    const key = await managedKey(A);
    const retired = await request(t, `${A.appUrl}/keys/${key.id}/retire`, {
      cookie: A.members.owner.cookie,
      body: {},
    });
    expect(retired.status).toBe(200);
    const r = await flow.publish(A, { ...managed, expectCommit: 422 });
    expect(await code(r.commit)).toBe('key_not_active');
  });

  test('key safe down: 503 and the release stays a draft', async () => {
    const r = await releaseFlow(down).publish(A, { ...managed, expectCommit: 503 });
    expect(await code(r.commit)).toBe('key_safe_unavailable');
    expect((await details(r.id)).status).toBe('draft');
  });

  test('a key safe answer that does not verify with the recorded key is refused; the draft stays', async () => {
    const real = new HttpKeySafe({
      url: keySafeEnv().OTA_KEY_SAFE_URL!,
      token: keySafeEnv().OTA_KEY_SAFE_TOKEN!,
    });
    const other = transitKeyName(randomUUID(), 'other');
    await real.createKey(other, 'ed25519');
    // Like a key safe restored with different keys under the same names.
    const liar: KeySafe = {
      createKey: (n, ty) => real.createKey(n, ty),
      publicKeyPem: (n) => real.publicKeyPem(n),
      sign: (_n, bytes, ty) => real.sign(other, bytes, ty),
    };
    const lying = await startTestApp(keySafeEnv(), { keySafe: liar });
    try {
      const r = await releaseFlow(lying).publish(A, { ...managed, expectCommit: 500 });
      expect(await code(r.commit)).toBe('key_safe_error');
      expect((await details(r.id)).status).toBe('draft');
    } finally {
      await lying.close();
    }
  });

  test("organization B can't commit organization A's draft with A's key", async () => {
    const r = await flow.publish(A, { ...managed, commitAs: B.members.owner, expectCommit: 404 });
    expect((await details(r.id)).status).toBe('draft');
  });

  test('committing again with the same bytes returns the release', async () => {
    const r = await flow.publish(A, managed);
    const again = await request(t, `${A.appUrl}/releases/${r.id}/commit`, {
      cookie: A.members.developer.cookie,
      body: {
        keyId: 'managed',
        description: r.description.toString('base64'),
        rollback: r.rollback.toString('base64'),
      },
    });
    expect(again.status).toBe(200);
  });
});
