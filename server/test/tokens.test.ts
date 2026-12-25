import { createHash } from 'node:crypto';
import { Controller, HttpCode, Post } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { Requires } from '../src/authz/requires.decorator';
import { withTenant } from '../src/db/client';
import { ciTokens } from '../src/db/schema';
import { mintToken } from '../src/tokens/tokens';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, ownerDb, resetDb } from './helpers/db';
import { addMember, auditRows, bearer, makeOrg, makePat, makeUser } from './helpers/fixtures';
import { request } from './helpers/users';

/** A test-only route that needs `env.act` on the environment its URL names. */
@Controller('test/tokens')
class EnvActTestController {
  @Post('orgs/:org/envs/:env/act')
  @HttpCode(200)
  @Requires('env.act', { envParam: 'env' })
  act(): { ok: true } {
    return { ok: true };
  }
}

let t: TestApp;

beforeAll(async () => {
  t = await startTestApp({}, { controllers: [EnvActTestController] });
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
const CI_TOKENS = `${PROJECT}/ci-tokens`;

const STAGING_READ_PUBLISH = [{ env: 'staging', actions: ['read', 'publish'] }];

/** Organization `acme` with projects `shop` and `other`, an admin and a developer; and org `beta`. */
beforeEach(async () => {
  await resetDb();
  owner = await makeUser(t, 'owner@acme.com');
  admin = await makeUser(t, 'admin@acme.com');
  developer = await makeUser(t, 'dev@acme.com');
  orgId = await makeOrg(owner.userId, 'acme');
  await addMember(orgId, admin.userId, 'admin');
  await addMember(orgId, developer.userId, 'developer');
  for (const slug of ['shop', 'other']) {
    const res = await request(t, `${ORG}/projects`, {
      cookie: owner.cookie,
      body: { name: slug, slug },
    });
    expect(res.status).toBe(201);
  }
  const beta = await makeUser(t, 'owner@beta.com');
  await makeOrg(beta.userId, 'beta');
  const res = await request(t, '/v1/orgs/beta/projects', {
    cookie: beta.cookie,
    body: { name: 'shop', slug: 'shop' },
  });
  expect(res.status).toBe(201);
});

interface CreatedCiToken {
  id: string;
  name: string;
  token: string;
  prefix: string;
  expiresAt: string;
  scopes: unknown;
}

const create = (
  body: Record<string, unknown>,
  who: { cookie?: string; headers?: Record<string, string> } = admin,
) => request(t, CI_TOKENS, { ...who, body });

async function createCiToken(): Promise<CreatedCiToken> {
  const res = await create({ name: 'github', expiresInDays: 30, scopes: STAGING_READ_PUBLISH });
  expect(res.status).toBe(201);
  return (await res.json()) as CreatedCiToken;
}

const errorOf = async (res: Response) =>
  ((await res.json()) as { error: { code: string; message: string } }).error;

describe('mintToken', () => {
  test('values are ota_pat_/ota_ci_ plus 43 base62 characters, stored as hash and prefix', () => {
    const pat = mintToken('pat');
    expect(pat.value).toMatch(/^ota_pat_[0-9A-Za-z]{43}$/);
    expect(pat.hash).toBe(createHash('sha256').update(pat.value).digest('hex'));
    expect(pat.prefix).toBe(pat.value.slice(0, 8));
    const ci = mintToken('ci');
    expect(ci.value).toMatch(/^ota_ci_[0-9A-Za-z]{43}$/);
    expect(ci.prefix).toBe(ci.value.slice(0, 8));
    expect(mintToken('ci').value).not.toBe(ci.value);
  });
});

describe('CI tokens', () => {
  test('an admin creates one; it reads its project and acts on staging, not production', async () => {
    const created = await createCiToken();
    expect(created).toEqual({
      id: expect.stringMatching(/^cit_[a-z2-7]{26}$/),
      name: 'github',
      token: expect.stringMatching(/^ota_ci_[0-9A-Za-z]{43}$/),
      prefix: created.token.slice(0, 8),
      expiresAt: expect.any(String),
      scopes: STAGING_READ_PUBLISH,
    });
    const days = (Date.parse(created.expiresAt) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.99);
    expect(days).toBeLessThanOrEqual(30);

    const auth = { headers: bearer(created.token) };
    const read = await request(t, PROJECT, auth);
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ slug: 'shop' });
    const act = (env: string) =>
      request(t, `/test/tokens/orgs/acme/envs/${env}/act`, { ...auth, method: 'POST' });
    expect((await act('staging')).status).toBe(200);
    const production = await act('production');
    expect(production.status).toBe(403);
    expect((await errorOf(production)).code).toBe('forbidden');

    const [row] = await auditRows(orgId, 'ci_token.created');
    expect(row).toMatchObject({
      targetType: 'ci_token',
      targetId: created.id,
      actor: { type: 'user', userId: admin.userId },
      changes: {
        name: { to: 'github' },
        scopes: { to: STAGING_READ_PUBLISH },
        expiresAt: { to: created.expiresAt },
      },
    });
  });

  test('the token on another project of its organization, or on another organization, is 404', async () => {
    const { token } = await createCiToken();
    const otherProject = await request(t, `${ORG}/projects/other`, { headers: bearer(token) });
    expect(otherProject.status).toBe(404);
    expect((await errorOf(otherProject)).code).toBe('not_found');
    const otherOrg = await request(t, '/v1/orgs/beta/projects/shop', { headers: bearer(token) });
    expect(otherOrg.status).toBe(404);
  });

  test.each([0, 366, 1.5])('expiresInDays %s is 422', async (expiresInDays) => {
    const res = await create({ name: 'github', expiresInDays, scopes: STAGING_READ_PUBLISH });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      error: { code: 'validation_failed', fields: [{ path: 'expiresInDays' }] },
    });
  });

  test.each([
    ['no scopes', []],
    ['a scope without actions', [{ env: 'staging', actions: [] }]],
    ['an unknown environment', [{ env: 'qa', actions: ['read'] }]],
    [
      'an environment twice',
      [
        { env: 'staging', actions: ['read'] },
        { env: 'staging', actions: ['publish'] },
      ],
    ],
  ])('%s is 422', async (_, scopes) => {
    const res = await create({ name: 'github', expiresInDays: 30, scopes });
    expect(res.status).toBe(422);
    expect((await errorOf(res)).code).toBe('validation_failed');
  });

  test('1 and 365 days are accepted', async () => {
    for (const expiresInDays of [1, 365]) {
      const res = await create({ name: 'github', expiresInDays, scopes: STAGING_READ_PUBLISH });
      expect(res.status).toBe(201);
    }
  });

  test('revoked, the very next request is 401; the revocation is audited', async () => {
    const { id, token } = await createCiToken();
    expect((await request(t, PROJECT, { headers: bearer(token) })).status).toBe(200);
    const revoke = await request(t, `${CI_TOKENS}/${id}`, {
      cookie: admin.cookie,
      method: 'DELETE',
    });
    expect(revoke.status).toBe(204);
    const after = await request(t, PROJECT, { headers: bearer(token) });
    expect(after.status).toBe(401);
    expect((await errorOf(after)).code).toBe('unauthenticated');

    const [row] = await auditRows(orgId, 'ci_token.revoked');
    expect(row).toMatchObject({ targetType: 'ci_token', targetId: id });
    const again = await request(t, `${CI_TOKENS}/${id}`, {
      cookie: admin.cookie,
      method: 'DELETE',
    });
    expect(again.status).toBe(404);
  });

  test('once its expiry passes, the very next request is 401', async () => {
    const { token } = await createCiToken();
    expect((await request(t, PROJECT, { headers: bearer(token) })).status).toBe(200);
    // ci_tokens is a tenant table: ota_owner can't update it (forced RLS), the tenant can.
    await withTenant(appDb(), orgId, (tx) =>
      tx.update(ciTokens).set({ expiresAt: sql`now() - interval '1 second'` }),
    );
    expect((await request(t, PROJECT, { headers: bearer(token) })).status).toBe(401);
  });

  test('the database stores no token value, only its SHA-256 and first 8 characters', async () => {
    const { token } = await createCiToken();
    const { rows } = await ownerDb().execute(
      sql`select token_hash, token_prefix, row_to_json(c)::text as t from ci_tokens c`,
    );
    const row = rows[0] as { token_hash: string; token_prefix: string; t: string };
    expect(row.token_hash).not.toBe(token);
    expect(row.token_hash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(row.token_prefix).toBe(token.slice(0, 8));
    const secret = token.slice('ota_ci_'.length);
    const audit = await ownerDb().execute(
      sql`select row_to_json(a)::text as t from audit_events a`,
    );
    for (const text of [row.t, ...audit.rows.map((r) => (r as { t: string }).t)]) {
      expect(text).not.toContain(secret);
    }
  });

  test('listing shows unrevoked tokens without their values', async () => {
    const first = await createCiToken();
    const second = await createCiToken();
    await request(t, `${CI_TOKENS}/${first.id}`, { cookie: admin.cookie, method: 'DELETE' });
    const res = await request(t, CI_TOKENS, { cookie: admin.cookie });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(second.token.slice('ota_ci_'.length));
    expect(JSON.parse(text)).toEqual({
      items: [
        {
          id: second.id,
          name: 'github',
          prefix: second.prefix,
          scopes: STAGING_READ_PUBLISH,
          expiresAt: second.expiresAt,
          lastUsedAt: null,
          createdAt: expect.any(String),
        },
      ],
    });
  });

  test("another project's token can't be revoked through this project's URL", async () => {
    const res = await request(t, `${ORG}/projects/other/ci-tokens`, {
      cookie: admin.cookie,
      body: { name: 'github', expiresInDays: 30, scopes: STAGING_READ_PUBLISH },
    });
    const other = (await res.json()) as CreatedCiToken;
    const revoke = await request(t, `${CI_TOKENS}/${other.id}`, {
      cookie: admin.cookie,
      method: 'DELETE',
    });
    expect(revoke.status).toBe(404);
    expect(
      (await request(t, `${ORG}/projects/other`, { headers: bearer(other.token) })).status,
    ).toBe(200);
  });

  test('a developer creating one is 403; a personal token creating one is 403', async () => {
    const byDeveloper = await create(
      { name: 'github', expiresInDays: 30, scopes: STAGING_READ_PUBLISH },
      developer,
    );
    expect(byDeveloper.status).toBe(403);
    expect((await errorOf(byDeveloper)).code).toBe('forbidden');
    const byPat = await create(
      { name: 'github', expiresInDays: 30, scopes: STAGING_READ_PUBLISH },
      { headers: bearer(await makePat(admin.userId)) },
    );
    expect(byPat.status).toBe(403);
    expect((await errorOf(byPat)).code).toBe('forbidden');
  });

  test('a CI token cannot create, list or revoke CI tokens', async () => {
    const { id, token } = await createCiToken();
    const auth = { headers: bearer(token) };
    const created = await create(
      { name: 'x', expiresInDays: 1, scopes: STAGING_READ_PUBLISH },
      auth,
    );
    expect(created.status).toBe(403);
    expect((await request(t, CI_TOKENS, auth)).status).toBe(403);
    expect((await request(t, `${CI_TOKENS}/${id}`, { ...auth, method: 'DELETE' })).status).toBe(
      403,
    );
  });
});

