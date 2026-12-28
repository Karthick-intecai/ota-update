import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { user } from '../src/db/schema';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, resetDb } from './helpers/db';
import {
  addMember,
  ageSessions,
  auditRows,
  bearer,
  makeCiToken,
  makeOrg,
  makePat,
  makeUser,
  membersOf,
} from './helpers/fixtures';
import { request } from './helpers/users';

let t: TestApp;

beforeAll(async () => {
  t = await startTestApp();
});

afterAll(async () => {
  await t?.close();
  await closeDbs();
});

beforeEach(async () => {
  await resetDb();
});

const body = async (res: Response) =>
  (await res.json()) as { error?: { code: string; message: string }; [k: string]: unknown };

/** Turns two-factor on or off for the user, as confirming the first code does. */
const setTwoFactor = (userId: string, on: boolean) =>
  appDb().update(user).set({ twoFactorEnabled: on }).where(eq(user.id, userId));

const requireTwoFactor = (cookie: string, on: boolean) =>
  request(t, '/v1/orgs/acme/security', {
    method: 'PATCH',
    body: { requireTwoFactor: on },
    cookie,
  });

/** Org `acme` (name "acme"): an owner with two-factor on and a developer without it. */
async function world() {
  const owner = await makeUser(t, 'owner@example.com');
  const dev = await makeUser(t, 'dev@example.com');
  const orgId = await makeOrg(owner.userId, 'acme');
  await addMember(orgId, dev.userId, 'developer');
  await setTwoFactor(owner.userId, true);
  return { owner, dev, orgId };
}

describe('Require 2FA for all members', () => {
  test('an owner without 2FA cannot turn it on: 409 two_factor_needed_first', async () => {
    const { owner } = await world();
    await setTwoFactor(owner.userId, false);
    const res = await requireTwoFactor(owner.cookie, true);
    expect(res.status).toBe(409);
    expect((await body(res)).error).toEqual({
      code: 'two_factor_needed_first',
      message: 'Turn on two-factor authentication for your own account first.',
    });
  });

  test('an owner with 2FA turns it on: GET shows it, and one audit row records it', async () => {
    const { owner, orgId } = await world();
    const res = await requireTwoFactor(owner.cookie, true);
    expect(res.status).toBe(200);
    expect(await body(res)).toMatchObject({ requireTwoFactor: true });
    const org = await request(t, '/v1/orgs/acme', { cookie: owner.cookie });
    expect(await body(org)).toMatchObject({ slug: 'acme', requireTwoFactor: true });
    const rows = await auditRows(orgId, 'org.require_two_factor_changed');
    expect(rows.map((r) => r.changes)).toEqual([{ requireTwoFactor: { from: false, to: true } }]);
  });

  test('an admin gets 403 forbidden', async () => {
    const { orgId } = await world();
    const admin = await makeUser(t, 'admin@example.com');
    await addMember(orgId, admin.userId, 'admin');
    await setTwoFactor(admin.userId, true);
    const res = await requireTwoFactor(admin.cookie, true);
    expect(res.status).toBe(403);
    expect((await body(res)).error?.code).toBe('forbidden');
  });

  test('a session older than 15 minutes gets 403 reauth_required', async () => {
    const { owner } = await world();
    await ageSessions(owner.userId, 16);
    const res = await requireTwoFactor(owner.cookie, true);
    expect(res.status).toBe(403);
    expect((await body(res)).error?.code).toBe('reauth_required');
  });

  test('a member without 2FA gets two_factor_required, with the org and the setup link', async () => {
    const { owner, dev } = await world();
    await requireTwoFactor(owner.cookie, true);
    for (const path of ['/v1/orgs/acme', '/v1/orgs/acme/members']) {
      const res = await request(t, path, { cookie: dev.cookie });
      expect(res.status).toBe(403);
      expect((await body(res)).error).toEqual({
        code: 'two_factor_required',
        message: `acme requires two-factor authentication. Set it up at ${t.config.dashboardUrl}/account/security.`,
      });
    }
  });

  test('that member can still leave and read /v1/me, but cannot remove someone else', async () => {
    const { owner, dev, orgId } = await world();
    const other = await makeUser(t, 'other@example.com');
    await addMember(orgId, other.userId, 'developer');
    // An admin without two-factor: the leave route also removes others, which stays blocked.
    const admin = await makeUser(t, 'admin2@example.com');
    await addMember(orgId, admin.userId, 'admin');
    await requireTwoFactor(owner.cookie, true);

    const removeOther = await request(t, `/v1/orgs/acme/members/${other.userId}`, {
      method: 'DELETE',
      cookie: admin.cookie,
    });
    expect(removeOther.status).toBe(403);
    expect((await body(removeOther)).error?.code).toBe('two_factor_required');

    expect((await request(t, '/v1/me', { cookie: dev.cookie })).status).toBe(200);
    const leave = await request(t, `/v1/orgs/acme/members/${dev.userId}`, {
      method: 'DELETE',
      cookie: dev.cookie,
    });
    expect(leave.status).toBe(204);
    expect((await membersOf(orgId)).map((m) => m.userId)).not.toContain(dev.userId);
  });

  test("a member's personal token gets two_factor_required; a CI token still reads", async () => {
    const { owner, dev, orgId } = await world();
    const pat = await makePat(dev.userId);
    const ci = await makeCiToken(orgId, owner.userId, [{ env: 'production', actions: ['read'] }]);
    await requireTwoFactor(owner.cookie, true);

    const viaPat = await request(t, '/v1/orgs/acme', { headers: bearer(pat) });
    expect(viaPat.status).toBe(403);
    expect((await body(viaPat)).error?.code).toBe('two_factor_required');
    expect((await request(t, '/v1/orgs/acme', { headers: bearer(ci) })).status).toBe(200);
  });

  test('once the member turns 2FA on, the same request works', async () => {
    const { owner, dev } = await world();
    await requireTwoFactor(owner.cookie, true);
    await setTwoFactor(dev.userId, true);
    expect((await request(t, '/v1/orgs/acme', { cookie: dev.cookie })).status).toBe(200);
  });

  test('the members list shows twoFactorEnabled to an owner, not to a developer', async () => {
    const { owner, dev } = await world();
    const asOwner = (await body(
      await request(t, '/v1/orgs/acme/members', { cookie: owner.cookie }),
    )) as unknown as { email: string; twoFactorEnabled?: boolean }[];
    expect(asOwner.map((m) => [m.email, m.twoFactorEnabled])).toEqual([
      ['owner@example.com', true],
      ['dev@example.com', false],
    ]);
    const asDev = (await body(
      await request(t, '/v1/orgs/acme/members', { cookie: dev.cookie }),
    )) as unknown as Record<string, unknown>[];
    expect(asDev.every((m) => !('twoFactorEnabled' in m))).toBe(true);
  });
});
