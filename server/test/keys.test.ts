import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { ApiError } from '../src/http/api-error';
import { parsePublicKey } from '../src/keys/parse-public-key';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs, ownerDb, resetDb } from './helpers/db';
import {
  addMember,
  ageSessions,
  auditRows,
  bearer,
  makeOrg,
  makePat,
  makeUser,
} from './helpers/fixtures';
import { ed25519, rsa1024, rsa2048, selfSignedRsaCertificate } from './fixtures/keys';
import { request } from './helpers/users';

let t: TestApp;

beforeAll(async () => {
  t = await startTestApp();
});

afterAll(async () => {
  await t?.close();
  await closeDbs();
});

interface Member {
  userId: string;
  cookie: string;
}

let orgId: string;
let owner: Member;
let admin: Member;
let developer: Member;

const ORG = '/v1/orgs/acme';
const PROJECT = `${ORG}/projects/shop`;
const KEYS = `${PROJECT}/apps/customer/keys`;

/** Organization `acme` with project `shop` and app `customer`, and an admin and a developer. */
beforeEach(async () => {
  await resetDb();
  owner = await makeUser(t, 'owner@acme.com');
  admin = await makeUser(t, 'admin@acme.com');
  developer = await makeUser(t, 'dev@acme.com');
  orgId = await makeOrg(owner.userId, 'acme');
  await addMember(orgId, admin.userId, 'admin');
  await addMember(orgId, developer.userId, 'developer');
  const project = await request(t, `${ORG}/projects`, {
    cookie: owner.cookie,
    body: { name: 'Shop', slug: 'shop' },
  });
  expect(project.status).toBe(201);
  const app = await request(t, `${PROJECT}/apps`, {
    cookie: owner.cookie,
    body: { name: 'Customer', slug: 'customer', framework: 'expo', platforms: ['ios'] },
  });
  expect(app.status).toBe(201);
});

const register = (
  body: Record<string, unknown>,
  who: { cookie?: string; headers?: Record<string, string> } = admin,
) => request(t, KEYS, { ...who, body });

const errorOf = async (res: Response) =>
  ((await res.json()) as { error: { code: string; message: string } }).error;

/** Every `app_keys` row and every audit `changes`, as text, read as the schema owner. */
async function storedText(): Promise<string> {
  const keys = await ownerDb().execute(sql`select row_to_json(k)::text as t from app_keys k`);
  const changes = await ownerDb().execute(
    sql`select coalesce(changes::text, '') as t from audit_events`,
  );
  return [...keys.rows, ...changes.rows].map((r) => (r as { t: string }).t).join('\n');
}

const keyCount = async () =>
  Number(
    (
      (await ownerDb().execute(sql`select count(*)::int as n from app_keys`)).rows[0] as {
        n: number;
      }
    ).n,
  );

