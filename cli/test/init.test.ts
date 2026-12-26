import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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

  test('a React Native folder → framework react-native and the build-5 note', async () => {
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
    expect(r.err).toMatch(/build 5/i);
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
