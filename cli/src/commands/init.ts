import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { detectFramework } from '../adapters/index.js';
import type { Api } from '../core/api.js';
import {
  CONFIG_FILE,
  writeConfig,
  type Framework,
  type OtaConfig,
  type Platform,
} from '../core/config.js';
import type { Ctx, Register } from '../core/context.js';
import { CliError } from '../core/errors.js';
import { apiFor } from '../core/session.js';
import { managedLine, pickManagedKey, writeManagedKey } from '../core/managed.js';
import type { KeyDetails } from '../core/publish.js';
import { keyPaths } from '../core/signing.js';
import { resolveServer } from './login.js';
import {
  ANDROID_MANIFEST,
  androidValues,
  hasObservability,
  iosValues,
  isBuildTimeValue,
  nativeValues,
  OBSERVABILITY_PLUGIN,
  rawEd25519Base64,
  writeObservabilityPlugin,
} from '../core/native-config.js';
import { existsSync, readFileSync } from 'node:fs';

interface AppView {
  id: string;
  slug: string;
  name: string;
  framework: Framework;
  platforms: Platform[];
  /** Crash reporting key (Phase 3); absent on servers before it. */
  ingestKey?: string;
}

interface InitOpts {
  server?: string;
  org?: string;
  project?: string;
  app?: string;
  create?: boolean;
  platforms?: string;
  force?: boolean;
}

/** The flag's value, else a prompt over `choices` (slugs), else an error naming the flag. */
async function choose(
  ctx: Ctx,
  flag: string | undefined,
  what: string,
  choices: () => Promise<string[]>,
): Promise<string> {
  if (flag) return flag;
  if (!ctx.io.prompt) throw new CliError(`Pass --${what} <slug> (no terminal to ask in).`);
  const list = await choices();
  if (list.length === 0 && what !== 'app')
    throw new CliError(`You have no ${what}s yet. Create one in the dashboard first.`);
  const answer = await ctx.io.prompt(`Which ${what}?`, list);
  if (!answer) throw new CliError(`No ${what} chosen.`);
  return answer;
}

function parsePlatforms(value: string | undefined): Platform[] {
  if (!value) return ['android', 'ios'];
  const list = value.split(',').map((p) => p.trim());
  for (const p of list)
    if (p !== 'android' && p !== 'ios')
      throw new CliError(`Unknown platform "${p}" (use android, ios).`);
  return [...new Set(list)] as Platform[];
}

async function findOrCreateApp(
  api: Api,
  base: string,
  slug: string,
  framework: Framework,
  opts: InitOpts,
): Promise<AppView> {
  const existing = (await api.get<AppView[]>(`${base}/apps`)).find((a) => a.slug === slug);
  if (existing) {
    if (existing.framework !== framework) {
      throw new CliError(
        `App "${slug}" is a ${existing.framework} app, but this folder is ${framework}.`,
      );
    }
    return existing;
  }
  if (!opts.create)
    throw new CliError(`No app "${slug}" in this project. Add --create to create it.`);
  return api.post<AppView>(`${base}/apps`, {
    name: slug,
    slug,
    framework,
    platforms: parsePlatforms(opts.platforms),
  });
}

/** Where `ota init` writes the organization's recovery root certificate (Expo). */
export const RECOVERY_ROOT_FILE = 'keys/ota-recovery-root.pem';

function expoBlock(server: string, app: AppView, keyId: string, recovery: boolean): string {
  return [
    '"updates": {',
    `  "url": "${server}/v1/expo/${app.id}/manifest",`,
    `  "codeSigningCertificate": "./${recovery ? RECOVERY_ROOT_FILE : keyPaths(keyId).certificate}",`,
    `  "codeSigningMetadata": { "keyid": "${keyId}", "alg": "rsa-v1_5-sha256" }${recovery ? ',' : ''}`,
    ...(recovery ? ['  "codeSigningIncludeManifestResponseCertificateChain": true'] : []),
    '},',
    '"runtimeVersion": "1.0.0"',
  ].join('\n');
}

interface RecoverySetView {
  holders: { holder: number; ed25519PublicKey: string; certificate: string }[];
  /** The set this one replaced: builds trust both until most users have a new build. */
  previousHolders?: { holder: number; ed25519PublicKey: string }[];
}

/** The organization's recovery set, or null when it has none. */
async function recoverySetOf(api: Api, org: string): Promise<RecoverySetView | null> {
  try {
    return await api.get<RecoverySetView>(`/v1/orgs/${encodeURIComponent(org)}/recovery`);
  } catch (err) {
    if (err instanceof CliError && err.code === 'no_recovery_set') return null;
    throw err;
  }
}

