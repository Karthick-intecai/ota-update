import { describe, expect, test } from 'vitest';
import { ota } from './helpers/cli.js';
import { makeProject, type TestProject } from './helpers/project.js';
import { testServer } from './helpers/server.js';

const server = testServer();

async function released(platforms: ('android' | 'ios')[] = ['android']) {
  const p = await makeProject(server, 'expo', { platforms });
  await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
  const r = await ota(['release', '--from', 'dist', '--platform', 'android'], {
    cwd: p.dir,
    env: p.env,
  });
  expect(r.code).toBe(0);
  return { p, id: r.out.trim().split(' ')[1]! };
}
const run = (p: TestProject, args: string[], env: NodeJS.ProcessEnv = {}) =>
  ota(args, { cwd: p.dir, env: { ...p.env, ...env } });

describe('deployment commands', () => {
  test('deploy <id> takes platform and runtime from the release', async () => {
    const { p, id } = await released();
    const r = await run(p, ['deploy', id]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(`production/default android 1.0.0: ${id} at 100%`);
  });

  test('deploy --rollout and --env/--channel', async () => {
    const { p, id } = await released();
    const r = await run(p, ['deploy', id, '--env', 'staging', '--rollout', '10']);
    expect(r.out).toBe(`staging/default android 1.0.0: ${id} at 10%`);
  });

  test('rollout 50 prints the new and old percentage, and the device route serves the release', async () => {
    const { p, id } = await released();
    await run(p, ['deploy', id, '--rollout', '10']);
    const r = await run(p, ['rollout', '50']);
    expect(r.code).toBe(0);
    expect(r.out).toBe(`production/default android 1.0.0: ${id} at 50% (was 10%)`);
    await run(p, ['rollout', '100']);
    const res = await fetch(`${server.url}/v1/expo/${p.appId}/manifest`, {
      headers: {
        'expo-protocol-version': '1',
        'expo-platform': 'android',
        'expo-runtime-version': '1.0.0',
        'expo-channel-name': 'production',
        'eas-client-id': 'device-1',
      },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(id);
  });

  test('pause and resume print the state', async () => {
    const { p, id } = await released();
    await run(p, ['deploy', id]);
    expect((await run(p, ['pause'])).out).toBe(
      `production/default android 1.0.0: ${id} at 100% (paused)`,
    );
    expect((await run(p, ['resume'])).out).toBe(`production/default android 1.0.0: ${id} at 100%`);
  });

  test('rollback prints "rolled back to embedded"', async () => {
    const { p, id } = await released();
    await run(p, ['deploy', id]);
    const r = await run(p, ['rollback']);
    expect(r.code).toBe(0);
    expect(r.out).toBe('production/default android 1.0.0: rolled back to embedded');
  });

  test('nothing deployed → "Nothing is deployed to …", exit 1', async () => {
    const { p } = await released();
    const r = await run(p, ['rollout', '20']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/Nothing is deployed to production\/default android 1\.0\.0/);
  });

  test('two platforms, one has nothing deployed → both reported, exit 1', async () => {
    const { p, id } = await released(['android', 'ios']);
    await run(p, ['deploy', id]);
    const r = await run(p, ['pause']);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/android 1\.0\.0: .* \(paused\)/);
    expect(r.err).toMatch(/Nothing is deployed to production\/default ios 1\.0\.0/);
  });

  test("a token without production rights gets the server's 403 message", async () => {
    const { p, id } = await released();
    const ci = await server.call<{ token: string }>(
      'POST',
      `/v1/orgs/${p.org}/projects/${p.project}/ci-tokens`,
      { cookie: p.cookie },
      {
        name: 'staging-only',
        expiresInDays: 1,
        scopes: [{ env: 'staging', actions: ['read', 'publish'] }],
      },
    );
    const r = await run(p, ['deploy', id], { OTA_TOKEN: ci.token });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/error: .+/);
    expect(r.err).not.toMatch(/ota login/);
  });

  test('--runtime overrides the app runtime', async () => {
    const { p } = await released();
    const r = await run(p, ['rollback', '--runtime', '9.9.9']);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/android 9\.9\.9/);
  });

  test('where production needs approval, a CI token deploy says it is waiting and exits 0', async () => {
    const { p, id } = await released();
    await server.call(
      'PUT',
      `/v1/orgs/${p.org}/projects/${p.project}/apps/${p.app}/environments/production/rules`,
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
    const r = await run(p, ['deploy', id], { OTA_TOKEN: ci.token });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(
      new RegExp(
        `^production/default android 1\\.0\\.0: waiting for approval \\(request [0-9a-f-]{36}\\)\\. ` +
          `An owner or admin can approve it at \\S+/o/${p.org}/p/${p.project}/a/${p.app}\\.$`,
      ),
    );
  });
});
