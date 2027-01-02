import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { withTenant } from '../src/db/client';
import { apps, channels, environments } from '../src/db/schema';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, resetDb } from './helpers/db';
import {
  addMember,
  auditRows,
  bearer,
  makeCiToken,
  makeOrg,
  makePat,
  makeUser,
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

interface Member {
  userId: string;
  cookie: string;
}

/** Organization `acme` with one member of every role. */
let orgId: string;
let owner: Member;
let admin: Member;
let developer: Member;
let viewer: Member;

beforeEach(async () => {
  await resetDb();
  owner = await makeUser(t, 'owner@acme.com');
  admin = await makeUser(t, 'admin@acme.com');
  developer = await makeUser(t, 'dev@acme.com');
  viewer = await makeUser(t, 'viewer@acme.com');
  orgId = await makeOrg(owner.userId, 'acme');
  await addMember(orgId, admin.userId, 'admin');
  await addMember(orgId, developer.userId, 'developer');
  await addMember(orgId, viewer.userId, 'viewer');
});

const ORG = '/v1/orgs/acme';
const PROJECT = `${ORG}/projects/shop`;
const APP = `${PROJECT}/apps/customer`;

const errorCode = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

const fieldPaths = async (res: Response) =>
  ((await res.json()) as { error: { fields?: { path: string }[] } }).error.fields?.map(
    (f) => f.path,
  );

const appBody = (slug = 'customer') => ({
  name: 'Customer app',
  slug,
  framework: 'expo',
  platforms: ['android', 'ios'],
});

/** Project `shop` with app `customer`, created through the API by `who`. */
async function makeShop(who: Member = developer): Promise<void> {
  const project = await request(t, `${ORG}/projects`, {
    cookie: who.cookie,
    body: { name: 'Shop', slug: 'shop' },
  });
  expect(project.status).toBe(201);
  const app = await request(t, `${PROJECT}/apps`, { cookie: who.cookie, body: appBody() });
  expect(app.status).toBe(201);
}

const DEFAULT_ONLY = [{ name: 'default' }];

describe('projects and apps', () => {
  test('a developer creates a project and an app; the app gets 3 environments with default', async () => {
    const project = await request(t, `${ORG}/projects`, {
      cookie: developer.cookie,
      body: { name: 'Shop', slug: 'shop' },
    });
    expect(project.status).toBe(201);
    const projectView = (await project.json()) as { id: string };
    expect(projectView).toEqual({
      id: expect.stringMatching(/^prj_[a-z2-7]{26}$/),
      slug: 'shop',
      name: 'Shop',
    });

    const app = await request(t, `${PROJECT}/apps`, { cookie: developer.cookie, body: appBody() });
    expect(app.status).toBe(201);
    const appView = (await app.json()) as { id: string };
    expect(appView).toEqual({
      id: expect.stringMatching(/^app_[a-z2-7]{26}$/),
      slug: 'customer',
      name: 'Customer app',
      framework: 'expo',
      platforms: ['android', 'ios'],
      ingestKey: expect.stringMatching(/^oik_[0-9A-Za-z]{32}$/),
    });

    const envs = await request(t, `${APP}/environments`, { cookie: viewer.cookie });
    expect(envs.status).toBe(200);
    expect(await envs.json()).toEqual([
      { name: 'development', channels: DEFAULT_ONLY },
      { name: 'staging', channels: DEFAULT_ONLY },
      { name: 'production', channels: DEFAULT_ONLY },
    ]);

    // Every role reads the catalog.
    expect(await (await request(t, `${ORG}/projects`, { cookie: viewer.cookie })).json()).toEqual([
      projectView,
    ]);
    expect(await (await request(t, PROJECT, { cookie: viewer.cookie })).json()).toEqual(
      projectView,
    );
    expect(await (await request(t, `${PROJECT}/apps`, { cookie: viewer.cookie })).json()).toEqual([
      appView,
    ]);
    expect(await (await request(t, APP, { cookie: viewer.cookie })).json()).toEqual(appView);
  });

  test('a personal token may create a project', async () => {
    const res = await request(t, `${ORG}/projects`, {
      headers: bearer(await makePat(developer.userId)),
      body: { name: 'Shop', slug: 'shop' },
    });
    expect(res.status).toBe(201);
  });

  test('platforms must be 1–2 unique values and framework expo or react-native: else 422', async () => {
    await makeShop();
    const bad: [Record<string, unknown>, string][] = [
      [{ ...appBody('a1'), platforms: [] }, 'platforms'],
      [{ ...appBody('a2'), platforms: ['ios', 'ios'] }, 'platforms'],
      [{ ...appBody('a3'), platforms: ['web'] }, 'platforms.0'],
      [{ ...appBody('a4'), framework: 'flutter' }, 'framework'],
      [{ ...appBody('a5'), extra: true }, 'extra'],
      [appBody('New'), 'slug'],
      [appBody('new'), 'slug'],
    ];
    for (const [body, path] of bad) {
      const res = await request(t, `${PROJECT}/apps`, { cookie: developer.cookie, body });
      expect(res.status, JSON.stringify(body)).toBe(422);
      expect(await fieldPaths(res), JSON.stringify(body)).toContain(path);
    }
    const reserved = await request(t, `${ORG}/projects`, {
      cookie: developer.cookie,
      body: { name: 'Settings', slug: 'settings' },
    });
    expect(reserved.status).toBe(422);
    expect(await fieldPaths(reserved)).toEqual(['slug']);
  });

  test('two parallel app creates with the same slug: one 201, one 409, one app', async () => {
    await request(t, `${ORG}/projects`, {
      cookie: developer.cookie,
      body: { name: 'Shop', slug: 'shop' },
    });
    const results = await Promise.all(
      [developer, admin].map((m) =>
        request(t, `${PROJECT}/apps`, { cookie: m.cookie, body: appBody() }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await errorCode(results.find((r) => r.status === 409)!)).toBe('conflict');
    const rows = await withTenant(appDb(), orgId, (tx) => tx.select().from(apps));
    expect(rows).toHaveLength(1);
    expect(await withTenant(appDb(), orgId, (tx) => tx.select().from(environments))).toHaveLength(
      3,
    );
  });

  test('two parallel project creates with the same slug: one 201, one 409', async () => {
    const results = await Promise.all(
      [developer, admin].map((m) =>
        request(t, `${ORG}/projects`, { cookie: m.cookie, body: { name: 'Shop', slug: 'shop' } }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  test('a viewer cannot create a project: 403', async () => {
    const res = await request(t, `${ORG}/projects`, {
      cookie: viewer.cookie,
      body: { name: 'Shop', slug: 'shop' },
    });
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe('forbidden');
  });

  test('a developer renames a project and an app', async () => {
    await makeShop();
    const project = await request(t, PROJECT, {
      method: 'PATCH',
      cookie: developer.cookie,
      body: { name: 'Shop 2' },
    });
    expect(project.status).toBe(200);
    expect(await project.json()).toMatchObject({ slug: 'shop', name: 'Shop 2' });
    const app = await request(t, APP, {
      method: 'PATCH',
      cookie: developer.cookie,
      body: { name: 'Customers' },
    });
    expect(app.status).toBe(200);
    expect(await app.json()).toMatchObject({ slug: 'customer', name: 'Customers' });
    const slugChange = await request(t, APP, {
      method: 'PATCH',
      cookie: developer.cookie,
      body: { slug: 'other' },
    });
    expect(slugChange.status).toBe(422);
  });

  test('deleting an app or a project needs admin; it removes everything below', async () => {
    await makeShop();
    for (const path of [APP, PROJECT]) {
      const res = await request(t, path, { method: 'DELETE', cookie: developer.cookie });
      expect(res.status, path).toBe(403);
    }

    expect((await request(t, APP, { method: 'DELETE', cookie: admin.cookie })).status).toBe(204);
    expect((await request(t, APP, { cookie: admin.cookie })).status).toBe(404);
    expect(await withTenant(appDb(), orgId, (tx) => tx.select().from(environments))).toEqual([]);

    const again = await request(t, `${PROJECT}/apps`, {
      cookie: developer.cookie,
      body: appBody(),
    });
    expect(again.status).toBe(201);
    expect((await request(t, PROJECT, { method: 'DELETE', cookie: owner.cookie })).status).toBe(
      204,
    );
    expect((await request(t, PROJECT, { cookie: owner.cookie })).status).toBe(404);
    for (const table of [apps, environments, channels]) {
      expect(await withTenant(appDb(), orgId, (tx) => tx.select().from(table))).toEqual([]);
    }
  });

  test('unknown project or app: 404', async () => {
    await makeShop();
    for (const path of [
      `${ORG}/projects/nope`,
      `${ORG}/projects/nope/apps`,
      `${PROJECT}/apps/nope`,
    ]) {
      const res = await request(t, path, { cookie: viewer.cookie });
      expect(res.status, path).toBe(404);
      expect(await errorCode(res)).toBe('not_found');
    }
  });
});

describe('channels', () => {
  const channelsOf = async (env: string) => {
    const res = await request(t, `${APP}/environments`, { cookie: viewer.cookie });
    const list = (await res.json()) as { name: string; channels: { name: string }[] }[];
    return list.find((e) => e.name === env)!.channels.map((c) => c.name);
  };

  test('a developer adds a channel to staging: 201', async () => {
    await makeShop();
    const res = await request(t, `${APP}/environments/staging/channels`, {
      cookie: developer.cookie,
      body: { name: 'beta' },
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ name: 'beta' });
    expect(await channelsOf('staging')).toEqual(['default', 'beta']);
    expect(await channelsOf('production')).toEqual(['default']);
  });

  test('production channels need admin: developer 403, admin 201', async () => {
    await makeShop();
    const path = `${APP}/environments/production/channels`;
    const dev = await request(t, path, { cookie: developer.cookie, body: { name: 'beta' } });
    expect(dev.status).toBe(403);
    const adm = await request(t, path, { cookie: admin.cookie, body: { name: 'beta' } });
    expect(adm.status).toBe(201);

    const devDelete = await request(t, `${path}/beta`, {
      method: 'DELETE',
      cookie: developer.cookie,
    });
    expect(devDelete.status).toBe(403);
    expect(await channelsOf('production')).toEqual(['default', 'beta']);
  });

  test('a bad channel name is 422; a taken one 409; an unknown environment 404', async () => {
    await makeShop();
    const path = `${APP}/environments/staging/channels`;
    for (const name of ['Beta!', '-beta', '', 'a'.repeat(64)]) {
      const res = await request(t, path, { cookie: developer.cookie, body: { name } });
      expect(res.status, name).toBe(422);
      expect(await fieldPaths(res)).toEqual(['name']);
    }
    expect(
      (await request(t, path, { cookie: developer.cookie, body: { name: 'a'.repeat(63) } })).status,
    ).toBe(201);
    const taken = await request(t, path, { cookie: developer.cookie, body: { name: 'default' } });
    expect(taken.status).toBe(409);
    const unknownEnv = await request(t, `${APP}/environments/qa/channels`, {
      cookie: developer.cookie,
      body: { name: 'beta' },
    });
    expect(unknownEnv.status).toBe(404);
  });

  test('default cannot be deleted (409); another channel can (204); an unknown one is 404', async () => {
    await makeShop();
    const path = `${APP}/environments/staging/channels`;
    const res = await request(t, `${path}/default`, { method: 'DELETE', cookie: developer.cookie });
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe('conflict');

    await request(t, path, { cookie: developer.cookie, body: { name: 'beta' } });
    const del = await request(t, `${path}/beta`, { method: 'DELETE', cookie: developer.cookie });
    expect(del.status).toBe(204);
    expect(await channelsOf('staging')).toEqual(['default']);
    const gone = await request(t, `${path}/beta`, { method: 'DELETE', cookie: developer.cookie });
    expect(gone.status).toBe(404);
  });
});

describe('isolation', () => {
  test("a project slug from org B used under org A's URL is 404", async () => {
    const other = await makeUser(t, 'owner@globex.com');
    const globexId = await makeOrg(other.userId, 'globex');
    await addMember(globexId, developer.userId, 'developer');
    const created = await request(t, '/v1/orgs/globex/projects', {
      cookie: developer.cookie,
      body: { name: 'Secret', slug: 'secret' },
    });
    expect(created.status).toBe(201);
    await request(t, '/v1/orgs/globex/projects/secret/apps', {
      cookie: developer.cookie,
      body: appBody(),
    });

    for (const path of [
      `${ORG}/projects/secret`,
      `${ORG}/projects/secret/apps`,
      `${ORG}/projects/secret/apps/customer/environments`,
    ]) {
      const res = await request(t, path, { cookie: developer.cookie });
      expect(res.status, path).toBe(404);
    }
    const write = await request(t, `${ORG}/projects/secret/apps`, {
      cookie: developer.cookie,
      body: appBody('other'),
    });
    expect(write.status).toBe(404);
    expect(
      await (await request(t, `${ORG}/projects`, { cookie: developer.cookie })).json(),
    ).toEqual([]);
  });

  test('a CI token sees only its own project', async () => {
    const token = await makeCiToken(orgId, owner.userId, [{ env: 'staging', actions: ['read'] }]);
    await makeShop();
    await request(t, `${ORG}/projects/mobile/apps`, { cookie: developer.cookie, body: appBody() });

    const own = await request(t, `${ORG}/projects/mobile`, { headers: bearer(token) });
    expect(own.status).toBe(200);
    expect(await own.json()).toMatchObject({ slug: 'mobile' });
    const ownEnvs = await request(t, `${ORG}/projects/mobile/apps/customer/environments`, {
      headers: bearer(token),
    });
    expect(ownEnvs.status).toBe(200);
    const list = await request(t, `${ORG}/projects`, { headers: bearer(token) });
    expect(((await list.json()) as { slug: string }[]).map((p) => p.slug)).toEqual(['mobile']);

    for (const path of [PROJECT, `${PROJECT}/apps`, APP, `${APP}/environments`]) {
      const res = await request(t, path, { headers: bearer(token) });
      expect(res.status, path).toBe(404);
      expect(await errorCode(res)).toBe('not_found');
    }
  });
});

describe('audit', () => {
  test('every write has an audit row with actor and target', async () => {
    await makeShop();
    await request(t, PROJECT, { method: 'PATCH', cookie: developer.cookie, body: { name: 'S2' } });
    await request(t, APP, { method: 'PATCH', cookie: developer.cookie, body: { name: 'C2' } });
    const chn = `${APP}/environments/staging/channels`;
    await request(t, chn, { cookie: developer.cookie, body: { name: 'beta' } });
    await request(t, `${chn}/beta`, { method: 'DELETE', cookie: developer.cookie });
    await request(t, APP, { method: 'DELETE', cookie: admin.cookie });
    await request(t, PROJECT, { method: 'DELETE', cookie: admin.cookie });

    const expected: [string, string, string, Member, Record<string, unknown>][] = [
      [
        'project.created',
        'project',
        'prj',
        developer,
        { name: { to: 'Shop' }, slug: { to: 'shop' } },
      ],
      ['project.renamed', 'project', 'prj', developer, { name: { from: 'Shop', to: 'S2' } }],
      [
        'project.deleted',
        'project',
        'prj',
        admin,
        { name: { from: 'S2' }, slug: { from: 'shop' } },
      ],
      [
        'app.created',
        'app',
        'app',
        developer,
        {
          name: { to: 'Customer app' },
          slug: { to: 'customer' },
          framework: { to: 'expo' },
          platforms: { to: ['android', 'ios'] },
        },
      ],
      ['app.renamed', 'app', 'app', developer, { name: { from: 'Customer app', to: 'C2' } }],
      ['app.deleted', 'app', 'app', admin, { name: { from: 'C2' }, slug: { from: 'customer' } }],
      [
        'channel.created',
        'channel',
        'chn',
        developer,
        { name: { to: 'beta' }, environment: { to: 'staging' } },
      ],
      [
        'channel.deleted',
        'channel',
        'chn',
        developer,
        { name: { from: 'beta' }, environment: { from: 'staging' } },
      ],
    ];
    for (const [action, targetType, prefix, actor, changes] of expected) {
      const rows = await auditRows(orgId, action);
      expect(rows, action).toHaveLength(1);
      expect(rows[0], action).toMatchObject({
        targetType,
        targetId: expect.stringMatching(new RegExp(`^${prefix}_[a-z2-7]{26}$`)),
        actor: { type: 'user', userId: actor.userId, sessionId: expect.any(String) },
        changes,
      });
    }
  });

  test('renaming to the same name writes no audit row', async () => {
    await makeShop();
    await request(t, PROJECT, {
      method: 'PATCH',
      cookie: developer.cookie,
      body: { name: 'Shop' },
    });
    expect(await auditRows(orgId, 'project.renamed')).toEqual([]);
  });
});
