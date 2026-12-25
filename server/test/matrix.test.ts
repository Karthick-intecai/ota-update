import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { decide, type Decision } from '../src/authz/permissions';
import { ENV_NAMES, type Principal } from '../src/authz/principal';
import { ed25519 } from './fixtures/keys';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs, resetDb } from './helpers/db';
import { discoverRoutes } from './helpers/routes';
import { request } from './helpers/users';
import {
  buildWorld,
  CALLERS,
  callerIn,
  callerLabel,
  CI_SCOPES,
  PUBLIC_ROUTES,
  ROUTES,
  send,
  withOtherProject,
  type CallerSpec,
  type RouteCase,
  type World,
} from './helpers/world';

/**
 * The permissions matrix (spec 5.3, 5.5, 5.11): every credentialed `/v1` route × every role ×
 * every credential kind, on a real app. The expected answer comes from `decide()`, that is from
 * `ROLE_ALLOWS`, `SESSION_ONLY` and `NEEDS_FRESH`, so a route that answers otherwise than the
 * table fails here. The hand-written checks at the end pin the table itself to spec 5.3.
 */

let t: TestApp;
let w: World;

beforeAll(async () => {
  t = await startTestApp();
  await resetDb();
  w = await buildWorld(t);
}, 120_000);

afterAll(async () => {
  await t?.close();
  await closeDbs();
});

const MIN = 60_000;

/** The principal `decide()` is asked about for a caller: same kind, same freshness, same scopes. */
function principalOf(spec: CallerSpec): Principal {
  switch (spec.kind) {
    case 'session':
      return { kind: 'session', userId: 'u', sessionId: 's', createdAt: new Date() };
    case 'stale':
      return {
        kind: 'session',
        userId: 'u',
        sessionId: 's',
        createdAt: new Date(Date.now() - 16 * MIN),
      };
    case 'pat':
      return { kind: 'pat', userId: 'u', tokenId: 't', prefix: 'ota_pat_' };
    case 'ci':
      return {
        kind: 'ci',
        tokenId: 't',
        prefix: 'ota_ci_x',
        orgId: 'o',
        projectId: 'p',
        scopes: CI_SCOPES[spec.ci],
      };
  }
}

const expected = (route: RouteCase, spec: CallerSpec): Decision =>
  decide({
    principal: principalOf(spec),
    role: spec.kind === 'ci' ? undefined : spec.role,
    permission: route.permission,
    env: route.env,
  });

const errorCode = async (res: Response) =>
  ((await res.json()) as { error?: { code?: string } }).error?.code;

/** Asserts the response is what the decision says: 2xx for allow, else 403 with its code. */
async function expectDecision(res: Response, decision: Decision): Promise<void> {
  if (decision === 'allow') {
    expect(res.status, await res.clone().text()).toBeGreaterThanOrEqual(200);
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    return;
  }
  expect(res.status).toBe(403);
  expect(await errorCode(res)).toBe(decision);
}

/** One case: prepare what the request uses, send it, check it, put the world back. */
async function check(route: RouteCase, spec: CallerSpec, world: World = w): Promise<Response> {
  const as = callerIn(world, 'A', spec);
  await route.prepare?.(world, 'A', as);
  try {
    return await send(world, route, 'A', as);
  } finally {
    await route.restore?.(world, 'A', as);
  }
}

const routeLabel = (r: RouteCase) => `${r.method} ${r.pattern}${r.env ? ` (${r.env})` : ''}`;

