import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import type { Ctx } from './context.js';
import { CliError } from './errors.js';
import { openHolder, WrongPassphrase, type HolderFile, type OpenHolder } from './certificates.js';

export const holderFileName = (org: string, holder: 1 | 2) =>
  `ota-recovery-${org}-holder${holder}.json`;

/** Passphrases shorter than this are refused when a set is made. */
export const MIN_PASSPHRASE = 12;

/** Whether `dir` is inside a git working tree (where a holder file could get committed). */
export function insideGitTree(dir: string): boolean {
  const r = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], {
    cwd: dir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return r.status === 0 && r.stdout.trim() === 'true';
}

/** The passphrase from `envName`, else a hidden prompt; never printed. */
export async function askPassphrase(ctx: Ctx, envName: string, question: string): Promise<string> {
  const fromEnv = ctx.env[envName];
  if (fromEnv) return fromEnv;
  const ask = ctx.io.secret ?? ctx.io.prompt;
  if (!ask) throw new CliError(`Set ${envName} (no terminal to ask for the passphrase in).`);
  return ask(question);
}

export async function readHolderFile(file: string): Promise<HolderFile> {
  let parsed: Partial<HolderFile>;
  try {
    parsed = JSON.parse(await readFile(file, 'utf8')) as Partial<HolderFile>;
  } catch (err) {
    throw new CliError(`Can't read recovery file ${file}: ${(err as Error).message}`);
  }
  if (
    parsed.version !== 1 ||
    typeof parsed.org !== 'string' ||
    (parsed.holder !== 1 && parsed.holder !== 2) ||
    typeof parsed.ed25519PrivateKey !== 'string' ||
    typeof parsed.rsaPrivateKey !== 'string' ||
    typeof parsed.rsaCertificate !== 'string' ||
    typeof parsed.rootCertificate !== 'string'
  ) {
    throw new CliError(`${file} is not an OTA recovery file.`);
  }
  return parsed as HolderFile;
}

/** Reads and opens a holder file, asking for its passphrase. */
export async function loadHolder(ctx: Ctx, file: string): Promise<OpenHolder> {
  const data = await readHolderFile(file);
  const pass = await askPassphrase(
    ctx,
    'OTA_RECOVERY_PASSPHRASE',
    `Passphrase for recovery holder ${data.holder}`,
  );
  try {
    return openHolder(data, pass);
  } catch (err) {
    if (err instanceof WrongPassphrase) {
      throw new CliError(`Wrong passphrase for ${file}. Nothing was sent.`);
    }
    throw err;
  }
}