describe('registering keys', () => {
  test('an Ed25519 public PEM is 201 with keyId main; it is listed and audited', async () => {
    const res = await register({ algorithm: 'ed25519', publicKey: ed25519().publicPem });
    expect(res.status).toBe(201);
    const view = (await res.json()) as { id: string };
    expect(view).toEqual({
      id: expect.stringMatching(/^key_[a-z2-7]{26}$/),
      algorithm: 'ed25519',
      keyId: 'main',
      status: 'active',
      custody: 'customer',
    });

    const list = await request(t, KEYS, { cookie: developer.cookie });
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual([
      {
        ...view,
        publicKey: ed25519().publicPem,
        certificate: null,
        serial: null,
        certified: false,
        certificateNotAfter: null,
        createdAt: expect.any(String),
        retiredAt: null,
      },
    ]);

    const [row] = await auditRows(orgId, 'key.registered');
    expect(row).toMatchObject({
      targetType: 'key',
      targetId: view.id,
      changes: { algorithm: { to: 'ed25519' }, keyId: { to: 'main' } },
    });
  });

  test('an RSA-2048 public PEM is 201 and stored as normalized SPKI', async () => {
    // A PKCS#1 `RSA PUBLIC KEY` is accepted and stored as SPKI `PUBLIC KEY`.
    const pkcs1 = rsa2048().publicKey.export({ type: 'pkcs1', format: 'pem' }) as string;
    const res = await register({ algorithm: 'rsa-v1_5-sha256', keyId: 'expo', publicKey: pkcs1 });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ algorithm: 'rsa-v1_5-sha256', keyId: 'expo' });
    const [key] = (await (await request(t, KEYS, { cookie: admin.cookie })).json()) as {
      publicKey: string;
    }[];
    expect(key!.publicKey).toBe(rsa2048().publicPem);
  });

  test('an RSA certificate is 201 and stored as given', async () => {
    const cert = selfSignedRsaCertificate(rsa2048());
    const res = await register({ algorithm: 'rsa-v1_5-sha256', publicKey: cert });
    expect(res.status).toBe(201);
    const [key] = (await (await request(t, KEYS, { cookie: admin.cookie })).json()) as {
      publicKey: string;
    }[];
    expect(key!.publicKey).toBe(cert);
  });

  test('a certificate with anything before or after it is 422 invalid_key and not stored', async () => {
    const cert = selfSignedRsaCertificate(rsa2048());
    const cases = [
      cert + 'hello world junk\n',
      cert + ed25519().publicPem,
      cert + selfSignedRsaCertificate(rsa2048()),
      'junk before\n' + cert,
    ];
    for (const publicKey of cases) {
      const res = await register({ algorithm: 'rsa-v1_5-sha256', publicKey });
      expect(res.status, `case ${cases.indexOf(publicKey)}`).toBe(422);
      expect((await errorOf(res)).code).toBe('invalid_key');
    }
    expect(await keyCount()).toBe(0);
  });

  test('an RSA-1024 key or certificate is 422 rsa_too_small', async () => {
    for (const publicKey of [rsa1024().publicPem, selfSignedRsaCertificate(rsa1024())]) {
      const res = await register({ algorithm: 'rsa-v1_5-sha256', publicKey });
      expect(res.status).toBe(422);
      expect((await errorOf(res)).code).toBe('rsa_too_small');
    }
    expect(await keyCount()).toBe(0);
  });

  test('a key of the other algorithm is 422 wrong_algorithm', async () => {
    const cases = [
      { algorithm: 'rsa-v1_5-sha256', publicKey: ed25519().publicPem },
      { algorithm: 'ed25519', publicKey: rsa2048().publicPem },
    ];
    for (const body of cases) {
      const res = await register(body);
      expect(res.status).toBe(422);
      expect((await errorOf(res)).code).toBe('wrong_algorithm');
    }
  });

  test('garbage is 422 invalid_key', async () => {
    const cases = [
      'not a key',
      '-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n',
      // Certificates are only for RSA (Expo).
      selfSignedRsaCertificate(rsa2048()),
    ];
    for (const publicKey of cases) {
      const res = await register({ algorithm: 'ed25519', publicKey });
      expect(res.status).toBe(422);
      expect((await errorOf(res)).code).toBe('invalid_key');
    }
  });

  test('a duplicate keyId in the app is 409, also against a retired key', async () => {
    const first = await register({ algorithm: 'ed25519', publicKey: ed25519().publicPem });
    expect(first.status).toBe(201);
    const again = await register({
      algorithm: 'rsa-v1_5-sha256',
      keyId: 'main',
      publicKey: rsa2048().publicPem,
    });
    expect(again.status).toBe(409);
    expect((await errorOf(again)).code).toBe('conflict');

    const { id } = (await first.json()) as { id: string };
    expect(
      (await request(t, `${KEYS}/${id}/retire`, { cookie: admin.cookie, method: 'POST' })).status,
    ).toBe(200);
    const afterRetire = await register({ algorithm: 'ed25519', publicKey: ed25519().publicPem });
    expect(afterRetire.status).toBe(409);
  });

  test('a keyId that is not 1–64 letters, digits, dots, hyphens or underscores is 422', async () => {
    for (const keyId of ['', 'has space', '-lead', 'x'.repeat(65)]) {
      const res = await register({ algorithm: 'ed25519', keyId, publicKey: ed25519().publicPem });
      expect(res.status).toBe(422);
      expect((await errorOf(res)).code).toBe('validation_failed');
    }
  });
});

describe('private keys', () => {
  test('an Ed25519 private PEM is 422 private_key_rejected, audited, and stored nowhere', async () => {
    const { privatePem } = ed25519();
    const res = await register({ algorithm: 'ed25519', keyId: 'leak', publicKey: privatePem });
    expect(res.status).toBe(422);
    const error = await errorOf(res);
    expect(error.code).toBe('private_key_rejected');
    expect(JSON.stringify(error)).not.toContain('PRIVATE');

    expect(await keyCount()).toBe(0);
    const [row] = await auditRows(orgId, 'key.private_key_rejected');
    expect(row).toMatchObject({
      targetType: 'app',
      targetId: expect.stringMatching(/^app_/),
      changes: { algorithm: { to: 'ed25519' }, keyId: { to: 'leak' } },
    });

    const body = privatePem.split('\n')[1]!;
    const stored = await storedText();
    expect(stored).not.toContain(body);
    expect(stored).not.toContain('PRIVATE KEY');
  });

  test('every private form is rejected: RSA PKCS#1 and PKCS#8, encrypted, bare DER, OpenSSH', async () => {
    const forms = [
      { algorithm: 'rsa-v1_5-sha256', key: rsa2048().privatePem },
      {
        algorithm: 'rsa-v1_5-sha256',
        key: rsa2048().privateKey.export({ type: 'pkcs1', format: 'pem' }) as string,
      },
      { algorithm: 'ed25519', key: ed25519().encryptedPrivatePem },
      { algorithm: 'ed25519', key: ed25519().privateDerBase64 },
      {
        algorithm: 'ed25519',
        key: '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----\n',
      },
      // A certificate with its private key pasted after it.
      {
        algorithm: 'rsa-v1_5-sha256',
        key: selfSignedRsaCertificate(rsa2048()) + rsa2048().privatePem,
      },
    ];
    for (const form of forms) {
      const { algorithm, key } = form;
      const res = await register({ algorithm, publicKey: key });
      expect(res.status, `form ${forms.indexOf(form)}`).toBe(422);
      expect((await errorOf(res)).code).toBe('private_key_rejected');
    }
    expect(await keyCount()).toBe(0);
    expect(await auditRows(orgId, 'key.private_key_rejected')).toHaveLength(forms.length);
  });
});

