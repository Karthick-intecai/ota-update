import { createHash, randomBytes } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import * as z from 'zod';
import { audit } from '../src/audit/audit';
import type { CiScope, Role } from '../src/authz/principal';
import { Public, Requires } from '../src/authz/requires.decorator';
import { tenantTx } from '../src/authz/tenant';
import { loadConfig } from '../src/config';
import { withTenant, type Db } from '../src/db/client';
import { createOrg } from '../src/db/definer';
import {
  auditEvents,
  ciTokens,
  memberships,
  personalTokens,
  projects,
  session,
  user,
} from '../src/db/schema';
import { Ctx, type RequestContext } from '../src/http/request-context';
import { ZodPipe } from '../src/http/zod.pipe';
import { newPublicId } from '../src/ids';
import { createApp } from '../src/main';
import { DB } from '../src/tokens';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, ownerDb, resetDb } from './helpers/db';
import { testEnv } from './helpers/env';
import { discoverRoutes } from './helpers/routes';
import { request, sessionCookieFor } from './helpers/users';

const echoBody = z.object({ name: z.string().min(1) });

/** Test-only routes, one per pipeline behaviour, registered next to the real ones. */
@Controller('test/pipeline')
class PipelineTestController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Get('whoami')
  @Requires('user.self')
  whoami(@Ctx() ctx: RequestContext): { kind: string } {
    return { kind: ctx.principal.kind };
  }

  @Post('echo')
  @Requires('user.self')
  echo(@Body(new ZodPipe(echoBody)) body: z.infer<typeof echoBody>): z.infer<typeof echoBody> {
    return body;
  }

  @Get('orgs/:org')
  @Requires('org.read')
  org(@Ctx() ctx: RequestContext): { org: RequestContext['org']; kind: string } {
    return { org: ctx.org, kind: ctx.principal.kind };
  }

  @Post('orgs/:org/envs/:env/act')
  @HttpCode(200)
  @Requires('env.act', { envParam: 'env' })
  act(): { ok: true } {
    return { ok: true };
  }

  @Post('orgs/:org/ci-tokens')
  @HttpCode(200)
  @Requires('ci_token.manage')
  manageCiTokens(): { ok: true } {
    return { ok: true };
  }

  @Post('orgs/:org/audited')
  @HttpCode(204)
  @Requires('project.write')
  async audited(@Ctx() ctx: RequestContext): Promise<void> {
    await tenantTx(this.db, ctx, (tx) =>
      audit(
        tx,
        ctx,
        'test.renamed',
        { type: 'thing', id: 'thing_1' },
        { name: { from: 'a', to: 'b' } },
      ),
    );
  }

  @Get('boom')
  @Public()
  boom(): never {
    throw new Error('database password is hunter2');
  }
}

let t: TestApp;

beforeAll(async () => {
  t = await startTestApp({}, { controllers: [PipelineTestController] });
});

afterAll(async () => {
  await t?.close();
  await closeDbs();
});

beforeEach(async () => {
  await resetDb();
});

// --- Fixtures, written straight to the database (no sign-up round trips) ---

async function makeUser(
  email: string,
  verified = true,
): Promise<{ userId: string; cookie: string }> {
  const userId = randomBytes(12).toString('hex');
  await appDb().insert(user).values({ id: userId, name: 'Test', email, emailVerified: verified });
  return { userId, cookie: await sessionCookieFor(t, userId) };
}

/** Makes the user's sessions look created `minutes` ago. */
async function ageSessions(userId: string, minutes: number): Promise<void> {
  await ownerDb()
    .update(session)
    .set({ createdAt: sql`now() - make_interval(mins => ${minutes})` })
    .where(eq(session.userId, userId));
}

async function makeOrg(ownerId: string, slug: string): Promise<string> {
  return (await createOrg(appDb(), ownerId, slug, slug)).orgId;
}