async function init(ctx: Ctx, opts: InitOpts): Promise<void> {
  const dir = path.resolve(ctx.io.cwd);
  if (existsSync(path.join(dir, CONFIG_FILE)) && !opts.force) {
    throw new CliError(`${path.join(dir, CONFIG_FILE)} already exists. Use --force to replace it.`);
  }
  const framework = await detectFramework(dir);
  if (!framework)
    throw new CliError(
      `${dir} is not an Expo or React Native app (no expo or react-native in package.json).`,
    );
  const server = await resolveServer(ctx, opts.server);
  const { api } = apiFor(ctx, server);

  const org = await choose(ctx, opts.org, 'org', async () =>
    (await api.get<{ slug: string }[]>('/v1/orgs')).map((o) => o.slug),
  );
  const project = await choose(ctx, opts.project, 'project', async () =>
    (await api.get<{ slug: string }[]>(`/v1/orgs/${org}/projects`)).map((p) => p.slug),
  );
  const base = `/v1/orgs/${encodeURIComponent(org)}/projects/${encodeURIComponent(project)}`;
  const slug = await choose(ctx, opts.app, 'app', async () =>
    (await api.get<AppView[]>(`${base}/apps`)).map((a) => a.slug),
  );
  const app = await findOrCreateApp(api, base, slug, framework, opts);

  // A managed key (made by the server with the app): write its public half, no private key.
  const appKeys = await api.get<KeyDetails[]>(`${base}/apps/${encodeURIComponent(app.slug)}/keys`);
  const managed = pickManagedKey(appKeys);
  const keyId = managed?.keyId ?? 'main';
  const paths = keyPaths(keyId);
  const signing: OtaConfig['signing'] = managed
    ? await writeManagedKey(dir, framework, managed, { force: opts.force })
    : {
        keyId,
        privateKey: paths.privateKey,
        ...(framework === 'expo' && { certificate: paths.certificate }),
      };
  const config: OtaConfig = {
    server,
    org,
    project,
    app: app.slug,
    framework,
    platforms: app.platforms,
    signing,
  };
  const file = await writeConfig(dir, config, { force: opts.force });
  ctx.io.err(`Wrote ${file} for ${framework} app "${app.slug}" (${app.platforms.join(', ')}).`);
  if (managed) ctx.io.err(managedLine(keyId));
  else ctx.io.err('Next: `ota keys init` creates the signing key.');
  // Recovery keys: build the app to trust the organization's recovery set, not just this key.
  const recovery = managed ? await recoverySetOf(api, org) : null;
  if (recovery && managed!.serial === null) {
    ctx.io.err(
      `Key "${keyId}" is not certified by a recovery key yet: run \`ota recovery certify --file <your recovery file>\` before building the app.`,
    );
  }
  if (framework === 'expo') {
    if (recovery) {
      const root = recovery.holders.find((h) => h.holder === 1)!.certificate;
      await mkdir(path.join(dir, 'keys'), { recursive: true });
      await writeFile(path.join(dir, RECOVERY_ROOT_FILE), root);
      ctx.io.err(`Wrote ${RECOVERY_ROOT_FILE} (the organization's recovery root certificate).`);
    }
    ctx.io.err('Then put this in the "expo" section of app.json (or app.config):');
    ctx.io.out(expoBlock(server, app, keyId, recovery !== null));
    if ((await hasObservability(dir)) && app.ingestKey) {
      const props = {
        ingestKey: app.ingestKey,
        appId: app.id,
        serverUrl: server.replace(/\/+$/, ''),
      };
      if (await writeObservabilityPlugin(dir, props)) {
        ctx.io.err(
          'Crash reporting: added @ota/observability (with the ingest key) to app.json plugins.',
        );
      } else {
        ctx.io.err('Crash reporting: add this to "plugins" in your app config:');
        ctx.io.out(JSON.stringify([OBSERVABILITY_PLUGIN, props]));
      }
    }
    ctx.io.err(
      'After changing it, run `npx expo prebuild` and make a new build: the URL is baked into the native app.',
    );
  } else {
    const androidRt = (await androidValues(dir))?.runtimeVersion;
    const iosRt = (await iosValues(dir))?.runtimeVersion;
    const runtimeVersion = [androidRt, iosRt].find((v) => v && !isBuildTimeValue(v)) ?? '1.0.0';
    const pubFile = path.join(dir, signing.publicKey ?? paths.publicKey);
    const publicKey = existsSync(pubFile)
      ? rawEd25519Base64(readFileSync(pubFile, 'utf8'))
      : undefined;
    const v = nativeValues({
      server,
      appId: app.id,
      channel: 'production',
      runtimeVersion,
      publicKey,
      ingestKey: (await hasObservability(dir)) ? app.ingestKey : undefined,
    });
    const keysValue = recovery
      ? [...recovery.holders, ...(recovery.previousHolders ?? [])]
          .map((h) => h.ed25519PublicKey)
          .join(',')
      : undefined;
    ctx.io.err(`Then put these in ${ANDROID_MANIFEST}, inside <application>:`);
    ctx.io.out(v.android);
    if (keysValue) {
      ctx.io.out(`<meta-data android:name="dev.ota.recoveryKeys" android:value="${keysValue}" />`);
    }
    ctx.io.err('And these in ios/<your app>/Info.plist:');
    ctx.io.out(v.ios);
    if (keysValue) ctx.io.out(`<key>OTARecoveryKeys</key><string>${keysValue}</string>`);
    if (!publicKey)
      ctx.io.err('`ota keys init` prints the dev.ota.publicKey / OTAPublicKey value to add.');
    ctx.io.err('Change the channel to "<environment>/<channel>" to follow another channel.');
  }
}

export const register: Register = (program, action) => {
  program
    .command('init')
    .description('Connect this app folder to an app on the OTA server (writes ota.json)')
    .option('--server <url>', 'the OTA server (default: OTA_SERVER)')
    .option('--org <slug>', 'organization')
    .option('--project <slug>', 'project')
    .option('--app <slug>', 'app')
    .option('--create', 'create the app if it does not exist')
    .option('--platforms <list>', 'platforms for a new app (default android,ios)')
    .option('--force', 'replace an existing ota.json')
    .action(action(async (ctx, opts: InitOpts) => init(ctx, opts)));
};
