import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { githubWorkflow } from '../src/templates/github-workflow.js';
import { configHome, ota } from './helpers/cli.js';
import { makeProject } from './helpers/project.js';
import { testServer } from './helpers/server.js';

const server = testServer();

describe('ordinary mistakes give an error line, not a stack trace', () => {
  test('login against a server that answers HTML', async () => {
    const html = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><title>dashboard</title>');
    });
    await new Promise<void>((r) => html.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(html.address() as AddressInfo).port}`;
    try {
      const r = await ota(['login', '--server', url, '--no-browser']);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/^error: .*not an OTA server|^error: /m);
      expect(r.err).not.toMatch(/at .*\.js:\d+/);
    } finally {
      html.close();
    }
  });

  test('a corrupt credentials file', async () => {
    const home = configHome();
    mkdirSync(path.join(home, 'ota'), { recursive: true });
    writeFileSync(path.join(home, 'ota', 'credentials.json'), '{not json');
    const r = await ota(['logout', '--server', 'http://x'], { env: { XDG_CONFIG_HOME: home } });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^error: .*credentials\.json/m);
  });

  test('react-native --from a folder that does not exist', async () => {
    const p = await makeProject(server, 'react-native');
    await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
    const r = await ota(['release', '--from', 'no-such-dir'], { cwd: p.dir, env: p.env });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/no-such-dir/);
  });
});

describe('partial release --deploy', () => {
  test('the recovery hint names the same target, never production by default', async () => {
    const p = await makeProject(server, 'expo', { platforms: ['android', 'ios'] });
    await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
    const r = await ota(['release', '--from', 'dist', '--deploy', 'staging', '--rollout', '10'], {
      cwd: p.dir,
      env: p.env,
    });
    expect(r.code).toBe(1);
    const id = /^android (\S+)$/m.exec(r.out)![1];
    expect(r.err).toContain(`ota deploy ${id} --env staging --channel default --rollout 10`);
  });
});

describe('ota keys init on a cloned repo', () => {
  test('refuses when the key id is already on the server, and leaves the committed files alone', async () => {
    const p = await makeProject(server, 'expo');
    await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
    const cert = readFileSync(path.join(p.dir, 'keys/ota-main-certificate.pem'), 'utf8');
    rmSync(path.join(p.dir, 'keys/ota-main-private.pem')); // a teammate's clone has no private key
    const r = await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/already registered|already has a key "main"/);
    expect(readFileSync(path.join(p.dir, 'keys/ota-main-certificate.pem'), 'utf8')).toBe(cert);
  });
});

describe('deployment commands attempt every platform', () => {
  test('a platform without a runtime is reported and the other platform still runs', async () => {
    const p = await makeProject(server, 'react-native', { platforms: ['ios', 'android'] });
    const r = await ota(['rollback'], { cwd: p.dir, env: p.env });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/ios/);
    expect(r.err).toMatch(/Nothing is deployed to production\/default android 2\.0\.0/);
  });
});

describe('github workflow', () => {
  test('runs one release at a time with read-only repo access', () => {
    const wf = githubWorkflow({
      cliRef: 'x',
      branch: 'main',
      deploy: 'production',
      packageManager: 'npm',
      appDir: '.',
    });
    expect(wf).toContain(
      'concurrency:\n  group: ota-release-${{ github.ref }}\n  cancel-in-progress: false',
    );
    expect(wf).toContain('permissions:\n  contents: read');
  });

  test('in a monorepo it is written at the git root and runs in the app folder', async () => {
    const p = await makeProject(server, 'expo');
    const root = path.dirname(p.dir);
    execFileSync('git', ['init', '-q', root]);
    const r = await ota(['ci', 'github'], { cwd: p.dir, env: p.env });
    expect(r.code).toBe(0);
    const wf = readFileSync(path.join(root, '.github/workflows/ota-release.yml'), 'utf8');
    expect(wf).toContain('working-directory: app');
    expect(wf).toContain(
      'node "$GITHUB_WORKSPACE/.ota-cli/cli/dist/index.js" release --deploy production',
    );
  });

  test('outside a git repo it is written next to ota.json', async () => {
    const p = await makeProject(server, 'expo');
    expect(mkdtempSync(path.join(tmpdir(), 'x'))).toBeTruthy();
    expect((await ota(['ci', 'github'], { cwd: p.dir, env: p.env })).code).toBe(0);
    expect(readFileSync(path.join(p.dir, '.github/workflows/ota-release.yml'), 'utf8')).toContain(
      'working-directory: .',
    );
  });
});
