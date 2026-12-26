import { existsSync } from 'node:fs';
import path from 'node:path';
import { CONFIG_FILE, loadConfig } from '../core/config.js';
import { deleteToken, savedServers, saveToken } from '../core/credentials.js';
import type { Ctx, Register } from '../core/context.js';
import { CliError } from '../core/errors.js';

interface CodeResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
}

/** `--server`, else OTA_SERVER, else the nearest ota.json's server. */
export async function resolveServer(ctx: Ctx, flag?: string): Promise<string> {
  if (flag) return flag.replace(/\/+$/, '');
  if (ctx.env.OTA_SERVER) return ctx.env.OTA_SERVER.replace(/\/+$/, '');
  let dir = path.resolve(ctx.io.cwd);
  for (;;) {
    if (existsSync(path.join(dir, CONFIG_FILE)))
      return (await loadConfig(dir, ctx.env)).config.server;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const saved = savedServers(ctx.env);
  if (saved.length === 1) return saved[0]!;
  throw new CliError(
    saved.length
      ? `Which server? You are logged in to ${saved.join(', ')}: pass --server <url>.`
      : 'Which server? Pass --server <url> (or run this inside a folder with ota.json).',
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function post(
  url: string,
  body: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new CliError(`Can't reach ${new URL(url).origin}: ${(err as Error).message}`);
  }
  const text = await res.text();
  try {
    return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  } catch {
    throw new CliError(
      `${new URL(url).origin} is not an OTA server (it didn't answer with JSON). Check --server.`,
    );
  }
}

/** Device flow (RFC 8628): show the code, open the browser, poll until approved, save the token. */
export async function login(ctx: Ctx, opts: { server?: string; browser: boolean }): Promise<void> {
  const server = await resolveServer(ctx, opts.server);
  const code = await post(`${server}/v1/device/code`, { clientName: 'ota CLI' });
  if (code.status !== 200) {
    const err = code.json.error as { message?: string } | undefined;
    throw new CliError(err?.message ?? `Couldn't start a login (${code.status}).`);
  }
  const c = code.json as unknown as CodeResponse;
  ctx.io.err(`Open ${c.verification_uri_complete}`);
  ctx.io.err(`and check that it shows the code ${c.user_code}.`);
  if (opts.browser) await ctx.io.openBrowser(c.verification_uri_complete);

  // Tests shorten the wait; the server still answers slow_down to polls under 5 s apart.
  const override = Number(ctx.env.OTA_LOGIN_POLL_MS);
  let waitMs = override > 0 ? override : c.interval * 1000;
  const deadline = Date.now() + c.expires_in * 1000;
  ctx.io.err('Waiting for approval…');
  while (Date.now() < deadline) {
    await sleep(waitMs);
    const poll = await post(`${server}/v1/device/token`, { device_code: c.device_code });
    if (poll.status === 200) {
      const token = poll.json.access_token as string;
      const expiresIn = poll.json.expires_in as number;
      saveToken(ctx.env, server, token, new Date(Date.now() + expiresIn * 1000));
      ctx.io.err(`Logged in to ${server}.`);
      return;
    }
    switch (poll.json.error) {
      case 'authorization_pending':
        continue;
      case 'slow_down':
        waitMs += 5000;
        continue;
      case 'access_denied':
        throw new CliError('Login denied in the browser.');
      case 'expired_token':
        throw new CliError('The login code expired. Run `ota login` again.');
      default:
        throw new CliError(`Login failed (${poll.status}).`);
    }
  }
  throw new CliError('The login code expired. Run `ota login` again.');
}

export const register: Register = (program, action) => {
  program
    .command('login')
    .description('Log in through your browser and save a token on this machine')
    .option('--server <url>', 'the OTA server (default: ota.json or OTA_SERVER)')
    .option('--no-browser', "don't open a browser; just print the link")
    .action(action(async (ctx, opts: { server?: string; browser: boolean }) => login(ctx, opts)));
  program
    .command('logout')
    .description('Delete the token saved on this machine')
    .option('--server <url>', 'the OTA server (default: ota.json or OTA_SERVER)')
    .action(
      action(async (ctx, opts: { server?: string }) => {
        const server = await resolveServer(ctx, opts.server);
        ctx.io.err(
          deleteToken(ctx.env, server) ? `Logged out of ${server}.` : `Not logged in to ${server}.`,
        );
      }),
    );
};
