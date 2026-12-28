import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Api } from '../core/api.js';
import {
  checkMessage,
  edSign,
  expoChain,
  makeRecoverySet,
  openHolder,
  rnKeyCertificate,
  WrongPassphrase,
  type OpenHolder,
} from '../core/certificates.js';
import { loadConfig, type OtaConfig } from '../core/config.js';
import type { Ctx, Register } from '../core/context.js';
import { CliError } from '../core/errors.js';
import type { KeyDetails } from '../core/publish.js';
import {
  askPassphrase,
  holderFileName,
  insideGitTree,
  loadHolder,
  MIN_PASSPHRASE,
} from '../core/recovery-file.js';
import { apiFor, appPath, session, type Session } from '../core/session.js';

interface AppView {
  id: string;
  slug: string;
  framework: 'expo' | 'react-native';
}
interface CertifiedKey {
  keyId: string;
  serial: number;
  resigned: number;
}
interface RecoverySetView {
  holders: { holder: number; ed25519PublicKey: string; lastCheckedAt: string | null }[];
}

const SIX_MONTHS_MS = 182 * 86_400_000;
const orgPath = (org: string) => `/v1/orgs/${encodeURIComponent(org)}`;

/** `--org`/`--server`, else ota.json's (from this folder or a parent). */
async function orgAndServer(
  ctx: Ctx,
  opts: { org?: string; server?: string },
): Promise<{ org: string; server: string }> {
  let config: OtaConfig | undefined;
  if (!opts.org || !opts.server) {
    try {
      config = (await loadConfig(ctx.io.cwd, ctx.env)).config;
    } catch {
      // No ota.json: the flags must say.
    }
  }
  const org = opts.org ?? config?.org;
  const server = (opts.server ?? ctx.env.OTA_SERVER ?? config?.server)?.replace(/\/+$/, '');
  if (!org || !server) {
    throw new CliError(
      'Pass --org <slug> and --server <url> (or run this inside a folder with ota.json).',
    );
  }
  return { org, server };
}

async function newPassphrase(ctx: Ctx, holder: 1 | 2): Promise<string> {
  const env = `OTA_RECOVERY_PASSPHRASE_${holder}`;
  const pass = await askPassphrase(ctx, env, `New passphrase for recovery holder ${holder}`);
  if (pass.length < MIN_PASSPHRASE) {
    throw new CliError(
      `Holder ${holder}'s passphrase is too short: use at least ${MIN_PASSPHRASE} characters.`,
    );
  }
  return pass;
}

async function init(
  ctx: Ctx,
  opts: { org?: string; server?: string; replace?: boolean; force?: boolean },
): Promise<number> {
  const { org, server } = await orgAndServer(ctx, opts);
  const dir = path.resolve(ctx.io.cwd);
  if (insideGitTree(dir) && !opts.force) {
    throw new CliError(
      `${dir} is inside a git repository, where a recovery file could get committed. Run this in ` +
        'another folder (or pass --force).',
    );
  }
  const files = ([1, 2] as const).map((h) => path.join(dir, holderFileName(org, h)));
  for (const f of files) {
    if (existsSync(f)) throw new CliError(`${f} already exists. Move it away first.`);
  }
  const { api } = apiFor(ctx, server);
  const passphrases: [string, string] = [await newPassphrase(ctx, 1), await newPassphrase(ctx, 2)];
  ctx.io.err('Making recovery keys for both holders…');
  const set = makeRecoverySet(org, passphrases);
  for (const [i, f] of files.entries()) {
    await writeFile(f, `${JSON.stringify(set.files[i], null, 2)}\n`, { mode: 0o600 });
    ctx.io.err(`Wrote ${f} (holder ${i + 1}, encrypted with holder ${i + 1}'s passphrase)`);
  }
  // Each passphrase typed again must open its file before anything is registered.
  for (const h of [1, 2] as const) {
    const again = await askPassphrase(
      ctx,
      `OTA_RECOVERY_PASSPHRASE_${h}`,
      `Type holder ${h}'s passphrase again`,
    );
    try {
      openHolder(set.files[h - 1]!, again);
    } catch (err) {
      if (err instanceof WrongPassphrase) {
        throw new CliError(
          `Holder ${h}'s passphrase didn't match. Nothing was registered; delete both files and start again.`,
        );
      }
      throw err;
    }
  }
  const confirm =
    ctx.env.OTA_RECOVERY_CONFIRM ??
    (ctx.io.prompt
      ? await ctx.io.prompt(
          'Have both files been stored away from this laptop (each holder keeps theirs, e.g. password manager + USB)? Type yes',
        )
      : undefined);
  if (confirm?.trim().toLowerCase() !== 'yes') {
    ctx.io.err(
      'Not registered: store both files away from this laptop, then run this again with the same files moved back.',
    );
    return 1;
  }
  await api.post(`${orgPath(org)}/recovery`, {
    holders: set.publics,
    ...(opts.replace && { replace: true }),
  });
  ctx.io.err(`Registered the recovery keys for ${org}.`);
  if (opts.replace) {
    ctx.io.err(
      'React Native: `ota init --force` now prints the old and new recovery keys; ship store builds ' +
        'with both. Once most users have them, run `ota recovery certify --again` in each app ' +
        'folder: from then on only builds that trust the new set get updates.',
    );
    ctx.io.err(
      'Expo: builds trust one root, so `certify --again` (needed before the next rotation) moves ' +
        'updates to builds with the new root certificate only.',
    );
  }
  ctx.io.err(
    'Next: `ota recovery certify` in each app folder, then `ota init --force` prints what to build into the app.',
  );
  ctx.io.err('Delete these files from this laptop once each holder has their copy.');
  return 0;
}