async function addMember(orgId: string, userId: string, role: Role): Promise<void> {
  await withTenant(appDb(), orgId, (tx) => tx.insert(memberships).values({ orgId, userId, role }));
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const randomToken = (kind: 'pat' | 'ci') => `ota_${kind}_${randomBytes(32).toString('base64url')}`;

async function makePat(
  userId: string,
  opts: { expiresInSec?: number; revoked?: boolean } = {},
): Promise<{ token: string; id: string }> {
  const token = randomToken('pat');
  const [row] = await appDb()
    .insert(personalTokens)
    .values({
      publicId: newPublicId('pat'),
      userId,
      name: 'laptop',
      tokenHash: sha256(token),
      tokenPrefix: token.slice(0, 8),
      expiresAt: new Date(Date.now() + (opts.expiresInSec ?? 3600) * 1000),
      revokedAt: opts.revoked ? new Date() : null,
    })
    .returning({ id: personalTokens.id });
  return { token, id: row!.id };
}

async function makeCiToken(
  orgId: string,
  createdBy: string,
  scopes: CiScope[],
  opts: { revoked?: boolean } = {},
): Promise<string> {
  const token = randomToken('ci');
  await withTenant(appDb(), orgId, async (tx) => {
    const [project] = await tx
      .insert(projects)
      .values({ publicId: newPublicId('prj'), orgId, slug: 'mobile', name: 'Mobile' })
      .returning({ id: projects.id });
    await tx.insert(ciTokens).values({
      publicId: newPublicId('cit'),
      orgId,
      projectId: project!.id,
      name: 'ci',
      tokenHash: sha256(token),
      tokenPrefix: token.slice(0, 8),
      scopes,
      createdBy,
      expiresAt: new Date(Date.now() + 86_400_000),
      revokedAt: opts.revoked ? new Date() : null,
    });
  });
  return token;
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function patLastUsed(id: string): Promise<Date | null> {
  const [row] = await appDb()
    .select({ lastUsedAt: personalTokens.lastUsedAt })
    .from(personalTokens)
    .where(eq(personalTokens.id, id));
  return row!.lastUsedAt;
}

// --- Tests ---

describe('credentials', () => {
  test('no credential is 401 unauthenticated in the error shape', async () => {
    const res = await request(t, '/test/pipeline/whoami');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: { code: 'unauthenticated', message: expect.any(String) },
    });
  });

  test('an unknown personal token, CI token or other bearer value is 401', async () => {
    for (const token of ['ota_pat_x', 'ota_ci_x', 'something-else']) {
      const res = await request(t, '/test/pipeline/whoami', { headers: bearer(token) });
      expect(res.status, token).toBe(401);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'unauthenticated',
      );
    }
  });

  test('a session cookie works; an unverified email is 403 email_unverified', async () => {
    const { cookie } = await makeUser('ok@example.com');
    const ok = await request(t, '/test/pipeline/whoami', { cookie });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ kind: 'session' });

    const unverified = await makeUser('new@example.com', false);
    const res = await request(t, '/test/pipeline/whoami', { cookie: unverified.cookie });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: { code: 'email_unverified', message: expect.any(String) },
    });
  });

  test('a personal token works until it is revoked or expired', async () => {
    const { userId } = await makeUser('pat@example.com');
    const { token } = await makePat(userId);
    const ok = await request(t, '/test/pipeline/whoami', { headers: bearer(token) });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ kind: 'pat' });

    const revoked = await makePat(userId, { revoked: true });
    const expired = await makePat(userId, { expiresInSec: -1 });
    for (const { token: bad } of [revoked, expired]) {
      const res = await request(t, '/test/pipeline/whoami', { headers: bearer(bad) });
      expect(res.status).toBe(401);
    }
  });

  test('last_used_at is written on first use, then at most once a minute', async () => {
    const { userId } = await makeUser('used@example.com');
    const { token, id } = await makePat(userId);
    expect(await patLastUsed(id)).toBeNull();

    await request(t, '/test/pipeline/whoami', { headers: bearer(token) });
    const first = await patLastUsed(id);
    expect(first).not.toBeNull();

    await request(t, '/test/pipeline/whoami', { headers: bearer(token) });
    expect(await patLastUsed(id)).toEqual(first);

    const aged = new Date(Date.now() - 61_000);
    await appDb().update(personalTokens).set({ lastUsedAt: aged }).where(eq(personalTokens.id, id));
    await request(t, '/test/pipeline/whoami', { headers: bearer(token) });
    expect((await patLastUsed(id))!.getTime()).toBeGreaterThan(aged.getTime() + 30_000);
  });

  test('a CI token works on its own org; revoked it is 401', async () => {
    const { userId } = await makeUser('admin@example.com');
    const orgId = await makeOrg(userId, 'acme');
    const token = await makeCiToken(orgId, userId, [{ env: 'staging', actions: ['read'] }]);
    const res = await request(t, '/test/pipeline/orgs/acme', { headers: bearer(token) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ org: { id: orgId, slug: 'acme' }, kind: 'ci' });

    const [row] = await withTenant(appDb(), orgId, (tx) =>
      tx.select({ lastUsedAt: ciTokens.lastUsedAt }).from(ciTokens),
    );
    expect(row!.lastUsedAt).not.toBeNull();

    await resetDb();
    const other = await makeUser('admin2@example.com');
    const otherOrg = await makeOrg(other.userId, 'acme');
    const revoked = await makeCiToken(otherOrg, other.userId, [], { revoked: true });
    const gone = await request(t, '/test/pipeline/orgs/acme', { headers: bearer(revoked) });
    expect(gone.status).toBe(401);
  });
});

