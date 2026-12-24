import { readFile } from 'node:fs/promises';
import path from 'node:path';

/** ota.config.json, resolved. */
export interface LoadedConfig {
  server: string;
  app: string;
  /** Absolute project directory (relative paths are resolved against the config file). */
  projectDir: string;
  /** Adapter: a path ('.' or '/' prefix, relative to the config file) or a package name. */
  adapter: string;
  /** The config file's directory, for resolving a path-style adapter. */
  baseDir: string;
  options: Record<string, unknown>;
  token: string;
}

export async function loadConfig(file: string, env: NodeJS.ProcessEnv = process.env): Promise<LoadedConfig> {
  const abs = path.resolve(file);
  const raw = JSON.parse(await readFile(abs, 'utf8')) as Record<string, unknown>;
  const baseDir = path.dirname(abs);
  for (const k of ['server', 'app', 'adapter'] as const) {
    if (typeof raw[k] !== 'string' || raw[k] === '') throw new Error(`${abs}: "${k}" must be a non-empty string`);
  }
  return {
    server: (raw.server as string).replace(/\/+$/, ''),
    app: raw.app as string,
    projectDir: path.resolve(baseDir, typeof raw.projectDir === 'string' ? raw.projectDir : '.'),
    adapter: raw.adapter as string,
    baseDir,
    options: (raw.options as Record<string, unknown> | undefined) ?? {},
    token: env.OTA_ADMIN_TOKEN ?? 'dev-token',
  };
}