async function appAndKeys(s: Session): Promise<{ app: AppView; keys: KeyDetails[] }> {
  const base = appPath(s.config);
  const [app, keys] = await Promise.all([
    s.api.get<AppView>(base),
    s.api.get<KeyDetails[]>(`${base}/keys`),
  ]);
  return { app, keys };
}

const highestSerial = (keys: KeyDetails[]) => keys.reduce((m, k) => Math.max(m, k.serial ?? 0), 0);

function sameOrg(h: OpenHolder, s: Session): void {
  if (h.file.org !== s.config.org) {
    throw new CliError(
      `That recovery file is for organization "${h.file.org}", not "${s.config.org}".`,
    );
  }
}

/** Sends a key certificate for `key` at `serial`, made with the holder's file. */
function certifyKey(
  s: Session,
  h: OpenHolder,
  app: AppView,
  key: KeyDetails,
  serial: number,
): Promise<CertifiedKey> {
  const body =
    app.framework === 'expo'
      ? {
          chain: expoChain(h, {
            keyPublicPem: key.publicKey,
            cn: `${app.slug} OTA signing (${key.keyId})`,
          }),
          serial,
        }
      : rnKeyCertificate(h, {
          appId: app.id,
          keyId: key.keyId,
          serial,
          publicKeyPem: key.publicKey,
        });
  return s.api.post<CertifiedKey>(
    `${appPath(s.config)}/keys/${encodeURIComponent(key.id)}/certificate`,
    body,
  );
}

const activeManaged = (keys: KeyDetails[]) =>
  keys.filter((k) => k.custody === 'managed' && k.status === 'active');

async function certify(ctx: Ctx, opts: { file: string; again?: boolean }): Promise<void> {
  const s = await session(ctx);
  const h = await loadHolder(ctx, opts.file);
  sameOrg(h, s);
  const { app, keys } = await appAndKeys(s);
  const current = activeManaged(keys);
  if (opts.again) {
    // After `init --replace`: the same key, the same serial, vouched for by the new set.
    const highest = highestSerial(keys);
    const key = current.find((k) => k.serial === highest && highest > 0);
    if (!key)
      throw new CliError('No certified key to re-certify: run `ota recovery certify` first.');
    const r = await certifyKey(s, h, app, key, highest);
    ctx.io.err(
      `Re-certified key "${r.keyId}" (serial ${r.serial}) with the new recovery set (holder ${h.file.holder}).`,
    );
    ctx.io.err(
      app.framework === 'expo'
        ? 'Expo builds made before the replacement now refuse updates until they get a store build.'
        : 'Builds that trust only the old set now refuse updates: they need a store build.',
    );
    return;
  }
  const key =
    current.find((k) => k.serial === null && k.keyId === s.config.signing.keyId) ??
    current.find((k) => k.serial === null);
  if (!key) {
    const done = current.find((k) => k.serial !== null);
    if (done) {
      ctx.io.err(`Key "${done.keyId}" is already certified (serial ${done.serial}).`);
      ctx.io.err(
        'After replacing the recovery set, `ota recovery certify --again` re-certifies it with the ' +
          'new set, once most users have a build that trusts the new set.',
      );
      return;
    }
    throw new CliError('This app has no key held by OTA to certify. Run `ota keys list`.');
  }
  const r = await certifyKey(s, h, app, key, highestSerial(keys) + 1);
  ctx.io.err(
    `Certified key "${r.keyId}" (serial ${r.serial}) with recovery holder ${h.file.holder}.`,
  );
  ctx.io.err('`ota init --force` now prints what to build into the app.');
}

