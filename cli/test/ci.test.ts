import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { ciTokenRequest } from '../src/commands/ci.js';
import { githubWorkflow } from '../src/templates/github-workflow.js';
import { ota } from './helpers/cli.js';
import { makeProject } from './helpers/project.js';
import { testServer } from './helpers/server.js';

const server = testServer();
const WF = '.github/workflows/ota-release.yml';

describe('github workflow template', () => {
  const wf = githubWorkflow({
    cliRef: 'abc123',
    branch: 'main',
    deploy: 'production',
    packageManager: 'pnpm',
    appDir: '.',
  });

  test('checks out ota-update at OTA_CLI_REF, builds the CLI and runs release --deploy', () => {
    expect(wf).toContain('OTA_CLI_REF: abc123');
    expect(wf).toContain('repository: Karthick-intecai/ota-update');
    expect(wf).toContain('ref: ${{ env.OTA_CLI_REF }}');
    expect(wf).toContain('pnpm --filter @ota/cli build');
    expect(wf).toContain(
      'node "$GITHUB_WORKSPACE/.ota-cli/cli/dist/index.js" release --deploy production',
    );
    expect(wf).toContain('branches: [main]');
  });

  test('reads OTA_TOKEN and OTA_SIGNING_KEY from secrets', () => {
    expect(wf).toContain('OTA_TOKEN: ${{ secrets.OTA_TOKEN }}');
    expect(wf).toContain('OTA_SIGNING_KEY: ${{ secrets.OTA_SIGNING_KEY }}');
  });

  test('installs the app with its own package manager', () => {
    expect(
      githubWorkflow({
        cliRef: 'x',
        branch: 'main',
        deploy: 'production',
        packageManager: 'npm',
        appDir: '.',
      }),
    ).toContain('npm ci');
    expect(
      githubWorkflow({
        cliRef: 'x',
        branch: 'main',
        deploy: 'production',
        packageManager: 'yarn',
        appDir: '.',
      }),
    ).toContain('yarn install --frozen-lockfile');
    expect(wf).toContain('pnpm install --frozen-lockfile');
  });
});

describe('ciTokenRequest', () => {
  test('publish and read on each environment', () => {
    expect(ciTokenRequest('my-app', ['staging', 'production'], 90)).toEqual({
      name: 'GitHub Actions (my-app)',
      expiresInDays: 90,
      scopes: [
        { env: 'staging', actions: ['read', 'publish'] },
        { env: 'production', actions: ['read', 'publish'] },
      ],
    });
  });
});

describe('ota ci github', () => {
  test('writes the workflow; a login token can’t mint CI tokens, so it says how to get one', async () => {
    const p = await makeProject(server, 'expo');
    await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
    const r = await ota(['ci', 'github'], { cwd: p.dir, env: p.env });
    expect(r.code).toBe(0);
    const wf = readFileSync(path.join(p.dir, WF), 'utf8');
    expect(wf).toContain('release --deploy production');
    expect(r.err).toMatch(/dashboard/);
    expect(r.err).toMatch(/OTA_TOKEN/);
    expect(r.err).toContain('gh secret set OTA_SIGNING_KEY < keys/ota-main-private.pem');
    expect(r.out + r.err).not.toMatch(/PRIVATE KEY/);
  });

  test('--env staging deploys to staging', async () => {
    const p = await makeProject(server, 'expo');
    await ota(['ci', 'github', '--env', 'staging'], { cwd: p.dir, env: p.env });
    expect(readFileSync(path.join(p.dir, WF), 'utf8')).toContain('release --deploy staging');
  });

  test('refuses to replace the workflow without --force', async () => {
    const p = await makeProject(server, 'expo');
    expect((await ota(['ci', 'github'], { cwd: p.dir, env: p.env })).code).toBe(0);
    writeFileSync(path.join(p.dir, WF), 'mine');
    const r = await ota(['ci', 'github'], { cwd: p.dir, env: p.env });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/--force/);
    expect(readFileSync(path.join(p.dir, WF), 'utf8')).toBe('mine');
    expect((await ota(['ci', 'github', '--force'], { cwd: p.dir, env: p.env })).code).toBe(0);
    expect(existsSync(path.join(p.dir, WF))).toBe(true);
  });
});
