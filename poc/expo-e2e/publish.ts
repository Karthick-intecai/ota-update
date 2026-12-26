// Phase 2.3 device run (throwaway until the CLI, build 4): drives the real server's API the way
// the CLI will — sign in, create an Expo app, publish customer-signed releases, deploy, roll back.
//   node poc/expo-e2e/publish.ts setup            → prints the app's public id
//   node poc/expo-e2e/publish.ts release          → exports sdk-58, publishes, deploys; prints "<id> <launch sha>"
//   node poc/expo-e2e/publish.ts rollback
// State (session cookie, app URL) lives in $E2E_STATE. The RSA private key is POC 1's git-ignored
// poc/expo-server/keys/private-key.pem; it never leaves this machine.
import { execFileSync } from 'node:child_process';
import { sign } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mapExport } from '../adapter-expo/src/map-export.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');
const APP_DIR = path.join(ROOT, 'poc/expo-apps/sdk-58');
const KEYS = path.join(ROOT, 'poc/expo-server/keys');
const API = process.env.OTA_API ?? 'http://localhost:4000';
const MAILPIT = process.env.MAILPIT ?? 'http://localhost:8025';
const DASHBOARD = process.env.OTA_DASHBOARD ?? 'http://localhost:3000';
const STATE = process.env.E2E_STATE ?? path.join(tmpdir(), 'ota-expo-e2e.json');
const PLATFORM = 'android';

interface State {
  cookie: string;
  appUrl: string;
  publicId: string;
}

const log = (msg: string) => process.stderr.write(`${msg}\n`);