async function rotate(ctx: Ctx, opts: { file: string; resume?: boolean }): Promise<void> {
  const s = await session(ctx);
  const h = await loadHolder(ctx, opts.file);
  sameOrg(h, s);
  const { app, keys } = await appAndKeys(s);
  const highest = highestSerial(keys);
  let key: KeyDetails | undefined;
  let serial: number;
  if (opts.resume) {
    key = activeManaged(keys).find((k) => k.serial === highest && highest > 1);
    if (!key) throw new CliError('There is no rotation to resume.');
    serial = highest;
  } else {
    if (highest === 0) {
      throw new CliError('This app has no certified key yet: run `ota recovery certify` first.');
    }
    serial = highest + 1;
    // A key left uncertified by an earlier attempt is used again.
    key = activeManaged(keys).find((k) => k.serial === null);
    if (!key) {
      let keyId = `managed-${serial}`;
      for (let n = 2; keys.some((k) => k.keyId === keyId); n++) keyId = `managed-${serial}-${n}`;
      await s.api.post(`${appPath(s.config)}/keys`, { keyId, custody: 'managed' });
      key = (await s.api.get<KeyDetails[]>(`${appPath(s.config)}/keys`)).find(
        (k) => k.keyId === keyId,
      );
      if (!key) throw new CliError(`Key "${keyId}" was not found after creating it.`);
      ctx.io.err(`OTA's key safe made key "${keyId}".`);
    }
  }
  let r: CertifiedKey;
  try {
    r = await certifyKey(s, h, app, key, serial);
  } catch (err) {
    if (err instanceof CliError && err.code === 'key_safe_unavailable') {
      throw new CliError(
        `${err.message}\nKey "${key.keyId}" is certified; some releases may still be on the old key. ` +
          'Run `ota recovery rotate --resume` to finish.',
      );
    }
    throw err;
  }
  ctx.io.err(
    `Rotated to key "${r.keyId}" (serial ${r.serial}); re-signed ${r.resigned} release${r.resigned === 1 ? '' : 's'}. ` +
      'Phones move to it on their next update check; the old key is retired.',
  );
  ctx.io.err('`ota release` signs with the new key: nothing to change in ota.json.');
}

async function renew(ctx: Ctx, opts: { file: string }): Promise<void> {
  const s = await session(ctx);
  if (s.config.framework !== 'expo') {
    throw new CliError('React Native key certificates don’t expire: nothing to renew.');
  }
  const h = await loadHolder(ctx, opts.file);
  sameOrg(h, s);
  const { app, keys } = await appAndKeys(s);
  const highest = highestSerial(keys);
  const key = activeManaged(keys).find((k) => k.serial === highest && highest > 0);
  if (!key) throw new CliError('No certified key to renew: run `ota recovery certify` first.');
  const r = await certifyKey(s, h, app, key, highest);
  ctx.io.err(`Renewed key "${r.keyId}" for another year (serial ${r.serial}).`);
}

async function proveHolder(api: Api, org: string, h: OpenHolder): Promise<void> {
  const holder = h.file.holder;
  const { nonce } = await api.post<{ nonce: string }>(`${orgPath(org)}/recovery/challenge`, {
    holder,
  });
  await api.post(`${orgPath(org)}/recovery/check`, {
    holder,
    nonce,
    signature: edSign(h, checkMessage(org, holder, nonce)),
  });
}

