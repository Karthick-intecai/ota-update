import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { ota } from './helpers/cli.js';
import { makeProject, type TestProject } from './helpers/project.js';
import { testServer } from './helpers/server.js';

const server = testServer();
const appBase = (p: TestProject) => `/v1/orgs/${p.org}/projects/${p.project}/apps/${p.app}`;
type Release = {
  id: string;
  status: string;
  message: string | null;
  keyId: string | null;
  platform: string;
};
type Deployment = { platform: string; currentReleaseId: string; rolloutPercent: number };

async function expoProject(platforms: ('android' | 'ios')[] = ['android']) {
  const p = await makeProject(server, 'expo', { platforms });
  expect((await ota(['keys', 'init'], { cwd: p.dir, env: p.env })).code).toBe(0);
  return p;
}
const deployments = (p: TestProject, env = 'production') =>
  server.call<Deployment[]>(
    'GET',
    `${appBase(p)}/environments/${env}/channels/default/deployments`,
    { token: p.token },
  );

describe('ota release', () => {
  test('commits a signed release and prints "<platform> <id>"', async () => {
    const p = await expoProject();
    const r = await ota(['release', '--from', 'dist'], { cwd: p.dir, env: p.env });
    expect(r.err).not.toMatch(/error:/);
    expect(r.code).toBe(0);
    const [platform, id] = r.out.trim().split(' ');
    expect(platform).toBe('android');
    const rel = await server.call<Release>('GET', `${appBase(p)}/releases/${id}`, {
      token: p.token,
    });
    expect(rel).toMatchObject({ status: 'committed', keyId: 'main', platform: 'android' });
    expect(r.err).toMatch(/2 files \(2 uploaded\)/);
  });

  test('a second release uploads only the files the server lacks', async () => {
    const p = await expoProject();
    await ota(['release', '--from', 'dist'], { cwd: p.dir, env: p.env });
    const r = await ota(['release', '--from', 'dist'], { cwd: p.dir, env: p.env });
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/2 files \(0 uploaded\)/);
  });

  test('--deploy production --rollout 20 deploys at 20%', async () => {
    const p = await expoProject();
    const r = await ota(
      ['release', '--from', 'dist', '--deploy', 'production', '--rollout', '20'],
      { cwd: p.dir, env: p.env },
    );
    expect(r.code).toBe(0);
    const id = r.out.trim().split(' ')[1];
    expect(await deployments(p)).toEqual([
      expect.objectContaining({ platform: 'android', currentReleaseId: id, rolloutPercent: 20 }),
    ]);
    expect(r.err).toMatch(/production\/default android 1\.0\.0: .* at 20%/);
  });

  test('--deploy staging/beta targets that environment and channel', async () => {
    const p = await expoProject();
    await server.call(
      'POST',
      `${appBase(p)}/environments/staging/channels`,
      { token: p.token },
      { name: 'beta' },
    );
    const r = await ota(['release', '--from', 'dist', '--deploy', 'staging/beta'], {
      cwd: p.dir,
      env: p.env,
    });
    expect(r.code).toBe(0);
    const list = await server.call<Deployment[]>(
      'GET',
      `${appBase(p)}/environments/staging/channels/beta/deployments`,
      {
        token: p.token,
      },
    );
    expect(list[0]?.rolloutPercent).toBe(100);
  });

  test('--message is stored on the release', async () => {
    const p = await expoProject();
    const r = await ota(['release', '--from', 'dist', '--message', 'Fix checkout'], {
      cwd: p.dir,
      env: p.env,
    });
    const id = r.out.trim().split(' ')[1];
    expect(
      (await server.call<Release>('GET', `${appBase(p)}/releases/${id}`, { token: p.token }))
        .message,
    ).toBe('Fix checkout');
  });

  test('a signing key that is not the active server key for keyId → exit 1 before any draft', async () => {
    const p = await expoProject();
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
      type: 'pkcs8',
      format: 'pem',
    }) as string;
    const r = await ota(['release', '--from', 'dist'], {
      cwd: p.dir,
      env: { ...p.env, OTA_SIGNING_KEY: other },
    });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/doesn't match the active key "main"/);
    const list = await server.call<Release[] | { items: Release[] }>(
      'GET',
      `${appBase(p)}/releases`,
      { token: p.token },
    );
    expect(Array.isArray(list) ? list : list.items).toEqual([]);
  });

  test('two platforms, ios build fails → android committed and printed, nothing deployed, exit 1', async () => {
    const p = await expoProject(['android', 'ios']);
    const r = await ota(['release', '--from', 'dist', '--deploy', 'production'], {
      cwd: p.dir,
      env: p.env,
    });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^android \S+$/m);
    expect(r.err).toMatch(/ios/);
    expect(r.err).toMatch(/Nothing was deployed/);
    expect(await deployments(p)).toEqual([]);
  });

  test('react-native: a prebuilt bundle releases, signed with ed25519', async () => {
    const p = await makeProject(server, 'react-native');
    await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
    const r = await ota(['release', '--from', 'bundle-android'], { cwd: p.dir, env: p.env });
    expect(r.err).not.toMatch(/error:/);
    expect(r.code).toBe(0);
    const id = r.out.trim().split(' ')[1];
    expect(
      (await server.call<Release>('GET', `${appBase(p)}/releases/${id}`, { token: p.token }))
        .status,
    ).toBe('committed');
  });

  test('release --deploy where production needs approval: committed, then waiting, exit 0', async () => {
    const p = await expoProject();
    await server.call(
      'PUT',
      `${appBase(p)}/environments/production/rules`,
      { cookie: p.cookie },
      { releaseAccess: 'admins', requireApproval: true },
    );
    const ci = await server.call<{ token: string }>(
      'POST',
      `/v1/orgs/${p.org}/projects/${p.project}/ci-tokens`,
      { cookie: p.cookie },
      {
        name: 'pipeline',
        expiresInDays: 1,
        scopes: [{ env: 'production', actions: ['read', 'publish'] }],
      },
    );
    const r = await ota(['release', '--from', 'dist', '--deploy', 'production'], {
      cwd: p.dir,
      env: { ...p.env, OTA_TOKEN: ci.token },
    });
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/production\/default android 1\.0\.0: waiting for approval \(request /);
    expect(await deployments(p)).toEqual([]);
  });

  describe('--runtime-version', () => {
    const runtimeOf = async (p: TestProject, id: string) =>
      (
        await server.call<{ runtimeVersion: string }>('GET', `${appBase(p)}/releases/${id}`, {
          token: p.token,
        })
      ).runtimeVersion;

    test('labels the release with the given runtime and warns when the project says another', async () => {
      const p = await expoProject();
      const r = await ota(['release', '--from', 'dist', '--runtime-version', '0.9.0'], {
        cwd: p.dir,
        env: p.env,
      });
      expect(r.code, r.err).toBe(0);
      expect(await runtimeOf(p, r.out.trim().split(' ')[1]!)).toBe('0.9.0');
      expect(r.err).toMatch(/runtime 0\.9\.0/);
      expect(r.err).toMatch(
        /android: the project says runtime 1\.0\.0, but this release is for 0\.9\.0\. Make sure this code was built for 0\.9\.0\./,
      );
    });

    test('the same value as the project: no warning', async () => {
      const p = await expoProject();
      const r = await ota(['release', '--from', 'dist', '--runtime-version', '1.0.0'], {
        cwd: p.dir,
        env: p.env,
      });
      expect(r.code, r.err).toBe(0);
      expect(r.err).not.toMatch(/the project says/);
    });

    test('expo: works where the project uses a runtime policy the CLI cannot read', async () => {
      const p = await expoProject();
      writeFileSync(
        path.join(p.dir, 'expo-config.json'),
        JSON.stringify({
          name: 'F',
          slug: 'f',
          version: '1.0.3',
          runtimeVersion: { policy: 'appVersion' },
        }),
      );
      expect((await ota(['release', '--from', 'dist'], { cwd: p.dir, env: p.env })).code).toBe(1);
      const r = await ota(['release', '--from', 'dist', '--runtime-version', '1.0.3'], {
        cwd: p.dir,
        env: p.env,
      });
      expect(r.code, r.err).toBe(0);
      expect(await runtimeOf(p, r.out.trim().split(' ')[1]!)).toBe('1.0.3');
      expect(r.err).not.toMatch(/the project says/);
    });

    test('react-native: overrides the AndroidManifest runtime', async () => {
      const p = await makeProject(server, 'react-native');
      await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
      const r = await ota(['release', '--from', 'bundle-android', '--runtime-version', '1.9.0'], {
        cwd: p.dir,
        env: p.env,
      });
      expect(r.code, r.err).toBe(0);
      expect(await runtimeOf(p, r.out.trim().split(' ')[1]!)).toBe('1.9.0');
      expect(r.err).toMatch(/the project says runtime 2\.0\.0, but this release is for 1\.9\.0/);
    });

    test.each([[''], ['   '], ['a'.repeat(256)]])(
      'refuses %j before building anything',
      async (value) => {
        const p = await expoProject();
        const r = await ota(['release', '--from', 'dist', '--runtime-version', value], {
          cwd: p.dir,
          env: p.env,
        });
        expect(r.code).toBe(1);
        expect(r.err).toMatch(/--runtime-version/);
        expect(r.out).toBe('');
      },
    );
  });
});
