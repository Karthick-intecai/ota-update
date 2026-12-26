/**
 * Phase 2.6 end-to-end run (spec §7): a new user signs up in the browser, creates an org, a
 * project and a React Native app; the `ota` CLI logs in (approved in the dashboard), makes a key
 * and publishes two releases; the dashboard deploys them, 20 simulated phones check in to fill
 * the funnel, and the rollout, pause, resume and production rollback are driven from the
 * deployment card. Then an invitation and a CI token. Screenshots go to the evidence folder.
 */
import { expect, test, type Page } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { API } from '../playwright.config';

const ROOT = path.resolve(__dirname, '../..');
const EVID = path.join(ROOT, 'docs/research/poc/phase-2-6-dashboard-e2e');
const MAILPIT = 'http://localhost:8025';
const OTA = path.join(ROOT, 'cli/dist/index.js');
const RUNTIME = '2.0.0'; // from the fixture's AndroidManifest meta-data

const run = Date.now().toString(36);
const ORG = `e2e-${run}`;
const EMAIL = `owner-${run}@e2e.example`;
const PASSWORD = 'e2e-password-123';

mkdirSync(EVID, { recursive: true });
let shot = 0;
async function snap(page: Page, name: string) {
  shot += 1;
  await page.screenshot({
    path: path.join(EVID, `${String(shot).padStart(2, '0')}-${name}.png`),
    fullPage: true,
  });
}

