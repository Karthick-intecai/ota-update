import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createDb, withTenant } from '../src/db/client';
import { organizations } from '../src/db/schema';
import { TEST_DATABASE, composeSuperuserUrl } from '../src/db/setup-roles';
import { ApiError } from '../src/http/api-error';
import type { RequestContext } from '../src/http/request-context';
import { OrgsService } from '../src/orgs/orgs.service';
import { validateSlug } from '../src/orgs/slug';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, resetDb } from './helpers/db';
import { testEnv } from './helpers/env';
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
  orgIdBySlug,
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

const errorCode = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

describe('validateSlug', () => {
  test('accepts 3–40 lowercase letters, digits and inner hyphens', () => {
    for (const slug of ['abc', 'my-org-2', 'a'.repeat(40), '1-2']) {
      expect(validateSlug(slug)).toBe(slug);
    }
  });

  test('rejects bad shapes and reserved slugs with 422 validation_failed', () => {
    for (const slug of ['ab', 'a'.repeat(41), 'A-b', '-abc', 'abc-', 'a_b', 'api', 'orgs', 'me']) {
      let caught: unknown;
      try {
        validateSlug(slug);
      } catch (err) {
        caught = err;
      }
      expect(caught, slug).toBeInstanceOf(ApiError);
      expect((caught as ApiError).status).toBe(422);
      expect((caught as ApiError).code).toBe('validation_failed');
      expect((caught as ApiError).fields?.[0]?.path).toBe('slug');
    }
  });
});

describe('organizations', () => {
  test('creating an org makes the creator its owner and writes org.created', async () => {
    const { userId, cookie } = await makeUser(t, 'founder@x.com');
    const res = await request(t, '/v1/orgs', { cookie, body: { name: 'Acme', slug: 'acme' } });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; slug: string; name: string };
    expect(body).toEqual({
      id: expect.stringMatching(/^org_[a-z2-7]{26}$/),
      slug: 'acme',
      name: 'Acme',
      requireTwoFactor: false,
    });

    const list = await request(t, '/v1/orgs', { cookie });
    expect(await list.json()).toEqual([{ id: body.id, slug: 'acme', name: 'Acme', role: 'owner' }]);

    const one = await request(t, '/v1/orgs/acme', { cookie });
    expect(await one.json()).toEqual({
      id: body.id,
      slug: 'acme',
      name: 'Acme',
      requireTwoFactor: false,
    });

    const members = await request(t, '/v1/orgs/acme/members', { cookie });
    expect(await members.json()).toEqual([
      {
        userId,
        email: 'founder@x.com',
        name: 'Test',
        role: 'owner',
        joinedAt: expect.any(String),
        twoFactorEnabled: false,
      },
    ]);

    const orgId = await orgIdBySlug('acme');
    const rows = await auditRows(orgId, 'org.created');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: { type: 'user', userId },
      targetType: 'organization',
      targetId: body.id,
      changes: { name: { to: 'Acme' }, slug: { to: 'acme' } },
    });
  });

  test('a personal token can create an org', async () => {
    const { userId } = await makeUser(t, 'cli@x.com');
    const res = await request(t, '/v1/orgs', {
      headers: bearer(await makePat(userId)),
      body: { name: 'From CLI', slug: 'from-cli' },
    });
    expect(res.status).toBe(201);
  });

  test('a duplicate slug is 409; reserved or malformed slugs are 422', async () => {
    const { cookie } = await makeUser(t, 'dup@x.com');
    expect(
      (await request(t, '/v1/orgs', { cookie, body: { name: 'A', slug: 'taken' } })).status,
    ).toBe(201);

    const dup = await request(t, '/v1/orgs', { cookie, body: { name: 'B', slug: 'taken' } });
    expect(dup.status).toBe(409);
    expect(await errorCode(dup)).toBe('conflict');

    for (const slug of ['api', 'A-b']) {
      const res = await request(t, '/v1/orgs', { cookie, body: { name: 'C', slug } });
      expect(res.status, slug).toBe(422);
      expect(await errorCode(res)).toBe('validation_failed');
    }
  });

  test('two parallel creates of the same slug: one 201, one 409', async () => {
    const a = await makeUser(t, 'racer-a@x.com');
    const b = await makeUser(t, 'racer-b@x.com');
    const statuses = await Promise.all(
      [a, b].map(
        async ({ cookie }) =>
          (await request(t, '/v1/orgs', { cookie, body: { name: 'Race', slug: 'race' } })).status,
      ),
    );
    expect(statuses.sort()).toEqual([201, 409]);
  });

  test('renaming: a developer is 403, an owner is 200 and writes org.renamed', async () => {
    const owner = await makeUser(t, 'owner@x.com');
    const dev = await makeUser(t, 'dev@x.com');
    const orgId = await makeOrg(owner.userId, 'acme');
    await addMember(orgId, dev.userId, 'developer');

    const denied = await request(t, '/v1/orgs/acme', {
      method: 'PATCH',
      cookie: dev.cookie,
      body: { name: 'Hacked' },
    });
    expect(denied.status).toBe(403);

    const ok = await request(t, '/v1/orgs/acme', {
      method: 'PATCH',
      cookie: owner.cookie,
      body: { name: 'Acme Inc' },
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ slug: 'acme', name: 'Acme Inc' });
    expect((await auditRows(orgId, 'org.renamed'))[0]?.changes).toEqual({
      name: { from: 'acme', to: 'Acme Inc' },
    });
  });

  test('another organization is 404', async () => {
    const owner = await makeUser(t, 'mine@x.com');
    const stranger = await makeUser(t, 'stranger@x.com');
    await makeOrg(owner.userId, 'private');
    const res = await request(t, '/v1/orgs/private', { cookie: stranger.cookie });
    expect(res.status).toBe(404);
  });
});