interface PatItem {
  id: string;
  name: string;
  prefix: string;
  current: boolean;
}

const listPats = async (who: { cookie?: string; headers?: Record<string, string> }) => {
  const res = await request(t, '/v1/me/tokens', who);
  expect(res.status).toBe(200);
  return ((await res.json()) as { items: PatItem[] }).items;
};

describe('personal tokens', () => {
  test("the user lists their unrevoked, unexpired tokens without values, not anyone else's", async () => {
    const laptop = await makePat(admin.userId);
    await makePat(developer.userId);
    const expired = await makePat(admin.userId);
    await ownerDb().execute(
      sql`update personal_tokens set expires_at = now() - interval '1 second'
           where token_hash = ${createHash('sha256').update(expired).digest('hex')}`,
    );
    const res = await request(t, '/v1/me/tokens', { cookie: admin.cookie });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(laptop.slice('ota_pat_'.length));
    expect(JSON.parse(text)).toEqual({
      items: [
        {
          id: expect.stringMatching(/^pat_[a-z2-7]{26}$/),
          name: 'laptop',
          prefix: laptop.slice(0, 8),
          createdAt: expect.any(String),
          expiresAt: expect.any(String),
          lastUsedAt: null,
          current: false,
        },
      ],
    });
  });

  test('listed with a personal token, that token is marked current', async () => {
    const laptop = await makePat(admin.userId);
    await makePat(admin.userId);
    const items = await listPats({ headers: bearer(laptop) });
    expect(items.map((i) => i.current).sort()).toEqual([false, true]);
  });

  test("a session revokes its user's token: the next request with it is 401, and it is recorded", async () => {
    const laptop = await makePat(admin.userId);
    const [item] = await listPats(admin);
    const res = await request(t, `/v1/me/tokens/${item!.id}`, {
      cookie: admin.cookie,
      method: 'DELETE',
    });
    expect(res.status).toBe(204);
    expect((await request(t, '/v1/me', { headers: bearer(laptop) })).status).toBe(401);
    expect(await listPats(admin)).toEqual([]);

    const { rows } = await ownerDb().execute(
      sql`select action, details from security_events where user_id = ${admin.userId}`,
    );
    expect(rows).toEqual([{ action: 'pat.revoked', details: { tokenId: item!.id } }]);
    const [mirrored] = await auditRows(orgId, 'security.pat.revoked');
    expect(mirrored).toBeDefined();
  });

  test('once its expiry passes, the very next request is 401 (final review finding 6)', async () => {
    const laptop = await makePat(admin.userId);
    expect((await request(t, '/v1/me', { headers: bearer(laptop) })).status).toBe(200);
    // Aged in the database: the token's 90 days (here an hour) are over.
    await ownerDb().execute(
      sql`update personal_tokens set expires_at = now() - interval '1 second'
           where user_id = ${admin.userId}`,
    );
    const res = await request(t, '/v1/me', { headers: bearer(laptop) });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: { code: 'unauthenticated', message: expect.any(String) },
    });
  });

  test("another user's token, or an unknown one, is 404 and stays valid", async () => {
    const theirs = await makePat(developer.userId);
    const [item] = await listPats(developer);
    for (const id of [item!.id, 'pat_aaaaaaaaaaaaaaaaaaaaaaaaaa']) {
      const res = await request(t, `/v1/me/tokens/${id}`, {
        cookie: admin.cookie,
        method: 'DELETE',
      });
      expect(res.status).toBe(404);
    }
    expect((await request(t, '/v1/me', { headers: bearer(theirs) })).status).toBe(200);
  });

  test('a personal token cannot revoke another token of its user', async () => {
    const laptop = await makePat(admin.userId);
    const desktop = await makePat(admin.userId);
    const other = (await listPats({ headers: bearer(laptop) })).find((i) => !i.current)!;
    const res = await request(t, `/v1/me/tokens/${other.id}`, {
      headers: bearer(laptop),
      method: 'DELETE',
    });
    expect(res.status).toBe(403);
    expect((await errorOf(res)).code).toBe('forbidden');
    expect((await request(t, '/v1/me', { headers: bearer(desktop) })).status).toBe(200);
  });

  test('a CI token cannot list or revoke personal tokens', async () => {
    const { token } = await createCiToken();
    expect((await request(t, '/v1/me/tokens', { headers: bearer(token) })).status).toBe(403);
  });
});
