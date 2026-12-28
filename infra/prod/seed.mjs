// Seeds a running stack for the restore test: a verified user, an org/project, a React Native app
// with one committed release (made with the real `ota` CLI). Prints JSON with what to check later.
// Usage: node infra/prod/seed.mjs <api url> <dashboard url> <mailpit url>
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [API, DASH, MAILPIT] = process.argv.slice(2);
if (!API || !DASH || !MAILPIT) throw new Error('usage: seed.mjs <api> <dashboard> <mailpit>');
const ROOT = path.resolve(import.meta.dirname, '../..');
const OTA = path.join(ROOT, 'cli/dist/index.js');
const id = randomBytes(4).toString('hex');
const email = `seed-${id}@example.com`;
const password = `Seed-${randomBytes(9).toString('hex')}`;
const org = `seed-${id}`;
let cookie = '';

async function call(method, url, body) {
  const res = await fetch(`${API}${url}`, {
    method,
    redirect: 'manual',
    headers: { origin: DASH, 'content-type': 'application/json', ...(cookie && { cookie }) },
    body: body && JSON.stringify(body),
  });
  const set = res.headers.getSetCookie?.() ?? [];
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

async function verificationLink() {
  for (let i = 0; i < 60; i++) {
    const list = await (await fetch(`${MAILPIT}/api/v1/search?query=to:${email}`)).json();
    if (list.messages?.length) {
      const msg = await (await fetch(`${MAILPIT}/api/v1/message/${list.messages[0].ID}`)).json();
      const link = /https?:\/\/\S*verify-email\S*/.exec(msg.Text)?.[0];
      if (link) return link;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`no verification email for ${email}`);
}

await call('POST', '/api/auth/sign-up/email', { name: 'Seed User', email, password });
await fetch(await verificationLink(), { redirect: 'manual' });
await call('POST', '/api/auth/sign-in/email', { email, password });
await call('POST', '/v1/orgs', { name: `Seed ${id}`, slug: org });
await call('POST', `/v1/orgs/${org}/projects`, { name: 'Seed', slug: 'seed' });

// The CLI, in a copy of its React Native fixture with its own config dir.
const work = mkdtempSync(path.join(tmpdir(), 'ota-seed-'));
const appDir = path.join(work, 'rn-app');
cpSync(path.join(ROOT, 'cli/test/fixtures/rn-app'), appDir, { recursive: true });
const env = { ...process.env, XDG_CONFIG_HOME: path.join(work, 'config'), OTA_TOKEN: '' };
const ota = (...args) => execFileSync('node', [OTA, ...args], { cwd: appDir, env, encoding: 'utf8' });
try {
  const login = spawn('node', [OTA, 'login', '--server', API, '--no-browser'], { cwd: appDir, env });
  let out = '';
  login.stdout.on('data', (d) => (out += d));
  login.stderr.on('data', (d) => (out += d));
  let code;
  for (let i = 0; i < 60 && !code; i++) {
    code = /[A-Z0-9]{4}-[A-Z0-9]{4}/.exec(out)?.[0];
    if (!code) await new Promise((r) => setTimeout(r, 500));
  }
  if (!code) throw new Error(`no login code: ${out}`);
  await call('POST', '/v1/device/approve', { user_code: code, decision: 'approve' });
  const exit = await new Promise((r) => login.on('exit', r));
  if (exit !== 0) throw new Error(`ota login failed: ${out}`);

  const init = ota('init', '--org', org, '--project', 'seed', '--app', 'rn-app', '--create');
  const appId = /app_[a-z0-9]+/.exec(init)?.[0];
  // With a key safe the new app already has a managed key ("managed" in ota.json): nothing to
  // create. Without one, make a key on disk the old way.
  const config = JSON.parse(readFileSync(path.join(appDir, 'ota.json'), 'utf8'));
  if (config.signing?.custody !== 'managed') ota('keys', 'init');
  const releaseId = ota('release', '--platform', 'android', '--from', 'bundle-android', '--message', 'seed').trim().split(' ')[1];
  const launch = readFileSync(path.join(appDir, 'bundle-android/index.android.bundle'));
  const launchSha = createHash('sha256').update(launch).digest('hex');
  console.log(JSON.stringify({ email, password, org, appId, releaseId, launchSha }));
} finally {
  rmSync(work, { recursive: true, force: true });
}