describe('members', () => {
  async function orgWith(roles: Record<string, 'admin' | 'developer' | 'viewer' | 'owner'>) {
    const owner = await makeUser(t, 'owner@x.com');
    const orgId = await makeOrg(owner.userId, 'acme');
    const users: Record<string, { userId: string; cookie: string }> = { owner };
    for (const [name, role] of Object.entries(roles)) {
      users[name] = await makeUser(t, `${name}@x.com`);
      await addMember(orgId, users[name].userId, role);
    }
    return { orgId, users };
  }

  const setRole = (cookie: string, userId: string, role: string) =>
    request(t, `/v1/orgs/acme/members/${userId}`, { method: 'PATCH', cookie, body: { role } });

  test('an admin changes roles below admin; making someone admin is 403; an owner can', async () => {
    const { orgId, users } = await orgWith({ admin: 'admin', dev: 'developer' });
    const { admin, dev, owner } = users;

    const toViewer = await setRole(admin!.cookie, dev!.userId, 'viewer');
    expect(toViewer.status).toBe(200);
    expect(await toViewer.json()).toMatchObject({ userId: dev!.userId, role: 'viewer' });

    expect((await setRole(admin!.cookie, dev!.userId, 'admin')).status).toBe(403);
    expect((await setRole(admin!.cookie, owner!.userId, 'viewer')).status).toBe(403);

    expect((await setRole(owner!.cookie, dev!.userId, 'admin')).status).toBe(200);
    const changes = (await auditRows(orgId, 'member.role_changed')).map((r) => r.changes);
    expect(changes).toEqual(
      expect.arrayContaining([
        { role: { from: 'developer', to: 'viewer' } },
        { role: { from: 'viewer', to: 'admin' } },
      ]),
    );
  });

  test('a developer changing a role is 403; an unknown member is 404', async () => {
    const { users } = await orgWith({ dev: 'developer', viewer: 'viewer' });
    expect((await setRole(users.dev!.cookie, users.viewer!.userId, 'developer')).status).toBe(403);
    expect((await setRole(users.owner!.cookie, 'nobody', 'developer')).status).toBe(404);
  });

  test('two owners demoting each other in parallel: exactly one 409, an owner remains', async () => {
    const { orgId, users } = await orgWith({ second: 'owner' });
    const { owner, second } = users;
    const [a, b] = await Promise.all([
      setRole(owner!.cookie, second!.userId, 'developer'),
      setRole(second!.cookie, owner!.userId, 'developer'),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const owners = (await membersOf(orgId)).filter((m) => m.role === 'owner');
    expect(owners).toHaveLength(1);
  });

  test('the last owner can not demote themselves or leave', async () => {
    const { orgId, users } = await orgWith({ dev: 'developer' });
    const owner = users.owner!;
    const demote = await setRole(owner.cookie, owner.userId, 'admin');
    expect(demote.status).toBe(409);
    expect(await errorCode(demote)).toBe('conflict');

    const leave = await request(t, `/v1/orgs/acme/members/${owner.userId}`, {
      method: 'DELETE',
      cookie: owner.cookie,
    });
    expect(leave.status).toBe(409);
    expect((await membersOf(orgId)).find((m) => m.userId === owner.userId)?.role).toBe('owner');
  });

  test('any member may leave; removing others needs member.manage', async () => {
    const { orgId, users } = await orgWith({ admin: 'admin', dev: 'developer', viewer: 'viewer' });

    const devRemoves = await request(t, `/v1/orgs/acme/members/${users.viewer!.userId}`, {
      method: 'DELETE',
      cookie: users.dev!.cookie,
    });
    expect(devRemoves.status).toBe(403);

    const viewerLeaves = await request(t, `/v1/orgs/acme/members/${users.viewer!.userId}`, {
      method: 'DELETE',
      cookie: users.viewer!.cookie,
    });
    expect(viewerLeaves.status).toBe(204);
    expect(await auditRows(orgId, 'member.left')).toHaveLength(1);

    const adminRemovesOwner = await request(t, `/v1/orgs/acme/members/${users.owner!.userId}`, {
      method: 'DELETE',
      cookie: users.admin!.cookie,
    });
    expect(adminRemovesOwner.status).toBe(403);

    const adminRemovesDev = await request(t, `/v1/orgs/acme/members/${users.dev!.userId}`, {
      method: 'DELETE',
      cookie: users.admin!.cookie,
    });
    expect(adminRemovesDev.status).toBe(204);
    expect((await auditRows(orgId, 'member.removed'))[0]).toMatchObject({
      targetType: 'user',
      targetId: users.dev!.userId,
      changes: { role: { from: 'developer' } },
    });
    expect((await membersOf(orgId)).map((m) => m.userId).sort()).toEqual(
      [users.owner!.userId, users.admin!.userId].sort(),
    );
  });

  test('a personal token changing a member is 403', async () => {
    const { users } = await orgWith({ dev: 'developer' });
    const res = await request(t, `/v1/orgs/acme/members/${users.dev!.userId}`, {
      method: 'PATCH',
      headers: bearer(await makePat(users.owner!.userId)),
      body: { role: 'viewer' },
    });
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe('forbidden');
  });

  test('a session older than 15 minutes changing a role is 403 reauth_required', async () => {
    const { users } = await orgWith({ dev: 'developer' });
    await ageSessions(users.owner!.userId, 16);
    const res = await setRole(users.owner!.cookie, users.dev!.userId, 'viewer');
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe('reauth_required');
  });

  test('transferring ownership: the target becomes owner, the caller stays unless demoteSelf', async () => {
    const { orgId, users } = await orgWith({ a: 'admin', b: 'developer' });
    const owner = users.owner!;
    const transfer = (body: object, cookie = owner.cookie) =>
      request(t, '/v1/orgs/acme/transfer-ownership', { cookie, body });

    expect((await transfer({ userId: users.a!.userId }, users.a!.cookie)).status).toBe(403);
    expect((await transfer({ userId: 'nobody' })).status).toBe(404);

    expect((await transfer({ userId: users.a!.userId })).status).toBe(204);
    let roles = Object.fromEntries((await membersOf(orgId)).map((m) => [m.userId, m.role]));
    expect(roles[users.a!.userId]).toBe('owner');
    expect(roles[owner.userId]).toBe('owner');

    expect((await transfer({ userId: users.b!.userId, demoteSelf: true })).status).toBe(204);
    roles = Object.fromEntries((await membersOf(orgId)).map((m) => [m.userId, m.role]));
    expect(roles[users.b!.userId]).toBe('owner');
    expect(roles[owner.userId]).toBe('admin');
    expect(await auditRows(orgId, 'ownership.transferred')).toHaveLength(2);
  });

  test('a CI token, even with read on every environment, cannot list or remove members', async () => {
    const { orgId, users } = await orgWith({ dev: 'developer' });
    const ci = await makeCiToken(orgId, users.owner!.userId, [
      { env: 'development', actions: ['read', 'publish'] },
      { env: 'staging', actions: ['read', 'publish'] },
      { env: 'production', actions: ['read', 'publish'] },
    ]);

    const list = await request(t, '/v1/orgs/acme/members', { headers: bearer(ci) });
    expect(list.status).toBe(403);
    expect(await errorCode(list)).toBe('forbidden');

    const remove = await request(t, `/v1/orgs/acme/members/${users.dev!.userId}`, {
      method: 'DELETE',
      headers: bearer(ci),
    });
    expect(remove.status).toBe(403);
    expect(await membersOf(orgId)).toHaveLength(2);
  });
});

describe('writes name their organization in code, not only through RLS (T17, final review finding 5)', () => {
  // OrgsService on a superuser connection, which row-level security does not apply to: what the
  // code alone does if a policy were ever missing or wrong. Every write must still touch only the
  // request's organization.
  const superuser = createDb(composeSuperuserUrl(testEnv(), TEST_DATABASE), { max: 2 });
  const orgs = new OrgsService(superuser.db);
  afterAll(() => superuser.pool.end());

  let alice: { userId: string };
  let bob: { userId: string };
  let carol: { userId: string };
  let dave: { userId: string };
  let a: string;
  let b: string;
  const ctxA = (): RequestContext => ({
    principal: { kind: 'session', userId: alice.userId, sessionId: 's', createdAt: new Date() },
    org: { id: a, slug: 'org-a', role: 'owner' },
    requestId: 'req',
    ip: '127.0.0.1',
    userAgent: null,
  });
  const nameOf = async (orgId: string) =>
    (await withTenant(appDb(), orgId, (tx) => tx.select().from(organizations)))[0]!.name;

  beforeEach(async () => {
    alice = await makeUser(t, 'alice@example.com');
    bob = await makeUser(t, 'bob@example.com');
    carol = await makeUser(t, 'carol@example.com');
    dave = await makeUser(t, 'dave@example.com');
    a = await makeOrg(alice.userId, 'org-a');
    b = await makeOrg(alice.userId, 'org-b');
    for (const org of [a, b]) {
      await addMember(org, bob.userId, 'developer');
      await addMember(org, carol.userId, 'developer');
    }
    await addMember(b, dave.userId, 'developer');
  });

  test('rename renames only the request’s organization', async () => {
    await orgs.rename(ctxA(), 'Renamed A');
    expect(await nameOf(a)).toBe('Renamed A');
    expect(await nameOf(b)).toBe('org-b');
  });

  test('a role change, a removal and an ownership transfer leave the other organization alone', async () => {
    await orgs.changeRole(ctxA(), bob.userId, 'viewer');
    await orgs.remove(ctxA(), carol.userId);
    await orgs.transferOwnership(ctxA(), bob.userId, true);

    expect(await membersOf(a)).toEqual(
      [
        { userId: alice.userId, role: 'admin' },
        { userId: bob.userId, role: 'owner' },
      ].sort((x, y) => x.userId.localeCompare(y.userId)),
    );
    expect(await membersOf(b)).toEqual(
      [
        { userId: alice.userId, role: 'owner' },
        { userId: bob.userId, role: 'developer' },
        { userId: carol.userId, role: 'developer' },
        { userId: dave.userId, role: 'developer' },
      ].sort((x, y) => x.userId.localeCompare(y.userId)),
    );
  });

  test('a member of only the other organization is 404 here, and is not changed there', async () => {
    await expect(orgs.changeRole(ctxA(), dave.userId, 'viewer')).rejects.toMatchObject({
      status: 404,
    });
    await expect(orgs.remove(ctxA(), dave.userId)).rejects.toMatchObject({ status: 404 });
    expect((await membersOf(b)).find((m) => m.userId === dave.userId)?.role).toBe('developer');
  });
});
