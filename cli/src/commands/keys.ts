import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { writeConfig, type OtaConfig } from '../core/config.js';
import { managedLine, writeManagedKey } from '../core/managed.js';
import type { Ctx, Register } from '../core/context.js';
import { CliError } from '../core/errors.js';
import { appPath, session, type Session } from '../core/session.js';
import { rawEd25519Base64 } from '../core/native-config.js';
import { algorithmFor, generateKeys, isManaged, keyPaths } from '../core/signing.js';

interface KeyDetails {
  id: string;
  keyId: string;
  algorithm: string;
  status: string;
  custody: 'managed' | 'customer';
  publicKey: string;
  certificate: string | null;
}

/** Adds `line` to the project's .gitignore once, on a line of its own. */
async function gitignore(dir: string, line: string): Promise<void> {
  const file = path.join(dir, '.gitignore');
  const text = existsSync(file) ? await readFile(file, 'utf8') : '';
  if (text.split(/\r?\n/).some((l) => l.trim() === line)) return;
  const sep = text.length > 0 && !text.endsWith('\n') ? '\n' : '';
  await appendFile(file, `${sep}${line}\n`);
}

/** Generates and writes the key files for `keyId`, git-ignores the private key, registers the public key. */
async function createKey(
  ctx: Ctx,
  s: Session,
  keyId: string,
): Promise<ReturnType<typeof keyPaths>> {
  const paths = keyPaths(keyId);
  const privFile = path.join(s.dir, paths.privateKey);
  if (existsSync(privFile))
    throw new CliError(
      `${paths.privateKey} already exists. Use another --key-id, or delete it first.`,
    );
  const onServer = await s.api.get<KeyDetails[]>(`${appPath(s.config)}/keys`);
  if (onServer.some((k) => k.keyId === keyId)) {
    throw new CliError(
      `The app already has a key "${keyId}" on the server. Get its private key from whoever made it ` +
        `(or OTA_SIGNING_KEY), or make a new one with \`ota keys rotate --key-id <new>\`.`,
    );
  }
  for (const p of [paths.publicKey, paths.certificate]) {
    if (existsSync(path.join(s.dir, p))) {
      throw new CliError(
        `${p} already exists (committed for key "${keyId}"?). Use another --key-id, or delete it first.`,
      );
    }
  }
  const keys = generateKeys(s.config.framework, `${s.config.app} OTA signing (${keyId})`);
  await mkdir(path.join(s.dir, 'keys'), { recursive: true });
  // Ignore before writing, so a crash in between never leaves the key trackable.
  await gitignore(s.dir, paths.privateKey);
  await writeFile(privFile, keys.privatePem, { mode: 0o600 });
  await writeFile(path.join(s.dir, paths.publicKey), keys.publicPem);
  if (keys.certificatePem)
    await writeFile(path.join(s.dir, paths.certificate), keys.certificatePem);
  await s.api.post(`${appPath(s.config)}/keys`, {
    algorithm: algorithmFor(s.config.framework),
    keyId,
    publicKey: keys.publicPem,
  });
  ctx.io.err(`Wrote ${paths.privateKey} (git-ignored; keep it secret and backed up)`);
  ctx.io.err(`Wrote ${paths.publicKey}${keys.certificatePem ? ` and ${paths.certificate}` : ''}`);
  ctx.io.err(
    `Registered key "${keyId}" (${algorithmFor(s.config.framework)}) for ${s.config.app}.`,
  );
  if (s.config.framework === 'react-native') {
    const raw = rawEd25519Base64(keys.publicPem);
    ctx.io.err('Put the public key in the app (AndroidManifest.xml and Info.plist):');
    ctx.io.out(`<meta-data android:name="dev.ota.publicKey" android:value="${raw}" />`);
    ctx.io.out(`<key>OTAPublicKey</key><string>${raw}</string>`);
  }
  return paths;
}

