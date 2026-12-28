import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs, resetDb } from './helpers/db';
import {
  addMember,
  ageSessions,
  auditRows,
  bearer,
  makeOrg,
  makePat,
  makeUser,
} from './helpers/fixtures';
import { checkMessage, edSign, makeRecoverySet, type TestRecoverySet } from './helpers/recovery';
import { request } from './helpers/users';

let t: TestApp;
let owner: { userId: string; cookie: string };
let admin: { userId: string; cookie: string };
let developer: { userId: string; cookie: string };
let orgId: string;
let set: TestRecoverySet;

beforeAll(async () => {
  t = await startTestApp();
});

afterAll(async () => {
  await t?.close();
  await closeDbs();
});

beforeEach(async () => {
  await resetDb();
  owner = await makeUser(t, 'owner@acme.com');
  admin = await makeUser(t, 'admin@acme.com');
  developer = await makeUser(t, 'dev@acme.com');
  orgId = await makeOrg(owner.userId, 'acme');
  await addMember(orgId, admin.userId, 'admin');
  await addMember(orgId, developer.userId, 'developer');
  set = makeRecoverySet();
});

const URL_ = '/v1/orgs/acme/recovery';
const json = async (res: Response) =>
  (await res.json()) as { error?: { code: string; message: string }; [k: string]: unknown };

interface SetView {
  holders: {
    holder: number;
    ed25519PublicKey: string;
    certificate: string;
    lastCheckedAt: string | null;
  }[];
  previousHolders: { holder: number; ed25519PublicKey: string }[];
}

const register = (cookie = owner.cookie, body: object = set.body) =>
  request(t, URL_, { cookie, body });

async function prove(holder: 1 | 2, opts: { sign?: (nonce: string) => string } = {}) {
  const c = await request(t, `${URL_}/challenge`, { cookie: admin.cookie, body: { holder } });
  expect(c.status).toBe(200);
  const { nonce } = (await c.json()) as { nonce: string; expiresAt: string };
  const h = set.holders[holder - 1]!;
  const signature = opts.sign
    ? opts.sign(nonce)
    : edSign(h.edPrivate, checkMessage('acme', holder, nonce));
  return {
    nonce,
    res: await request(t, `${URL_}/check`, {
      cookie: admin.cookie,
      body: { holder, nonce, signature },
    }),
  };
}