async function check(ctx: Ctx, opts: { file: string; server?: string }): Promise<void> {
  const h = await loadHolder(ctx, opts.file);
  const { server } = await orgAndServer(ctx, { org: h.file.org, server: opts.server });
  const { api } = apiFor(ctx, server);
  await proveHolder(api, h.file.org, h);
  ctx.io.err(
    `Recovery holder ${h.file.holder} of ${h.file.org}: file and passphrase work. Next check in 6 months.`,
  );
}

async function status(ctx: Ctx, opts: { org?: string; server?: string }): Promise<void> {
  const { org, server } = await orgAndServer(ctx, opts);
  const { api } = apiFor(ctx, server);
  let set: RecoverySetView;
  try {
    set = await api.get<RecoverySetView>(`${orgPath(org)}/recovery`);
  } catch (err) {
    if (err instanceof CliError && err.code === 'no_recovery_set') {
      ctx.io.out(`${org}: no recovery keys (the owner runs \`ota recovery init\`).`);
      return;
    }
    throw err;
  }
  for (const h of set.holders) {
    const last = h.lastCheckedAt ? new Date(h.lastCheckedAt) : null;
    const due = !last || Date.now() - last.getTime() > SIX_MONTHS_MS;
    ctx.io.out(
      `holder ${h.holder}  last proven ${last ? last.toISOString().slice(0, 10) : 'never'}${due ? '  (check due: ota recovery check)' : ''}`,
    );
  }
  let config: OtaConfig | undefined;
  try {
    config = (await loadConfig(ctx.io.cwd, ctx.env)).config;
  } catch {
    return;
  }
  if (config.org !== org) return;
  const keys = await api.get<KeyDetails[]>(`${appPath(config)}/keys`);
  for (const k of activeManaged(keys)) {
    const expiry = k.certificateNotAfter ? `  expires ${k.certificateNotAfter.slice(0, 10)}` : '';
    ctx.io.out(
      `${k.keyId.padEnd(16)} ${k.serial === null ? 'not certified' : `serial ${k.serial}`}${expiry}`,
    );
  }
}

export const register: Register = (program, action) => {
  const recovery = program
    .command('recovery')
    .description(
      "The organization's offline recovery keys (move phones to a new signing key without a store release)",
    );

  recovery
    .command('init')
    .description('Make the two recovery files (owner only) and register their public halves')
    .option('--org <slug>', 'organization (default: ota.json)')
    .option('--server <url>', 'the OTA server (default: OTA_SERVER or ota.json)')
    .option(
      '--replace',
      'replace the current set (phones keep the old one until their next store build)',
    )
    .option('--force', 'allow writing the files inside a git repository')
    .action(action(async (ctx, opts) => init(ctx, opts)));

  recovery
    .command('certify')
    .description("Vouch for this app's signing key with a recovery file")
    .requiredOption('--file <path>', 'your recovery file')
    .option('--again', 're-certify the current key with a replaced recovery set (same serial)')
    .action(action(async (ctx, opts: { file: string; again?: boolean }) => certify(ctx, opts)));

  recovery
    .command('rotate')
    .description('Emergency: move this app to a new signing key (stolen or lost key)')
    .requiredOption('--file <path>', 'your recovery file')
    .option('--resume', 'finish a rotation the key safe interrupted')
    .action(action(async (ctx, opts: { file: string; resume?: boolean }) => rotate(ctx, opts)));

  recovery
    .command('renew')
    .description("Expo: renew the signing key's certificate for another year")
    .requiredOption('--file <path>', 'your recovery file')
    .action(action(async (ctx, opts: { file: string }) => renew(ctx, opts)));

  recovery
    .command('check')
    .description('Prove you still have your recovery file and passphrase (every 6 months)')
    .requiredOption('--file <path>', 'your recovery file')
    .option('--server <url>', 'the OTA server (default: OTA_SERVER or ota.json)')
    .action(action(async (ctx, opts: { file: string; server?: string }) => check(ctx, opts)));

  recovery
    .command('status')
    .description('Recovery holders, when each last proved their file, and this app’s key')
    .option('--org <slug>', 'organization (default: ota.json)')
    .option('--server <url>', 'the OTA server (default: OTA_SERVER or ota.json)')
    .action(action(async (ctx, opts) => status(ctx, opts)));
};
