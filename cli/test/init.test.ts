import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { ota } from './helpers/cli.js';
import { makeProject } from './helpers/project.js';
import { testServer } from './helpers/server.js';

const server = testServer();
const readConfig = (dir: string) => JSON.parse(readFileSync(path.join(dir, 'ota.json'), 'utf8'));

describe('ota init', () => {
  test('--create on an Expo folder creates the app and writes ota.json', async () => {
    const p = await makeProject(server, 'expo', { app: false, writeConfig: false });
    const r = await ota(
      [
        'init',
        '--server',
        server.url,
        '--org',
        p.org,
        '--project',
        p.project,
        '--app',
        'shop',
        '--create',
        '--platforms',
        'android,ios',
      ],
      { cwd: p.dir, env: p.env },
    );
    expect(r.code).toBe(0);
    expect(readConfig(p.dir)).toEqual({
      server: server.url,
      org: p.org,
      project: p.project,
      app: 'shop',
      framework: 'expo',
      platforms: ['android', 'ios'],
      signing: {
        keyId: 'main',
        privateKey: 'keys/ota-main-private.pem',
        certificate: 'keys/ota-main-certificate.pem',
      },
    });
    const app = await server.call<{ id: string; framework: string }>(
      'GET',
      `/v1/orgs/${p.org}/projects/${p.project}/apps/shop`,
      { token: p.token },
    );
    expect(app.framework).toBe('expo');
    // The block to paste, with the app's manifest URL, and the prebuild reminder.
    expect(r.out).toContain(`"url": "${server.url}/v1/expo/${app.id}/manifest"`);
    expect(r.out).toContain('"codeSigningCertificate": "./keys/ota-main-certificate.pem"');
    expect(r.out).toContain('"codeSigningMetadata": { "keyid": "main", "alg": "rsa-v1_5-sha256" }');
    expect(r.err).toMatch(/npx expo prebuild/);
    expect(r.err).toMatch(/ota keys init/);
  });

  test('a React Native folder → framework react-native and the native values to paste', async () => {
    const p = await makeProject(server, 'react-native', { app: false, writeConfig: false });
    const r = await ota(
      [
        'init',
        '--server',
        server.url,
        '--org',
        p.org,
        '--project',
        p.project,
        '--app',
        'rn-app',
        '--create',
      ],
      { cwd: p.dir, env: p.env },
    );
    expect(r.err).not.toMatch(/error:/);
    expect(r.code).toBe(0);
    const c = readConfig(p.dir);
    expect(c.framework).toBe('react-native');
    expect(c.platforms).toEqual(['android', 'ios']);
    expect(c.signing).toEqual({ keyId: 'main', privateKey: 'keys/ota-main-private.pem' });
    // No key yet: 4 meta-data lines and 4 Info.plist keys, and a pointer to `ota keys init`.
    const appId = /dev\.ota\.appId" android:value="(app_[^"]+)"/.exec(r.out)?.[1];
    expect(appId).toMatch(/^app_/);
    expect(r.out.match(/<meta-data /g)).toHaveLength(4);
    expect(r.out.match(/<key>OTA/g)).toHaveLength(4);
    expect(r.out).toContain(
      `<meta-data android:name="dev.ota.serverUrl" android:value="${server.url}" />`,
    );
    expect(r.out).toContain('<key>OTARuntimeVersion</key><string>2.0.0</string>');
    expect(r.out).not.toContain('dev.ota.publicKey');
    expect(r.err).toMatch(/AndroidManifest\.xml/);
    expect(r.err).toMatch(/Info\.plist/);
    expect(r.err).toMatch(/ota keys init/);
  });

  test('ota init on a React Native app prints the 5 Android meta-data lines and 5 Info.plist keys once the key exists', async () => {
    const p = await makeProject(server, 'react-native', { app: false, writeConfig: false });
    const { publicKey } = generateKeyPairSync('ed25519');
    mkdirSync(path.join(p.dir, 'keys'), { recursive: true });
    writeFileSync(
      path.join(p.dir, 'keys/ota-main-public.pem'),
      publicKey.export({ type: 'spki', format: 'pem' }),
    );
    const r = await ota(
      [
        'init',
        '--server',
        server.url,
        '--org',
        p.org,
        '--project',
        p.project,
        '--app',
        'rn-app',
        '--create',
      ],
      { cwd: p.dir, env: p.env },
    );
    expect(r.code).toBe(0);
    expect(r.out.match(/<meta-data /g)).toHaveLength(5);
    expect(r.out.match(/<key>OTA/g)).toHaveLength(5);
    const raw = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
    expect(r.out).toContain(
      `<meta-data android:name="dev.ota.publicKey" android:value="${raw}" />`,
    );
    expect(r.out).toContain(`<key>OTAPublicKey</key><string>${raw}</string>`);
  });

  test('neither Expo nor React Native → exit 1 and no ota.json', async () => {
    const p = await makeProject(server, 'expo', { app: false, writeConfig: false });
    const dir = mkdtempSync(path.join(tmpdir(), 'ota-none-'));
    writeFileSync(path.join(dir, 'package.json'), '{"name":"web","dependencies":{"react":"19"}}');
    const r = await ota(
      [
        'init',
        '--server',
        server.url,
        '--org',
        p.org,
        '--project',
        p.project,
        '--app',
        'web-app',
        '--create',
      ],
      {
        cwd: dir,
        env: p.env,
      },
    );
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/Expo or React Native/);
    expect(existsSync(path.join(dir, 'ota.json'))).toBe(false);
  });

  test('refuses to replace ota.json without --force', async () => {
    const p = await makeProject(server, 'expo');
    const args = [
      'init',
      '--server',
      server.url,
      '--org',
      p.org,
      '--project',
      p.project,
      '--app',
      p.app,
    ];
    const r = await ota(args, { cwd: p.dir, env: p.env });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/--force/);
    expect((await ota([...args, '--force'], { cwd: p.dir, env: p.env })).code).toBe(0);
  });

  test('an existing app is picked with --app; its platforms come from the server', async () => {
    const p = await makeProject(server, 'expo', { platforms: ['ios'], writeConfig: false });
    const r = await ota(
      ['init', '--server', server.url, '--org', p.org, '--project', p.project, '--app', p.app],
      {
        cwd: p.dir,
        env: p.env,
      },
    );
    expect(r.code).toBe(0);
    expect(readConfig(p.dir).platforms).toEqual(['ios']);
    expect(r.out).toContain(`/v1/expo/${p.appId}/manifest`);
  });

  test('an app of another framework is refused', async () => {
    const p = await makeProject(server, 'react-native', { writeConfig: false });
    const expoDir = (await makeProject(server, 'expo', { app: false, writeConfig: false })).dir;
    const r = await ota(
      ['init', '--server', server.url, '--org', p.org, '--project', p.project, '--app', p.app],
      {
        cwd: expoDir,
        env: p.env,
      },
    );
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/react-native/);
  });

  test('without --server it uses the one server you are logged in to', async () => {
    const p = await makeProject(server, 'expo', { writeConfig: false });
    const { saveToken } = await import('../src/core/credentials.js');
    const env = { ...p.env, OTA_TOKEN: '' };
    saveToken(env, server.url, p.token, new Date(Date.now() + 60_000));
    const r = await ota(['init', '--org', p.org, '--project', p.project, '--app', p.app], {
      cwd: p.dir,
      env,
    });
    expect(r.err).not.toMatch(/error:/);
    expect(readConfig(p.dir).server).toBe(server.url);
  });

  test('without flags it asks, choosing by slug', async () => {
    const p = await makeProject(server, 'expo', { writeConfig: false });
    const r = await ota(['init', '--server', server.url], {
      cwd: p.dir,
      env: p.env,
      answers: [p.org, p.project, p.app],
    });
    expect(r.code).toBe(0);
    expect(readConfig(p.dir).app).toBe(p.app);
  });
});

