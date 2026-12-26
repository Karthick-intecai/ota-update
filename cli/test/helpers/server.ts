import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { inject } from 'vitest';

const SERVER_DIR = fileURLToPath(new URL('../../../server/', import.meta.url));
const MAILPIT = 'http://127.0.0.1:8025';
const DASHBOARD = 'http://localhost:3000';

export interface TestServer {
  url: string;
  /** A verified, signed-in user: their session cookie. */
  user(email?: string): Promise<{ email: string; cookie: string }>;
  /** A personal token for a signed-in user (device flow, approved with their cookie). */
  token(cookie: string): Promise<string>;
  /** Approves (or denies) a device-login user code with a session cookie. */
  decide(cookie: string, userCode: string, decision: 'approve' | 'deny'): Promise<void>;
  /** A request with a session cookie or bearer token; throws on a non-2xx status. */
  call<T>(
    method: string,
    path: string,
    auth: { cookie?: string; token?: string },
    body?: unknown,
  ): Promise<T>;
}

/** A random TEST-NET-3 address, so per-IP rate limits never trip across tests. */
const fakeIp = () => `203.0.113.${1 + Math.floor(Math.random() * 254)}`;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      const port = typeof a === 'object' && a ? a.port : 0;
      s.close(() => resolve(port));
    });
  });
}

/** Starts the real server (server/test/helpers/cli-server.ts) on database ota_cli_test. */
export async function startServer(): Promise<{ url: string; close(): Promise<void> }> {
  const port = await freePort();
  const child: ChildProcess = spawn(
    process.execPath,
    ['-r', '@swc-node/register', 'test/helpers/cli-server.ts'],
    {
      cwd: SERVER_DIR,
      env: { ...process.env, CLI_TEST_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let errOut = '';
  child.stderr!.on('data', (d: Buffer) => (errOut += d.toString()));
  const url = await new Promise<string>((resolve, reject) => {
    let out = '';
    child.stdout!.on('data', (d: Buffer) => {
      out += d.toString();
      const m = /READY (\S+)/.exec(out);
      if (m) resolve(m[1]!);
    });
    child.once('exit', (code) => reject(new Error(`server exited ${code}: ${errOut}`)));
  });
  return {
    url,
    close: () =>
      new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
        child.kill('SIGTERM');
      }),
  };
}

/** Helpers that drive the test server started by the global setup. */
export function testServer(): TestServer {
  const url = inject('serverUrl');

  async function call<T>(
    method: string,
    path: string,
    auth: { cookie?: string; token?: string },
    body?: unknown,
  ): Promise<T> {
    const res = await fetch(`${url}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        origin: DASHBOARD,
        'x-forwarded-for': fakeIp(),
        ...(auth.cookie && { cookie: auth.cookie }),
        ...(auth.token && { authorization: `Bearer ${auth.token}` }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status >= 400) throw new Error(`${method} ${path} → ${res.status} ${await res.text()}`);
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async function verificationLink(email: string): Promise<string> {
    for (let i = 0; i < 50; i++) {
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
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`no verification email for ${email}`);
  }

  async function user(email = `cli-${randomBytes(6).toString('hex')}@example.com`) {
    const password = 'cli-test-password-1';
    await call('POST', '/api/auth/sign-up/email', {}, { email, password, name: 'CLI Test' });
    await fetch(await verificationLink(email), { redirect: 'manual' });
    const res = await fetch(`${url}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: {
        origin: DASHBOARD,
        'x-forwarded-for': fakeIp(),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) throw new Error(`sign-in → ${res.status}`);
    const cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    return { email, cookie };
  }

  async function decide(cookie: string, userCode: string, decision: 'approve' | 'deny') {
    await call('POST', '/v1/device/approve', { cookie }, { user_code: userCode, decision });
  }

  async function token(cookie: string): Promise<string> {
    const code = await call<{ device_code: string; user_code: string }>(
      'POST',
      '/v1/device/code',
      {},
      {},
    );
    await decide(cookie, code.user_code, 'approve');
    const t = await call<{ access_token: string }>(
      'POST',
      '/v1/device/token',
      {},
      { device_code: code.device_code },
    );
    return t.access_token;
  }

  return { url, user, token, decide, call };
}
