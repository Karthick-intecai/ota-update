import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { projectChecks } from '../src/doctor/project.js';
import type { Io } from '../src/core/io.js';
import { ota } from './helpers/cli.js';
import { makeProject, type TestProject } from './helpers/project.js';
import { testServer } from './helpers/server.js';

const server = testServer();
const io = (cwd: string): Io => ({
  cwd,
  out: () => {},
  err: () => {},
  openBrowser: async () => {},
});
const status = async (p: TestProject, env: NodeJS.ProcessEnv = p.env) =>
  Object.fromEntries((await projectChecks({ io: io(p.dir), env })).map((r) => [r.name, r.status]));
const hints = async (p: TestProject, env: NodeJS.ProcessEnv = p.env) =>
  (await projectChecks({ io: io(p.dir), env }))
    .map((r) => `${r.name}: ${r.detail} ${r.hint ?? ''}`)
    .join('\n');

/** A fully set-up Expo project: key registered, app config and prebuilt manifest pointing at the server. */
async function goodExpo(): Promise<TestProject> {
  const p = await makeProject(server, 'expo');
  await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
  const url = `${server.url}/v1/expo/${p.appId}/manifest`;
  const cfgFile = path.join(p.dir, 'expo-config.json');
  const cfg = JSON.parse(readFileSync(cfgFile, 'utf8'));
  cfg.updates = {
    url,
    codeSigningCertificate: './keys/ota-main-certificate.pem',
    codeSigningMetadata: { keyid: 'main', alg: 'rsa-v1_5-sha256' },
  };
  writeFileSync(cfgFile, JSON.stringify(cfg));
  mkdirSync(path.join(p.dir, 'android/app/src/main'), { recursive: true });
  writeFileSync(
    path.join(p.dir, 'android/app/src/main/AndroidManifest.xml'),
    `<manifest><application><meta-data android:name="expo.modules.updates.EXPO_UPDATE_URL" android:value="${url}"/></application></manifest>`,
  );
  return p;
}

describe('ota doctor project checks', () => {
  test('a good Expo project is all ✓', async () => {
    const p = await goodExpo();
    expect(Object.values(await status(p)).every((s) => s === 'ok')).toBe(true);
    expect(Object.keys(await status(p))).toEqual([
      'login',
      'app',
      'signing key',
      'server key',
      'certificate',
      'updates.url',
      'codeSigningMetadata',
      'android prebuild',
    ]);
  });

  test('no token → login ✗ "ota login", and server checks are skipped', async () => {
    const p = await goodExpo();
    const env = { ...p.env, OTA_TOKEN: '' };
    const s = await status(p, env);
    expect(s.login).toBe('fail');
    expect(s.app).toBeUndefined();
    expect(await hints(p, env)).toMatch(/ota login/);
  });

  test('a bad token → login ✗', async () => {
    const p = await goodExpo();
    expect((await status(p, { ...p.env, OTA_TOKEN: 'ota_pat_nope' })).login).toBe('fail');
  });

  test('app missing on the server → app ✗', async () => {
    const p = await goodExpo();
    const cfg = JSON.parse(readFileSync(path.join(p.dir, 'ota.json'), 'utf8'));
    writeFileSync(path.join(p.dir, 'ota.json'), JSON.stringify({ ...cfg, app: 'no-such-app' }));
    expect((await status(p)).app).toBe('fail');
  });

  test('key file missing → signing key ✗ with ota keys init', async () => {
    const p = await goodExpo();
    rmSync(path.join(p.dir, 'keys/ota-main-private.pem'));
    expect((await status(p))['signing key']).toBe('fail');
    expect(await hints(p)).toMatch(/ota keys init/);
  });

  test('a key the server does not have → server key ✗', async () => {
    const p = await goodExpo();
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
      type: 'pkcs8',
      format: 'pem',
    }) as string;
    expect((await status(p, { ...p.env, OTA_SIGNING_KEY: other }))['server key']).toBe('fail');
  });

  test('certificate of another key → certificate ✗', async () => {
    const p = await goodExpo();
    const q = await goodExpo();
    writeFileSync(
      path.join(p.dir, 'keys/ota-main-certificate.pem'),
      readFileSync(path.join(q.dir, 'keys/ota-main-certificate.pem')),
    );
    expect((await status(p)).certificate).toBe('fail');
  });

  test('updates.url and codeSigningMetadata.keyid mismatches → ✗', async () => {
    const p = await goodExpo();
    const cfgFile = path.join(p.dir, 'expo-config.json');
    const cfg = JSON.parse(readFileSync(cfgFile, 'utf8'));
    cfg.updates.url = 'http://old.example/manifest';
    cfg.updates.codeSigningMetadata.keyid = 'other';
    writeFileSync(cfgFile, JSON.stringify(cfg));
    const s = await status(p);
    expect(s['updates.url']).toBe('fail');
    expect(s.codeSigningMetadata).toBe('fail');
  });

  test('a stale prebuilt AndroidManifest → android prebuild ✗ "npx expo prebuild"', async () => {
    const p = await goodExpo();
    writeFileSync(
      path.join(p.dir, 'android/app/src/main/AndroidManifest.xml'),
      '<manifest><meta-data android:name="expo.modules.updates.EXPO_UPDATE_URL" android:value="http://127.0.0.1:4300/x"/></manifest>',
    );
    expect((await status(p))['android prebuild']).toBe('fail');
    expect(await hints(p)).toMatch(/npx expo prebuild/);
  });

  test('a CI token → login says "CI token"', async () => {
    const p = await goodExpo();
    const ci = await server.call<{ token: string }>(
      'POST',
      `/v1/orgs/${p.org}/projects/${p.project}/ci-tokens`,
      { cookie: p.cookie },
      {
        name: 'ci',
        expiresInDays: 1,
        scopes: [{ env: 'production', actions: ['read', 'publish'] }],
      },
    );
    const checks = await projectChecks({ io: io(p.dir), env: { ...p.env, OTA_TOKEN: ci.token } });
    expect(checks.find((c) => c.name === 'login')).toMatchObject({
      status: 'ok',
      detail: expect.stringMatching(/CI token/),
    });
    expect(checks.find((c) => c.name === 'app')?.status).toBe('ok');
  });

  test('no ota.json → no project checks; ota doctor prints project lines inside a project', async () => {
    const p = await goodExpo();
    expect(await projectChecks({ io: io(path.dirname(p.dir)), env: p.env })).toEqual([]);
    const r = await ota(['doctor'], { cwd: p.dir, env: p.env });
    expect(r.out).toMatch(/✓ login/);
    expect(r.out).toMatch(/✓ updates\.url/);
  });
});
