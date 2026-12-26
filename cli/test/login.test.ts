import { describe, expect, test } from 'vitest';
import { readToken } from '../src/core/credentials.js';
import { configHome, ota } from './helpers/cli.js';
import { testServer } from './helpers/server.js';

const server = testServer();
const FAST = { OTA_LOGIN_POLL_MS: '50' };
const userCode = (url: string) => new URL(url).searchParams.get('user_code')!;

describe('ota login', () => {
  test('saves a token after the user approves in the browser', async () => {
    const { cookie } = await server.user();
    const env = { ...FAST, XDG_CONFIG_HOME: configHome() };
    const opened: string[] = [];
    const r = await ota(['login', '--server', server.url], {
      env,
      opened,
      onOpen: (url) => server.decide(cookie, userCode(url), 'approve'),
    });
    expect(r.code).toBe(0);
    expect(opened).toHaveLength(1);
    expect(r.err).toMatch(/Logged in to/);
    const saved = readToken(env, server.url);
    expect(saved?.source).toBe('file');
    // The token works.
    const me = await server.call<{ user: { email: string } }>('GET', '/v1/me', {
      token: saved!.token,
    });
    expect(me.user.email).toMatch(/@example\.com$/);
  });

  test('a denied login exits 1 with "Login denied" and saves nothing', async () => {
    const { cookie } = await server.user();
    const env = { ...FAST, XDG_CONFIG_HOME: configHome() };
    const r = await ota(['login', '--server', server.url], {
      env,
      onOpen: (url) => server.decide(cookie, userCode(url), 'deny'),
    });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/Login denied/);
    expect(readToken(env, server.url)).toBeNull();
  });

  test('--no-browser never opens a browser and prints the URL and code', async () => {
    const { cookie } = await server.user();
    const env = { ...FAST, XDG_CONFIG_HOME: configHome() };
    const opened: string[] = [];
    let approved = false;
    const r = await ota(['login', '--server', server.url, '--no-browser'], {
      env,
      opened,
      onErr: (line) => {
        const m = /code[^A-Z0-9]*([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(line);
        if (m && !approved) {
          approved = true;
          void server.decide(cookie, m[1]!, 'approve');
        }
      },
    });
    expect(opened).toHaveLength(0);
    expect(r.err).toMatch(/http.*\/device/);
    expect(r.code).toBe(0);
  });

  test('logout deletes the stored token', async () => {
    const { cookie } = await server.user();
    const env = { ...FAST, XDG_CONFIG_HOME: configHome() };
    await ota(['login', '--server', server.url], {
      env,
      onOpen: (url) => server.decide(cookie, userCode(url), 'approve'),
    });
    const r = await ota(['logout', '--server', server.url], { env });
    expect(r.code).toBe(0);
    expect(readToken(env, server.url)).toBeNull();
  });

  test('without --server or ota.json it asks for --server', async () => {
    const r = await ota(['login'], { cwd: configHome() });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/--server/);
  });
});