describe('ROUTES', () => {
  test('is every /v1 route the app registers, with the permission it declares', async () => {
    const discovered = discoverRoutes(t.app).filter((r) => r.path.startsWith('/v1/'));
    const declared = (r: { method: string; permission?: string }, path: string) =>
      `${r.method} ${path} ${r.permission}`;
    expect(new Set(ROUTES.map((r) => declared(r, r.pattern)))).toEqual(
      new Set(discovered.filter((r) => !r.public).map((r) => declared(r, r.path))),
    );
    expect(
      discovered
        .filter((r) => r.public)
        .map((r) => `${r.method} ${r.path}`)
        .sort(),
    ).toEqual([...PUBLIC_ROUTES].sort());
  });

  test('lists a route with an environment parameter once per environment, and no other twice', () => {
    const discovered = discoverRoutes(t.app).filter((r) => r.path.startsWith('/v1/'));
    for (const route of discovered.filter((r) => !r.public)) {
      const entries = ROUTES.filter((r) => r.method === route.method && r.pattern === route.path);
      const envs = entries.map((r) => r.env);
      expect(envs, `${route.method} ${route.path}`).toEqual(
        route.envParam ? [...ENV_NAMES] : [undefined],
      );
    }
  });
});

describe.each(ROUTES.map((r) => [routeLabel(r), r] as const))('%s', (_label, route) => {
  test.each(CALLERS.map((spec) => [callerLabel(spec), spec] as const))(
    '%s gets what decide() says',
    async (_caller, spec) => {
      await expectDecision(await check(route, spec), expected(route, spec));
    },
  );
});

describe('a CI token on another project of its organization', () => {
  const projectRoutes = ROUTES.filter((r) => r.pattern.includes('/:project'));
  const ciCallers = CALLERS.filter((s) => s.kind === 'ci');
  test.each(
    projectRoutes.flatMap((route) =>
      ciCallers.map((spec) => [routeLabel(route), callerLabel(spec), route, spec] as const),
    ),
  )('%s, %s: 404 where decide() allows, else 403', async (_r, _c, route, spec) => {
    const res = await check(route, spec, withOtherProject(w, 'A'));
    if (expected(route, spec) === 'allow') {
      expect(res.status).toBe(404);
      expect(await errorCode(res)).toBe('not_found');
    } else {
      await expectDecision(res, expected(route, spec));
    }
  });
});

/**
 * One check per row of spec 5.3, written out by hand rather than derived from the permission
 * table, so a wrong table can't pass the matrix above by agreeing with itself.
 */