describe('ota init: crash reporting (@ota/observability)', () => {
  const withObs = (dir: string) => {
    const file = path.join(dir, 'package.json');
    const pkg = JSON.parse(readFileSync(file, 'utf8'));
    pkg.dependencies['@ota/observability'] = '0.0.0';
    writeFileSync(file, JSON.stringify(pkg));
  };
  const appOf = (p: { org: string; project: string; app: string; token: string }) =>
    server.call<{ id: string; ingestKey: string }>(
      'GET',
      `/v1/orgs/${p.org}/projects/${p.project}/apps/${p.app}`,
      { token: p.token },
    );
  const initArgs = (p: { org: string; project: string; app: string }) => [
    'init',
    '--server',
    server.url,
    '--org',
    p.org,
    '--project',
    p.project,
    '--app',
    p.app,
  ];
  const appJson = (dir: string, plugins: unknown[]) =>
    writeFileSync(
      path.join(dir, 'app.json'),
      JSON.stringify({ expo: { name: 'Fixture', plugins } }, null, 2),
    );
  const pluginsOf = (dir: string) =>
    JSON.parse(readFileSync(path.join(dir, 'app.json'), 'utf8')).expo.plugins as unknown[];

  test('React Native with the package → the ingest key line with the other native values', async () => {
    const p = await makeProject(server, 'react-native', { writeConfig: false });
    withObs(p.dir);
    const r = await ota(initArgs(p), { cwd: p.dir, env: p.env });
    expect(r.code).toBe(0);
    const { ingestKey } = await appOf(p);
    expect(ingestKey).toMatch(/^oik_/);
    expect(r.out).toContain(
      `<meta-data android:name="dev.ota.ingestKey" android:value="${ingestKey}" />`,
    );
    expect(r.out).toContain(`<key>OTAIngestKey</key><string>${ingestKey}</string>`);
  });

  test('Expo with the package → app.json plugins gets @ota/observability with key, app id and server', async () => {
    const p = await makeProject(server, 'expo', { writeConfig: false });
    withObs(p.dir);
    appJson(p.dir, ['expo-router']);
    const r = await ota(initArgs(p), { cwd: p.dir, env: p.env });
    expect(r.code).toBe(0);
    const app = await appOf(p);
    expect(pluginsOf(p.dir)).toEqual([
      'expo-router',
      ['@ota/observability', { ingestKey: app.ingestKey, appId: app.id, serverUrl: server.url }],
    ]);
    expect(r.err).toMatch(/app\.json/);
  });

  test('Expo plugin with an old key → updated, still one entry', async () => {
    const p = await makeProject(server, 'expo', { writeConfig: false });
    withObs(p.dir);
    appJson(p.dir, [
      ['@ota/observability', { ingestKey: 'oik_old', appId: 'app_old', serverUrl: 'http://old' }],
    ]);
    expect((await ota(initArgs(p), { cwd: p.dir, env: p.env })).code).toBe(0);
    const app = await appOf(p);
    expect(pluginsOf(p.dir)).toEqual([
      ['@ota/observability', { ingestKey: app.ingestKey, appId: app.id, serverUrl: server.url }],
    ]);
  });

  test('without the package → app.json untouched and no ingest key printed', async () => {
    const p = await makeProject(server, 'expo', { writeConfig: false });
    appJson(p.dir, ['expo-router']);
    const before = readFileSync(path.join(p.dir, 'app.json'), 'utf8');
    const r = await ota(initArgs(p), { cwd: p.dir, env: p.env });
    expect(r.code).toBe(0);
    expect(readFileSync(path.join(p.dir, 'app.json'), 'utf8')).toBe(before);
    expect(r.out + r.err).not.toMatch(/oik_|ingestKey|observability/);
  });
});