describe('organizations', () => {
  test('a member gets the org and their role; an org the caller is not in is 404', async () => {
    const owner = await makeUser('owner@example.com');
    const outsider = await makeUser('outsider@example.com');
    const orgId = await makeOrg(owner.userId, 'acme');

    const mine = await request(t, '/test/pipeline/orgs/acme', { cookie: owner.cookie });
    expect(mine.status).toBe(200);
    expect(await mine.json()).toEqual({
      org: { id: orgId, slug: 'acme', role: 'owner' },
      kind: 'session',
    });

    for (const slug of ['acme', 'no-such-org']) {
      const res = await request(t, `/test/pipeline/orgs/${slug}`, { cookie: outsider.cookie });
      expect(res.status, slug).toBe(404);
      expect(await res.json()).toEqual({
        error: { code: 'not_found', message: expect.any(String) },
      });
    }
  });

  test('a CI token on another org’s URL is 404', async () => {
    const a = await makeUser('a@example.com');
    const b = await makeUser('b@example.com');
    const orgA = await makeOrg(a.userId, 'org-a');
    await makeOrg(b.userId, 'org-b');
    const token = await makeCiToken(orgA, a.userId, [{ env: 'staging', actions: ['read'] }]);
    const res = await request(t, '/test/pipeline/orgs/org-b', { headers: bearer(token) });
    expect(res.status).toBe(404);
  });

  test('the environment comes from the URL: production needs admin; unknown env is 404', async () => {
    const owner = await makeUser('owner@example.com');
    const dev = await makeUser('dev@example.com');
    const orgId = await makeOrg(owner.userId, 'acme');
    await addMember(orgId, dev.userId, 'developer');
    const act = (env: string, cookie: string) =>
      request(t, `/test/pipeline/orgs/acme/envs/${env}/act`, { method: 'POST', cookie });

    expect((await act('staging', dev.cookie)).status).toBe(200);
    const prod = await act('production', dev.cookie);
    expect(prod.status).toBe(403);
    expect(await prod.json()).toEqual({
      error: { code: 'forbidden', message: expect.any(String) },
    });
    expect((await act('production', owner.cookie)).status).toBe(200);
    expect((await act('qa', owner.cookie)).status).toBe(404);
  });

  test('a CI token acts only on the environments it was given', async () => {
    const owner = await makeUser('owner@example.com');
    const orgId = await makeOrg(owner.userId, 'acme');
    const token = await makeCiToken(orgId, owner.userId, [
      { env: 'staging', actions: ['read', 'publish'] },
    ]);
    const act = (env: string) =>
      request(t, `/test/pipeline/orgs/acme/envs/${env}/act`, {
        method: 'POST',
        headers: bearer(token),
      });
    expect((await act('staging')).status).toBe(200);
    expect((await act('production')).status).toBe(403);
  });

  test('a session older than 15 minutes is 403 reauth_required on a sensitive route', async () => {
    const owner = await makeUser('owner@example.com');
    await makeOrg(owner.userId, 'acme');
    const manage = () =>
      request(t, '/test/pipeline/orgs/acme/ci-tokens', { method: 'POST', cookie: owner.cookie });
    expect((await manage()).status).toBe(200);

    await ageSessions(owner.userId, 16);
    const res = await manage();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: { code: 'reauth_required', message: expect.any(String) },
    });
  });

  test('tenantTx and audit write one audit row with the actor and the request', async () => {
    const owner = await makeUser('owner@example.com');
    const orgId = await makeOrg(owner.userId, 'acme');
    const { token, id } = await makePat(owner.userId);
    const res = await request(t, '/test/pipeline/orgs/acme/audited', {
      method: 'POST',
      headers: { ...bearer(token), 'user-agent': 'pipeline-test' },
    });
    expect(res.status).toBe(204);

    const rows = await withTenant(appDb(), orgId, (tx) =>
      tx.select().from(auditEvents).where(eq(auditEvents.action, 'test.renamed')),
    );
    expect(rows).toEqual([
      expect.objectContaining({
        orgId,
        actor: { type: 'personal_token', userId: owner.userId, tokenId: id, prefix: 'ota_pat_' },
        targetType: 'thing',
        targetId: 'thing_1',
        changes: { name: { from: 'a', to: 'b' } },
        ip: expect.any(String),
        userAgent: 'pipeline-test',
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      }),
    ]);
  });
});