describe('spec 5.3, row by row', () => {
  let s: World;

  beforeAll(async () => {
    await resetDb();
    s = await buildWorld(t);
  }, 120_000);

  const ORG = '/v1/orgs/org-a';
  const APP = `${ORG}/projects/shop/apps/customer`;
  const as = (role: 'owner' | 'admin' | 'developer' | 'viewer') => ({
    cookie: s.A.users[role].cookie,
  });
  const status = async (
    path: string,
    init: { method?: string; body?: unknown; cookie?: string },
  ): Promise<number> => (await request(t, path, init)).status;

  test('read org, projects, apps, environments, channels, keys, members, audit log: every role', async () => {
    for (const path of [
      ORG,
      `${ORG}/projects`,
      APP,
      `${APP}/environments`,
      `${APP}/keys`,
      `${ORG}/members`,
      `${ORG}/audit-events`,
    ]) {
      expect(await status(path, as('viewer')), path).toBe(200);
    }
  });

  test('create and rename projects and apps, channels in development and staging: developer, not viewer', async () => {
    const project = { name: 'Web', slug: 'web' };
    expect(await status(`${ORG}/projects`, { ...as('viewer'), body: project })).toBe(403);
    expect(await status(`${ORG}/projects`, { ...as('developer'), body: project })).toBe(201);
    const rename = { method: 'PATCH', body: { name: 'Shop app' } };
    expect(await status(APP, { ...as('developer'), ...rename })).toBe(200);
    const channel = { name: 'qa' };
    expect(
      await status(`${APP}/environments/staging/channels`, { ...as('developer'), body: channel }),
    ).toBe(201);
    expect(
      await status(`${APP}/environments/development/channels`, { ...as('viewer'), body: channel }),
    ).toBe(403);
  });

  test('channels in production: admin, not developer', async () => {
    const path = `${APP}/environments/production/channels`;
    expect(await status(path, { ...as('developer'), body: { name: 'canary' } })).toBe(403);
    expect(await status(path, { ...as('admin'), body: { name: 'canary' } })).toBe(201);
  });

  // No route acts on an environment yet (publishing arrives in build 2): the rule is checked
  // where every such route will be checked, in decide().
  const fresh: Principal = { kind: 'session', userId: 'u', sessionId: 's', createdAt: new Date() };
  test('act on development and staging: developer, not viewer', () => {
    for (const env of ['development', 'staging'] as const) {
      expect(decide({ principal: fresh, role: 'developer', permission: 'env.act', env })).toBe(
        'allow',
      );
      expect(decide({ principal: fresh, role: 'viewer', permission: 'env.act', env })).toBe(
        'forbidden',
      );
    }
  });

  test('act on production: admin, not developer', () => {
    const env = 'production';
    expect(decide({ principal: fresh, role: 'developer', permission: 'env.act', env })).toBe(
      'forbidden',
    );
    expect(decide({ principal: fresh, role: 'admin', permission: 'env.act', env })).toBe('allow');
  });

  test('register and retire app public keys: admin, not developer', async () => {
    const path = `${APP}/keys`;
    expect(await status(path, { ...as('developer'), body: keyBody('second') })).toBe(403);
    expect(await status(path, { ...as('admin'), body: keyBody('second') })).toBe(201);
    const retire = { method: 'POST', body: {} };
    const keyPath = `${path}/${s.A.catalog.keyId}/retire`;
    expect(await status(keyPath, { ...as('developer'), ...retire })).toBe(403);
    expect(await status(keyPath, { ...as('admin'), ...retire })).toBe(200);
  });

  test('create and revoke CI tokens: admin, not developer', async () => {
    const path = `${ORG}/projects/shop/ci-tokens`;
    const body = {
      name: 'deploy',
      expiresInDays: 7,
      scopes: [{ env: 'staging', actions: ['read'] }],
    };
    expect(await status(path, { ...as('developer'), body })).toBe(403);
    const created = await request(t, path, { ...as('admin'), body });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    expect(await status(`${path}/${id}`, { ...as('developer'), method: 'DELETE' })).toBe(403);
    expect(await status(`${path}/${id}`, { ...as('admin'), method: 'DELETE' })).toBe(204);
  });

  test('invite members, change roles below admin, remove members: admin, not developer', async () => {
    const invite = { email: 'new@example.com', role: 'viewer' };
    expect(await status(`${ORG}/invitations`, { ...as('developer'), body: invite })).toBe(403);
    expect(await status(`${ORG}/invitations`, { ...as('admin'), body: invite })).toBe(201);
    const target = `${ORG}/members/${s.A.target.userId}`;
    const promote = { method: 'PATCH', body: { role: 'developer' } };
    expect(await status(target, { ...as('developer'), ...promote })).toBe(403);
    expect(await status(target, { ...as('admin'), ...promote })).toBe(200);
    expect(await status(target, { ...as('developer'), method: 'DELETE' })).toBe(403);
    expect(await status(target, { ...as('admin'), method: 'DELETE' })).toBe(204);
  });

  test('make or remove admins, transfer ownership, rename the org: owner, not admin', async () => {
    const developer = `${ORG}/members/${s.A.users.developer.userId}`;
    const makeAdmin = { method: 'PATCH', body: { role: 'admin' } };
    expect(await status(developer, { ...as('admin'), ...makeAdmin })).toBe(403);
    expect(await status(developer, { ...as('owner'), ...makeAdmin })).toBe(200);
    const rename = { method: 'PATCH', body: { name: 'Acme' } };
    expect(await status(ORG, { ...as('admin'), ...rename })).toBe(403);
    expect(await status(ORG, { ...as('owner'), ...rename })).toBe(200);
    const transfer = { body: { userId: s.A.users.viewer.userId } };
    expect(await status(`${ORG}/transfer-ownership`, { ...as('admin'), ...transfer })).toBe(403);
    expect(await status(`${ORG}/transfer-ownership`, { ...as('owner'), ...transfer })).toBe(204);
  });
});

function keyBody(keyId: string) {
  return { algorithm: 'ed25519', keyId, publicKey: ed25519().publicPem };
}