describe('recovery set', () => {
  test('owner registers both holders; GET shows public halves only', async () => {
    const res = await register();
    expect(res.status).toBe(201);
    const view = (await (await request(t, URL_, { cookie: developer.cookie })).json()) as SetView;
    expect(view.holders.map((h) => h.holder)).toEqual([1, 2]);
    expect(view.holders[0]).toMatchObject({
      ed25519PublicKey: set.holders[0].ed25519PublicKey,
      certificate: set.holders[0].certificate,
      lastCheckedAt: null,
    });
    expect(JSON.stringify(view)).not.toMatch(/PRIVATE KEY/);
    expect(await auditRows(orgId, 'recovery.registered')).toHaveLength(1);
  });

  test('no set yet → 404 no_recovery_set', async () => {
    const res = await request(t, URL_, { cookie: owner.cookie });
    expect(res.status).toBe(404);
    expect((await json(res)).error?.code).toBe('no_recovery_set');
  });

  test('an admin cannot register a set', async () => {
    expect((await register(admin.cookie)).status).toBe(403);
  });

  test('a stale owner session must sign in again', async () => {
    await ageSessions(owner.userId, 30);
    const res = await register();
    expect(res.status).toBe(403);
    expect((await json(res)).error?.code).toBe('reauth_required');
  });

  test('the owner can register from the CLI with a personal token', async () => {
    const pat = await makePat(owner.userId);
    const res = await request(t, URL_, { headers: bearer(pat), body: set.body });
    expect(res.status).toBe(201);
  });

  test('a second set is 409 recovery_exists; replace: true retires the old one', async () => {
    await register();
    const again = makeRecoverySet();
    const res = await register(owner.cookie, again.body);
    expect(res.status).toBe(409);
    expect((await json(res)).error?.code).toBe('recovery_exists');
    expect((await register(owner.cookie, { ...again.body, replace: true })).status).toBe(201);
    const view = (await (await request(t, URL_, { cookie: owner.cookie })).json()) as SetView;
    expect(view.holders[0]!.ed25519PublicKey).toBe(again.holders[0].ed25519PublicKey);
    expect(view.holders).toHaveLength(2);
  });

  test('after a replace, previousHolders lists the replaced set (public keys only); a first set has none', async () => {
    await register();
    let view = (await (await request(t, URL_, { cookie: owner.cookie })).json()) as SetView;
    expect(view.previousHolders).toEqual([]);
    const again = makeRecoverySet();
    await register(owner.cookie, { ...again.body, replace: true });
    view = (await (await request(t, URL_, { cookie: owner.cookie })).json()) as SetView;
    expect(view.previousHolders).toEqual([
      { holder: 1, ed25519PublicKey: set.holders[0].ed25519PublicKey },
      { holder: 2, ed25519PublicKey: set.holders[1].ed25519PublicKey },
    ]);
    // A second replace: only the set just replaced is "previous".
    const third = makeRecoverySet();
    await register(owner.cookie, { ...third.body, replace: true });
    view = (await (await request(t, URL_, { cookie: owner.cookie })).json()) as SetView;
    expect(view.previousHolders.map((h) => h.ed25519PublicKey)).toEqual(
      again.holders.map((h) => h.ed25519PublicKey),
    );
  });

  test('holder 2 not issued by holder 1 is refused', async () => {
    const other = makeRecoverySet('other');
    const body = { holders: [set.body.holders[0], other.body.holders[1]] };
    const res = await register(owner.cookie, body);
    expect(res.status).toBe(422);
  });

  test('both holders with the same Ed25519 key is refused', async () => {
    const body = {
      holders: [
        set.body.holders[0],
        { ...set.body.holders[1], ed25519PublicKey: set.body.holders[0]!.ed25519PublicKey },
      ],
    };
    expect((await register(owner.cookie, body)).status).toBe(422);
  });

  test('a private key in the body is refused', async () => {
    const body = {
      holders: [
        {
          ...set.body.holders[0],
          certificate: '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----',
        },
        set.body.holders[1],
      ],
    };
    expect((await register(owner.cookie, body)).status).toBe(422);
  });

  test('a holder proves possession: lastCheckedAt is set', async () => {
    await register();
    const { res } = await prove(2);
    expect(res.status).toBe(200);
    const view = (await (await request(t, URL_, { cookie: owner.cookie })).json()) as SetView;
    expect(view.holders[1]!.lastCheckedAt).not.toBeNull();
    expect(view.holders[0]!.lastCheckedAt).toBeNull();
  });

  test('a wrong signature is 422 recovery_check_failed', async () => {
    await register();
    const { res } = await prove(1, {
      sign: (nonce) => edSign(set.holders[1].edPrivate, checkMessage('acme', 1, nonce)),
    });
    expect(res.status).toBe(422);
    expect((await json(res)).error?.code).toBe('recovery_check_failed');
  });

  test('a nonce works once', async () => {
    await register();
    const { nonce, res } = await prove(1);
    expect(res.status).toBe(200);
    const again = await request(t, `${URL_}/check`, {
      cookie: admin.cookie,
      body: {
        holder: 1,
        nonce,
        signature: edSign(set.holders[0].edPrivate, checkMessage('acme', 1, nonce)),
      },
    });
    expect(again.status).toBe(422);
    expect((await json(again)).error?.code).toBe('recovery_check_failed');
  });

  test('a developer cannot ask for a challenge', async () => {
    await register();
    const res = await request(t, `${URL_}/challenge`, {
      cookie: developer.cookie,
      body: { holder: 1 },
    });
    expect(res.status).toBe(403);
  });

  test("another organization's members cannot see the set", async () => {
    await register();
    const stranger = await makeUser(t, 'x@other.com');
    await makeOrg(stranger.userId, 'other');
    const res = await request(t, URL_, { cookie: stranger.cookie });
    expect([403, 404]).toContain(res.status);
  });
});