describe('input and errors', () => {
  test('an extra body key is 422 validation_failed with fields', async () => {
    const { cookie } = await makeUser('body@example.com');
    const res = await request(t, '/test/pipeline/echo', {
      cookie,
      body: { name: 'ok', admin: true },
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: {
        code: 'validation_failed',
        message: expect.any(String),
        fields: [{ path: 'admin', message: expect.any(String) }],
      },
    });

    const good = await request(t, '/test/pipeline/echo', { cookie, body: { name: 'ok' } });
    expect(good.status).toBe(201);
    expect(await good.json()).toEqual({ name: 'ok' });
  });

  // Fastify rejects the body before the route runs; Nest's exception handler still sends the
  // error through ErrorFilter, so the shape holds.
  test('a malformed or empty JSON body is 400 bad_request in the error shape', async () => {
    const { cookie } = await makeUser('badjson@example.com');
    for (const body of ['{"name": ', '']) {
      const res = await fetch(new URL('/test/pipeline/echo', t.url), {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body,
      });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json()).toEqual({
        error: { code: 'bad_request', message: expect.any(String) },
      });
    }
  });

  test('an unknown route is 404 and an unexpected error is 500, both without details', async () => {
    const missing = await request(t, '/v1/nothing-here');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      error: { code: 'not_found', message: expect.any(String) },
    });

    const boom = await request(t, '/test/pipeline/boom');
    expect(boom.status).toBe(500);
    const text = await boom.text();
    expect(JSON.parse(text)).toEqual({ error: { code: 'internal', message: expect.any(String) } });
    expect(text).not.toContain('hunter2');
  });
});

describe('the real routes', () => {
  test('every route in AppModule declares @Requires or @Public', async () => {
    const app = await createApp(loadConfig(testEnv()), { pool: { max: 1 } });
    try {
      const routes = discoverRoutes(app);
      expect(routes.length).toBeGreaterThanOrEqual(6);
      const undeclared = routes.filter((r) => !r.public && !r.permission);
      expect(undeclared.map((r) => `${r.method} ${r.path}`)).toEqual([]);
    } finally {
      await app.close();
    }
  });

  test('sessions and security events answer a session and refuse a personal token', async () => {
    const { userId, cookie } = await makeUser('me@example.com');
    await sessionCookieFor(t, userId); // a second session, to revoke
    const { token } = await makePat(userId);

    for (const path of ['/v1/me/sessions', '/v1/me/security-events']) {
      const res = await request(t, path, { headers: bearer(token) });
      expect(res.status, path).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('forbidden');
    }
    expect((await request(t, '/v1/me/security-events', { cookie })).status).toBe(200);
    const list = await request(t, '/v1/me/sessions', { cookie });
    expect(list.status).toBe(200);
    const { items } = (await list.json()) as { items: { id: string; current: boolean }[] };
    const other = items.find((s) => !s.current)!;

    const revoke = (init: { cookie?: string; headers?: Record<string, string> }) =>
      request(t, `/v1/me/sessions/${other.id}`, { method: 'DELETE', ...init });
    expect((await revoke({ headers: bearer(token) })).status).toBe(403);
    expect((await revoke({ cookie })).status).toBe(204);
  });

  test('GET /v1/me answers a personal token and refuses a CI token', async () => {
    const { userId } = await makeUser('me@example.com');
    const { token } = await makePat(userId);
    const res = await request(t, '/v1/me', { headers: bearer(token) });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: { id: string } }).user.id).toBe(userId);

    const orgId = await makeOrg(userId, 'acme');
    const ci = await makeCiToken(orgId, userId, [{ env: 'staging', actions: ['read'] }]);
    expect((await request(t, '/v1/me', { headers: bearer(ci) })).status).toBe(403);
  });

  test('the audit log answers a session and a personal token and refuses a CI token', async () => {
    const { userId, cookie } = await makeUser('me@example.com');
    const { token } = await makePat(userId);
    const orgId = await makeOrg(userId, 'acme');
    const ci = await makeCiToken(orgId, userId, [{ env: 'staging', actions: ['read'] }]);
    const path = '/v1/orgs/acme/audit-events';

    expect((await request(t, path, { cookie })).status).toBe(200);
    expect((await request(t, path, { headers: bearer(token) })).status).toBe(200);
    const refused = await request(t, path, { headers: bearer(ci) });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe('forbidden');
  });
});
