import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CliError } from './errors.js';

export type Platform = 'android' | 'ios';
export type Framework = 'expo' | 'react-native';

/** `ota.json`, committed at the app's root (spec §6.1). Paths are relative to that folder. */
export interface OtaConfig {
  server: string;
  org: string;
  project: string;
  app: string;
  framework: Framework;
  platforms: Platform[];
  /** React Native: the runtime version, when the native app version shouldn't be used. */
  runtimeVersion?: string;
  signing: {
    keyId: string;
    /** `managed`: OTA's key safe holds the key and signs; absent or `customer`: you hold it. */
    custody?: 'managed' | 'customer';
    /** Your own key only: the private key file (git-ignored). */
    privateKey?: string;
    /** Expo: the code-signing certificate the app is built with. */
    certificate?: string;
    /** React Native, managed key: the public key file. */
    publicKey?: string;
  };
}

export const CONFIG_FILE = 'ota.json';

/** Finds `ota.json` in `from` or a parent folder; `OTA_SERVER` replaces its server. */
export async function loadConfig(
  from: string,
  env: NodeJS.ProcessEnv,
): Promise<{ config: OtaConfig; dir: string }> {
  let dir = path.resolve(from);
  for (;;) {
    const file = path.join(dir, CONFIG_FILE);
    if (existsSync(file)) {
      let config: OtaConfig;
      try {
        config = JSON.parse(await readFile(file, 'utf8')) as OtaConfig;
      } catch (err) {
        throw new CliError(`${file} is not valid JSON: ${(err as Error).message}`);
      }
      if (env.OTA_SERVER) config = { ...config, server: env.OTA_SERVER };
      return { config, dir };
    }
    const parent = path.dirname(dir);
    if (parent === dir)
      throw new CliError('No ota.json here or in a parent folder. Run `ota init` first.');
    dir = parent;
  }
}

/** Writes `ota.json` in `dir`; refuses to replace one unless `force`. */
export async function writeConfig(
  dir: string,
  config: OtaConfig,
  opts: { force?: boolean } = {},
): Promise<string> {
  const file = path.join(dir, CONFIG_FILE);
  if (existsSync(file) && !opts.force)
    throw new CliError(`${file} already exists. Use --force to replace it.`);
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`);
  return file;
}
