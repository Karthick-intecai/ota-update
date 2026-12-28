import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Framework, OtaConfig } from './config.js';
import { CliError } from './errors.js';
import type { KeyDetails } from './publish.js';
import { keyPaths } from './signing.js';

/** The copy `ota init` and `ota keys rotate` print for a managed key. */
export const managedLine = (keyId: string) =>
  `Signing: managed by OTA (key ${keyId}). No private key is stored on this machine.`;

/**
 * The app's managed key to sign with: the active one with the highest recovery serial, else
 * `managed` if active, else the newest active managed key.
 */
export function pickManagedKey(keys: KeyDetails[]): KeyDetails | undefined {
  const active = keys.filter((k) => k.custody === 'managed' && k.status === 'active');
  const certified = active
    .filter((k) => k.serial !== null)
    .sort((a, b) => b.serial! - a.serial!)[0];
  return certified ?? active.find((k) => k.keyId === 'managed') ?? active.at(-1);
}

/**
 * Writes the public half the app is built with: the certificate (Expo) or the public key (React
 * Native), as the server has it. A different file already there is refused unless `force`.
 * Returns ota.json's `signing` for the key.
 */
export async function writeManagedKey(
  dir: string,
  framework: Framework,
  key: KeyDetails,
  opts: { force?: boolean } = {},
): Promise<OtaConfig['signing']> {
  const paths = keyPaths(key.keyId);
  const [rel, text] =
    framework === 'expo' ? [paths.certificate, key.certificate] : [paths.publicKey, key.publicKey];
  if (!text) throw new CliError(`The server has no certificate for key "${key.keyId}".`);
  const file = path.join(dir, rel);
  if (existsSync(file) && (await readFile(file, 'utf8')) !== text && !opts.force) {
    throw new CliError(`${rel} already exists for another key. Use --force to replace it.`);
  }
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  return {
    keyId: key.keyId,
    custody: 'managed',
    ...(framework === 'expo' ? { certificate: rel } : { publicKey: rel }),
  };
}