async function api(
  method: string,
  url: string,
  opts: { cookie?: string; body?: unknown } = {},
): Promise<Response> {
  const res = await fetch(`${API}${url}`, {
    method,
    redirect: 'manual',
    headers: {
      origin: DASHBOARD,
      ...(opts.cookie && { cookie: opts.cookie }),
      ...(opts.body !== undefined && { 'content-type': 'application/json' }),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  if (res.status >= 400) throw new Error(`${method} ${url} → ${res.status} ${await res.text()}`);
  return res;
}

async function verificationLink(email: string): Promise<string> {
  for (let i = 0; i < 30; i++) {
    const list = (await (await fetch(`${MAILPIT}/api/v1/search?query=to:${email}`)).json()) as {
      messages: { ID: string }[];
    };
    if (list.messages.length) {
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${list.messages[0]!.ID}`)).json()) as {
        Text: string;
      };
      const link = /https?:\/\/\S*verify-email\S*/.exec(msg.Text)?.[0];
      if (link) return link;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`no verification email for ${email}`);
}

async function setup(): Promise<void> {
  const stamp = Date.now().toString(36);
  const email = `e2e-${stamp}@example.com`;
  const password = 'e2e-password-123';
  await api('POST', '/api/auth/sign-up/email', { body: { email, password, name: 'E2E' } });
  await fetch(await verificationLink(email), { redirect: 'manual' });
  const signIn = await api('POST', '/api/auth/sign-in/email', { body: { email, password } });
  const cookie = signIn.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const org = `e2e-${stamp}`;
  await api('POST', '/v1/orgs', { cookie, body: { name: 'E2E', slug: org } });
  await api('POST', `/v1/orgs/${org}/projects`, { cookie, body: { name: 'Shop', slug: 'shop' } });
  await api('POST', `/v1/orgs/${org}/projects/shop/apps`, {
    cookie,
    body: { name: 'SDK 58', slug: 'sdk58', framework: 'expo', platforms: [PLATFORM] },
  });
  const appUrl = `/v1/orgs/${org}/projects/shop/apps/sdk58`;
  await api('POST', `${appUrl}/keys`, {
    cookie,
    body: {
      algorithm: 'rsa-v1_5-sha256',
      keyId: 'main',
      publicKey: readFileSync(path.join(KEYS, 'public-key.pem'), 'utf8'),
    },
  });
  const publicId = ((await (await api('GET', appUrl, { cookie })).json()) as { id: string }).id;
  writeFileSync(STATE, JSON.stringify({ cookie, appUrl, publicId } satisfies State));
  log(`org ${org}, app ${publicId}`);
  console.log(publicId);
}

const state = (): State => JSON.parse(readFileSync(STATE, 'utf8')) as State;
const b64url = (hex: string) => Buffer.from(hex, 'hex').toString('base64url');
const rsaSign = (bytes: Buffer) =>
  sign('sha256', bytes, readFileSync(path.join(KEYS, 'private-key.pem'), 'utf8')).toString('base64');

async function release(): Promise<void> {
  const { cookie, appUrl } = state();
  const out = path.join(mkdtempSync(path.join(tmpdir(), 'ota-e2e-export-')), 'dist');
  execFileSync('npx', ['expo', 'export', '--platform', PLATFORM, '--output-dir', out], {
    cwd: APP_DIR,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const cfg = JSON.parse(
    execFileSync('npx', ['expo', 'config', '--json', '--type', 'public'], { cwd: APP_DIR }).toString(),
  ) as Record<string, unknown>;
  const set = await mapExport(out, cfg, PLATFORM, String(cfg.runtimeVersion));
  const files = set.files.map(({ localPath: _l, ...f }) => f);
  const draft = (await (
    await api('POST', `${appUrl}/releases`, {
      cookie,
      body: { platform: PLATFORM, runtimeVersion: set.runtimeId, files },
    })
  ).json()) as {
    id: string;
    createdAt: string;
    assetBaseUrl: string;
    uploads: { sha256: string; url: string; headers: Record<string, string> }[];
  };
  for (const u of draft.uploads) {
    const f = set.files.find((x) => x.sha256 === u.sha256)!;
    const put = await fetch(u.url, {
      method: 'PUT',
      body: new Uint8Array(readFileSync(f.localPath)),
      headers: u.headers,
    });
    if (!put.ok) throw new Error(`upload ${f.path} → ${put.status}`);
  }
  const asset = (f: (typeof files)[number]) => ({
    hash: b64url(f.sha256),
    key: f.sha256,
    contentType: f.contentType,
    fileExtension: path.extname(f.path) || undefined,
    url: `${draft.assetBaseUrl}/${f.sha256}`,
  });
  const launch = files.find((f) => f.role === 'launch')!;
  const description = Buffer.from(
    JSON.stringify({
      id: draft.id,
      createdAt: draft.createdAt,
      runtimeVersion: set.runtimeId,
      launchAsset: asset(launch),
      assets: files.filter((f) => f.role === 'asset').map(asset),
      metadata: {},
      extra: { expoClient: cfg },
    }),
  );
  const commitTime = new Date(new Date(draft.createdAt).getTime() + 1).toISOString();
  const rollback = Buffer.from(
    JSON.stringify({ type: 'rollBackToEmbedded', parameters: { commitTime } }),
  );
  await api('POST', `${appUrl}/releases/${draft.id}/commit`, {
    cookie,
    body: {
      keyId: 'main',
      description: description.toString('base64'),
      descriptionSignature: rsaSign(description),
      rollback: rollback.toString('base64'),
      rollbackSignature: rsaSign(rollback),
    },
  });
  await api('PUT', `${deploymentUrl(appUrl, set.runtimeId)}`, {
    cookie,
    body: { releaseId: draft.id, rolloutPercent: 100 },
  });
  log(`released and deployed ${draft.id} (${files.length} files, ${draft.uploads.length} uploaded)`);
  console.log(`${draft.id} ${launch.sha256}`);
}

const deploymentUrl = (appUrl: string, runtime: string) =>
  `${appUrl}/environments/production/channels/default/deployments/${PLATFORM}/${runtime}`;

async function rollbackCmd(): Promise<void> {
  const { cookie, appUrl } = state();
  await api('POST', `${deploymentUrl(appUrl, 'poc-1')}/rollback`, { cookie, body: {} });
  log('rolled back to embedded');
}

const cmd = process.argv[2];
const run = { setup, release, rollback: rollbackCmd }[cmd ?? ''];
if (!run) {
  log('usage: publish.ts <setup|release|rollback>');
  process.exit(2);
}
await run();