export const register: Register = (program, action) => {
  const keys = program.command('keys').description('Manage the signing keys for this app');

  keys
    .command('init')
    .description(
      "Create this app's signing key (ota.json signing.keyId) and register its public key",
    )
    .action(
      action(async (ctx) => {
        const s = await session(ctx);
        if (isManaged(s.config)) {
          throw new CliError(
            `This app's signing key "${s.config.signing.keyId}" is managed by OTA: there is no key to create. ` +
              '`ota release` signs with it.',
          );
        }
        const paths = await createKey(ctx, s, s.config.signing.keyId);
        if (
          s.config.signing.privateKey !== paths.privateKey ||
          (s.config.framework === 'expo' && s.config.signing.certificate !== paths.certificate)
        ) {
          await writeConfig(
            s.dir,
            { ...s.config, signing: signingFor(s, s.config.signing.keyId) },
            { force: true },
          );
        }
      }),
    );

  keys
    .command('list')
    .description("List the app's keys on the server")
    .action(
      action(async (ctx) => {
        const s = await session(ctx);
        const list = await s.api.get<KeyDetails[]>(`${appPath(s.config)}/keys`);
        if (list.length === 0) ctx.io.err('No keys yet. Run `ota keys init`.');
        for (const k of list) {
          const who = k.custody === 'managed' ? 'managed by OTA' : 'your own key';
          ctx.io.out(
            `${k.keyId.padEnd(16)} ${k.algorithm.padEnd(16)} ${k.status.padEnd(8)} ${who}`,
          );
        }
      }),
    );

  keys
    .command('rotate')
    .description('Create and register a new key, and sign future releases with it')
    .requiredOption('--key-id <id>', 'the new key id')
    .option(
      '--own-key',
      'make the key on this machine and keep the private key (default: OTA holds it)',
    )
    .action(
      action(async (ctx, opts: { keyId: string; ownKey?: boolean }) => {
        const s = await session(ctx);
        if (opts.keyId === s.config.signing.keyId)
          throw new CliError(`"${opts.keyId}" is already the current key.`);
        let signing: OtaConfig['signing'];
        if (opts.ownKey) {
          await createKey(ctx, s, opts.keyId);
          signing = signingFor(s, opts.keyId);
        } else {
          await s.api.post(`${appPath(s.config)}/keys`, { keyId: opts.keyId, custody: 'managed' });
          const key = (await s.api.get<KeyDetails[]>(`${appPath(s.config)}/keys`)).find(
            (k) => k.keyId === opts.keyId,
          );
          if (!key) throw new CliError(`Key "${opts.keyId}" was not found after creating it.`);
          signing = await writeManagedKey(s.dir, s.config.framework, key);
          ctx.io.err(managedLine(opts.keyId));
          ctx.io.err(`Wrote ${signing.certificate ?? signing.publicKey}`);
          if (s.config.framework === 'react-native') {
            const raw = rawEd25519Base64(key.publicKey);
            ctx.io.err('Put the public key in the app (AndroidManifest.xml and Info.plist):');
            ctx.io.out(`<meta-data android:name="dev.ota.publicKey" android:value="${raw}" />`);
            ctx.io.out(`<key>OTAPublicKey</key><string>${raw}</string>`);
          }
        }
        await writeConfig(s.dir, { ...s.config, signing }, { force: true });
        ctx.io.err(`ota.json now signs with "${opts.keyId}".`);
        ctx.io.err(
          'Apps only accept releases signed with a key they were built with: ship a new store build with the new ' +
            `${s.config.framework === 'expo' ? 'certificate' : 'public key'} before releasing with it. ` +
            `The old key stays active until you retire it in the dashboard.`,
        );
      }),
    );
};

function signingFor(s: Session, keyId: string) {
  const p = keyPaths(keyId);
  return {
    keyId,
    privateKey: p.privateKey,
    ...(s.config.framework === 'expo' && { certificate: p.certificate }),
  };
}