describe('retiring keys', () => {
  test('retire sets status retired, is audited, and a second retire is 409', async () => {
    const created = await register({ algorithm: 'ed25519', publicKey: ed25519().publicPem });
    const { id } = (await created.json()) as { id: string };

    const res = await request(t, `${KEYS}/${id}/retire`, { cookie: admin.cookie, method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id,
      algorithm: 'ed25519',
      keyId: 'main',
      status: 'retired',
      custody: 'customer',
    });

    const [listed] = (await (await request(t, KEYS, { cookie: developer.cookie })).json()) as {
      status: string;
      retiredAt: string | null;
    }[];
    expect(listed).toMatchObject({ status: 'retired', retiredAt: expect.any(String) });

    const [row] = await auditRows(orgId, 'key.retired');
    expect(row).toMatchObject({
      targetType: 'key',
      targetId: id,
      changes: { status: { from: 'active', to: 'retired' } },
    });

    const again = await request(t, `${KEYS}/${id}/retire`, {
      cookie: admin.cookie,
      method: 'POST',
    });
    expect(again.status).toBe(409);
  });

  test('an unknown key is 404', async () => {
    const res = await request(t, `${KEYS}/key_aaaaaaaaaaaaaaaaaaaaaaaaaa/retire`, {
      cookie: admin.cookie,
      method: 'POST',
    });
    expect(res.status).toBe(404);
  });
});

describe('who may manage keys', () => {
  test('a developer is 403 for register and retire', async () => {
    const res = await register({ algorithm: 'ed25519', publicKey: ed25519().publicPem }, developer);
    expect(res.status).toBe(403);
    expect((await errorOf(res)).code).toBe('forbidden');

    const { id } = (await (
      await register({ algorithm: 'ed25519', publicKey: ed25519().publicPem })
    ).json()) as { id: string };
    const retire = await request(t, `${KEYS}/${id}/retire`, {
      cookie: developer.cookie,
      method: 'POST',
    });
    expect(retire.status).toBe(403);
  });

  test('an admin with a personal token is 201', async () => {
    const res = await register(
      { algorithm: 'ed25519', publicKey: ed25519().publicPem },
      { headers: bearer(await makePat(admin.userId)) },
    );
    expect(res.status).toBe(201);
  });

  test('an admin session older than 15 minutes is 403 reauth_required', async () => {
    await ageSessions(admin.userId, 16);
    const res = await register({ algorithm: 'ed25519', publicKey: ed25519().publicPem });
    expect(res.status).toBe(403);
    expect((await errorOf(res)).code).toBe('reauth_required');
    expect(await keyCount()).toBe(0);
  });

  test('another organization’s app is 404', async () => {
    const stranger = await makeUser(t, 'stranger@other.com');
    await makeOrg(stranger.userId, 'other');
    const res = await register({ algorithm: 'ed25519', publicKey: ed25519().publicPem }, stranger);
    expect(res.status).toBe(404);
  });
});

describe('parsePublicKey', () => {
  const codeOf = (pem: string, algorithm: 'ed25519' | 'rsa-v1_5-sha256') => {
    try {
      parsePublicKey(pem, algorithm);
    } catch (err) {
      if (err instanceof ApiError) return `${err.status} ${err.code}`;
      throw err;
    }
    return 'ok';
  };

  test('returns the normalized SPKI PEM', () => {
    expect(parsePublicKey(`\n  ${ed25519().publicPem}  \n`, 'ed25519')).toEqual({
      pem: ed25519().publicPem,
    });
  });

  test('a certificate is returned as its single block, trimmed', () => {
    const cert = selfSignedRsaCertificate(rsa2048());
    expect(parsePublicKey(`\n  ${cert}\n\n`, 'rsa-v1_5-sha256')).toEqual({ pem: cert });
  });

  test('input over 16 KB is 422 before parsing', () => {
    const big = ed25519().publicPem + ' '.repeat(16 * 1024);
    expect(codeOf(big, 'ed25519')).toBe('422 invalid_key');
  });

  test('an Ed25519 private key sent as RSA is still private_key_rejected', () => {
    expect(codeOf(ed25519().privatePem, 'rsa-v1_5-sha256')).toBe('422 private_key_rejected');
  });
});
