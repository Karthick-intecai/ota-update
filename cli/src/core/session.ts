import type { Ctx } from './context.js';
import { Api } from './api.js';
import { loadConfig, type OtaConfig } from './config.js';
import { readToken } from './credentials.js';
import { CliError } from './errors.js';

export interface Session {
  api: Api;
  config: OtaConfig;
  /** The folder holding ota.json. */
  dir: string;
  tokenSource: 'env' | 'file';
}

export const appPath = (c: Pick<OtaConfig, 'org' | 'project' | 'app'>) =>
  `/v1/orgs/${encodeURIComponent(c.org)}/projects/${encodeURIComponent(c.project)}/apps/${encodeURIComponent(c.app)}`;

/** An API client for `server` with OTA_TOKEN or the stored token; error if neither. */
export function apiFor(ctx: Ctx, server: string): { api: Api; source: 'env' | 'file' } {
  const t = readToken(ctx.env, server);
  if (!t) throw new CliError(`Not logged in to ${server}. Run \`ota login\` (or set OTA_TOKEN).`);
  return { api: new Api(server, t.token, t.source), source: t.source };
}

/** ota.json from the current folder (or a parent) plus a logged-in API client. */
export async function session(ctx: Ctx): Promise<Session> {
  const { config, dir } = await loadConfig(ctx.io.cwd, ctx.env);
  const { api, source } = apiFor(ctx, config.server);
  return { api, config, dir, tokenSource: source };
}
