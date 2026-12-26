import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { CliError } from './errors.js';

type Store = Record<string, { token: string; expiresAt: string }>;

/** `$XDG_CONFIG_HOME/ota/credentials.json`, default `~/.config/ota/credentials.json`. */
export function credentialsPath(env: NodeJS.ProcessEnv): string {
  const base = env.XDG_CONFIG_HOME || path.join(env.HOME || homedir(), '.config');
  return path.join(base, 'ota', 'credentials.json');
}

function read(env: NodeJS.ProcessEnv): Store {
  const file = credentialsPath(env);
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Store;
  } catch {
    throw new CliError(`${file} is not valid JSON. Delete it and run \`ota login\` again.`);
  }
}

function write(env: NodeJS.ProcessEnv, store: Store): void {
  const file = credentialsPath(env);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  chmodSync(path.dirname(file), 0o700);
  writeFileSync(file, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

const key = (server: string) => server.replace(/\/+$/, '');

/** `OTA_TOKEN`, else the stored token for `server`. */
export function readToken(
  env: NodeJS.ProcessEnv,
  server: string,
): { token: string; source: 'env' | 'file' } | null {
  if (env.OTA_TOKEN) return { token: env.OTA_TOKEN, source: 'env' };
  const entry = read(env)[key(server)];
  return entry ? { token: entry.token, source: 'file' } : null;
}

export function saveToken(
  env: NodeJS.ProcessEnv,
  server: string,
  token: string,
  expiresAt: Date,
): void {
  write(env, { ...read(env), [key(server)]: { token, expiresAt: expiresAt.toISOString() } });
}

export function deleteToken(env: NodeJS.ProcessEnv, server: string): boolean {
  const store = read(env);
  if (!store[key(server)]) return false;
  delete store[key(server)];
  write(env, store);
  return true;
}

/** The servers with a saved login. */
export function savedServers(env: NodeJS.ProcessEnv): string[] {
  return Object.keys(read(env));
}