async function verificationLink(email: string): Promise<string> {
  for (let i = 0; i < 60; i++) {
    const list = (await (await fetch(`${MAILPIT}/api/v1/search?query=to:${email}`)).json()) as {
      messages: { ID: string }[];
    };
    if (list.messages.length) {
      const msg = (await (
        await fetch(`${MAILPIT}/api/v1/message/${list.messages[0]!.ID}`)
      ).json()) as { Text: string };
      const link = /https?:\/\/\S*verify-email\S*/.exec(msg.Text)?.[0];
      if (link) return link;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`no verification email for ${email}`);
}

// The CLI runs in a copy of its React Native fixture, with its own config dir (never ~/.config).
const work = mkdtempSync(path.join(tmpdir(), 'ota-dash-e2e-'));
const APP_DIR = path.join(work, 'rn-app');
cpSync(path.join(ROOT, 'cli/test/fixtures/rn-app'), APP_DIR, { recursive: true });
const cliEnv = { ...process.env, XDG_CONFIG_HOME: path.join(work, 'config'), OTA_TOKEN: '' };
const ota = (...args: string[]) =>
  execFileSync('node', [OTA, ...args], { cwd: APP_DIR, env: cliEnv, encoding: 'utf8' });

interface Check {
  kind?: string;
  id?: string;
}
async function check(appId: string, deviceId: string, current?: string): Promise<Check> {
  const q = new URLSearchParams({
    platform: 'android',
    runtimeVersion: RUNTIME,
    deviceId,
    channel: 'production',
    ...(current && { currentUpdateId: current }),
  });
  const res = await fetch(`${API}/v1/native/${appId}/manifest?${q}`);
  if (res.status === 204) return {};
  const body = (await res.json()) as { kind: string; payload: string };
  const payload = JSON.parse(Buffer.from(body.payload, 'base64').toString('utf8')) as {
    id?: string;
  };
  return { kind: body.kind, id: payload.id };
}

test('the dashboard flow, end to end', async ({ page }) => {
  // 1. Sign up, verify by email, sign in.
  await page.goto('/sign-up');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Name').fill('E2E Owner');
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign up' }).click();
  await page.goto(await verificationLink(EMAIL));
  await page.goto('/sign-in');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();

  // 2. No org yet → welcome → create one → its projects page.
  await page.waitForURL('**/welcome');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Organization name').fill(ORG);
  await page.getByLabel('Slug').fill(ORG);
  await page.getByRole('button', { name: 'Create organization' }).click();
  await page.waitForURL(`**/o/${ORG}`);
  // Wait for the client to load (hydrated) before typing, or a native submit reloads the page.
  await expect(page.getByText('No projects yet. Create one below.')).toBeVisible();
  await page.getByLabel('Name').fill('Shop');
  await page.getByLabel('Slug').fill('shop');
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('link', { name: 'Shop' }).click();
  await snap(page, 'projects-and-apps');

  // 3. A React Native app on Android.
  await expect(page.getByText(/No apps yet/)).toBeVisible();
  await page.getByLabel('Name').fill('Shop app');
  await page.getByLabel('Slug').fill('rn-app');
  await page.getByLabel('iOS').uncheck();
  await page.getByRole('button', { name: 'Create app' }).click();
  await expect(page.getByRole('link', { name: 'Shop app' })).toBeVisible();

  // 4. `ota login`, approved in the dashboard; init, keys, two releases.
  const login = spawn('node', [OTA, 'login', '--server', API, '--no-browser'], {
    cwd: APP_DIR,
    env: cliEnv,
  });
  let loginOut = '';
  login.stderr.on('data', (d) => (loginOut += String(d)));
  login.stdout.on('data', (d) => (loginOut += String(d)));
  const code = await expect
    .poll(() => /[A-Z0-9]{4}-[A-Z0-9]{4}/.exec(loginOut)?.[0], { timeout: 30_000 })
    .toBeTruthy()
    .then(() => /[A-Z0-9]{4}-[A-Z0-9]{4}/.exec(loginOut)![0]);
  await page.goto('/device');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Code shown in your terminal').fill(code);
  await page.getByRole('button', { name: 'Approve' }).click();
  const loginExit = await new Promise<number | null>((r) => login.on('exit', r));
  expect(loginExit, loginOut).toBe(0);

  const init = ota('init', '--org', ORG, '--project', 'shop', '--app', 'rn-app');
  const appId = /app_[a-z0-9]+/.exec(init)?.[0];
  expect(appId, init).toBeTruthy();
  ota('keys', 'init');
  const r1 = ota('release', '--from', 'bundle-android', '--message', 'First release').trim();
  appendFileSync(path.join(APP_DIR, 'bundle-android/index.android.bundle'), '\n// v2\n');
  const r2 = ota('release', '--from', 'bundle-android', '--message', 'New checkout flow').trim();
  const R1 = r1.split(' ')[1]!;
  const R2 = r2.split(' ')[1]!;

  // 5. The app page: deploy R1 at 100%, then R2 at 50%, from the release table.
  const appPath = `/o/${ORG}/p/shop/a/rn-app`;
  await page.goto(appPath);
  async function deploy(message: string, rollout: string) {
    const row = page.getByRole('row').filter({ hasText: message });
    await row.getByRole('button', { name: 'Deploy…' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('option', { name: 'production / default' })).toBeAttached();
    await dialog.getByLabel('Environment and channel').selectOption('production/default');
    await dialog.getByLabel(/to deploy to production/).fill('default');
    await dialog.getByLabel('Rollout %').fill(rollout);
    await dialog.getByRole('button', { name: 'Deploy', exact: true }).click();
    await expect(dialog).toBeHidden();
  }
  await deploy('First release', '100');
  await deploy('New checkout flow', '50');
  const card = page.locator('article').filter({ hasText: 'production / default' });
  await expect(card.getByText('About 50% of phones get this release.')).toBeVisible();

  // 6. Twenty phones check in, then check again running what they were offered.
  let onR2 = 0;
  for (let i = 0; i < 20; i++) {
    const device = `e2e-${run}-${i}`;
    const offered = await check(appId!, device);
    expect(offered.kind).toBe('release');
    if (offered.id === R2) onR2 += 1;
    await check(appId!, device, offered.id);
  }
  expect(onR2).toBeGreaterThan(0);
  await page.reload();
  await expect(card.getByText('About 50% of phones get this release.')).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'First release' })).toBeVisible();
  await snap(page, 'app-page');

  // 7. Release detail of R2: the funnel has offered and running phones.
  await page.goto(`${appPath}/r/${R2}`);
  const offeredMeter = page.getByRole('meter', { name: 'Offered' });
  await expect(offeredMeter).toHaveAttribute('aria-valuetext', String(onR2));
  await expect(page.getByRole('meter', { name: 'Running' })).toHaveAttribute(
    'aria-valuetext',
    String(onR2),
  );
  await snap(page, 'release-detail');

  // 8. Rollout to 100% with Apply, Pause, Resume, then the production rollback.
  await page.goto(appPath);
  await card.getByRole('slider').fill('100');
  await expect(card.getByText(/press Apply/)).toBeVisible();
  await card.getByRole('button', { name: 'Apply' }).click();
  await expect(card.getByText('About 100% of phones get this release.')).toBeVisible();
  await card.getByRole('button', { name: 'Pause' }).click();
  await expect(card.getByText('Paused', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: 'Resume' }).click();
  await expect(card.getByText('Live', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: 'Rollback…' }).click();
  const confirm = page.getByRole('dialog', { name: 'Roll back production / default?' });
  await expect(confirm.getByRole('button', { name: 'Roll back' })).toBeDisabled();
  await snap(page, 'rollback-dialog');
  await confirm.getByLabel(/to confirm/).fill('default');
  await confirm.getByRole('button', { name: 'Roll back' }).click();
  await expect(card.getByText('Rolled back', { exact: true })).toBeVisible();
  expect((await check(appId!, `e2e-${run}-0`, R2)).kind).toBe('rollback');
  await snap(page, 'after-rollback');

  // 9. Team: invite someone.
  await page.goto(`/o/${ORG}/settings/team`);
  await page.getByLabel('Email').fill(`teammate-${run}@e2e.example`);
  await page.getByLabel('Invite role').selectOption('developer');
  await page.getByRole('button', { name: 'Send invitation' }).click();
  await expect(page.getByText(`teammate-${run}@e2e.example`)).toBeVisible();
  await snap(page, 'team');

  // 10. A CI token (the sign-in above is fresh), shown once.
  await page.goto(`/o/${ORG}/p/shop/settings`);
  await page.getByLabel('Token name').fill('github-actions');
  await page.getByLabel('production publish').check();
  await page.getByRole('button', { name: 'Create token' }).click();
  await expect(page.getByText('Copy your new token now')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'github-actions', exact: true })).toBeVisible();
  // The evidence screenshot is taken after "Done", so the token value isn't saved in the repo.
  await page.getByRole('button', { name: 'Done' }).click();
  await snap(page, 'ci-tokens');
  expect(R1).not.toBe(R2);
});
