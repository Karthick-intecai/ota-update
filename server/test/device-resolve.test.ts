import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { deviceResolveApp } from '../src/db/definer';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, resetDb } from './helpers/db';
import { releaseFlow, type ReleaseOrg } from './helpers/release-flow';
import { request } from './helpers/users';

let t: TestApp;
let A: ReleaseOrg;

beforeAll(async () => {
  t = await startTestApp();
});

afterAll(async () => {
  await t?.close();
  await closeDbs();
});

beforeEach(async () => {
  await resetDb();
  A = await releaseFlow(t).makeReleaseOrg('acme');
});

describe('deviceResolveApp', () => {
  test("resolves an app's public id to its org, internal id, framework and platforms", async () => {
    const res = await request(t, A.appUrl, { cookie: A.members.viewer.cookie });
    const { id } = (await res.json()) as { id: string };
    const found = await deviceResolveApp(appDb(), id);
    expect(found).toMatchObject({
      orgId: A.id,
      framework: 'react-native',
      platforms: ['android', 'ios'],
    });
    expect(found!.appId).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('an unknown or malformed id resolves to null', async () => {
    expect(await deviceResolveApp(appDb(), 'app_doesnotexist')).toBeNull();
    expect(await deviceResolveApp(appDb(), "'; drop table apps; --")).toBeNull();
  });
});
