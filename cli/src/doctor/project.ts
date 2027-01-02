import { createPublicKey, X509Certificate } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expoConfig } from '../adapters/expo.js';
import { CONFIG_FILE, loadConfig, type OtaConfig } from '../core/config.js';
import { readToken } from '../core/credentials.js';
import { CliError } from '../core/errors.js';
import { Api } from '../core/api.js';
import { checkManagedKey, checkSigner } from '../core/publish.js';
import { appPath } from '../core/session.js';
import { isManaged, loadSigner, type Signer } from '../core/signing.js';
import type { Ctx } from '../core/context.js';
import { adapterContext } from '../core/context.js';
import {
  androidValues,
  hasObservability,
  iosValues,
  isBuildTimeValue,
  NATIVE_KEYS,
  type NativeKey,
  observabilityPluginProps,
  rawEd25519Base64,
} from '../core/native-config.js';
import type { CheckResult } from './checks.js';

const ok = (name: string, detail: string): CheckResult => ({ name, status: 'ok', detail });
const fail = (name: string, detail: string, hint?: string): CheckResult => ({
  name,
  status: 'fail',
  detail,
  hint,
});

function findConfigDir(from: string): string | null {
  let dir = path.resolve(from);
  for (;;) {
    if (existsSync(path.join(dir, CONFIG_FILE))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

const spkiOf = (pem: string) =>
  (pem.includes('CERTIFICATE') ? new X509Certificate(pem).publicKey : createPublicKey(pem))
    .export({ type: 'spki', format: 'der' })
    .toString('base64');

/** Checks for the project in (or above) the current folder; [] when there is no ota.json. */
export async function projectChecks(ctx: Ctx): Promise<CheckResult[]> {
  const dir = findConfigDir(ctx.io.cwd);
  if (!dir) return [];
  const { config } = await loadConfig(dir, ctx.env);
  const out: CheckResult[] = [];

  // Login, then the app: one request answers both (works for personal and CI tokens).
  const token = readToken(ctx.env, config.server);
  if (!token) {
    out.push(
      fail(
        'login',
        `not logged in to ${config.server}`,
        'Run `ota login` (or set OTA_TOKEN in CI).',
      ),
    );
    return out;
  }
  const res = await fetch(`${config.server}${appPath(config)}`, {
    headers: { authorization: `Bearer ${token.token}` },
  }).catch((err: Error) => err);
  if (res instanceof Error) {
    out.push(
      fail(
        'login',
        `can't reach ${config.server}: ${res.message}`,
        'Check ota.json "server" and your network.',
      ),
    );
    return out;
  }
  if (res.status === 401) {
    out.push(
      fail(
        'login',
        `the server refused ${token.source === 'env' ? 'OTA_TOKEN' : 'the saved token'}`,
        token.source === 'env' ? 'Check OTA_TOKEN.' : 'Run `ota login`.',
      ),
    );
    return out;
  }
  out.push(
    ok(
      'login',
      token.token.startsWith('ota_ci_')
        ? `CI token for ${config.server}`
        : `logged in to ${config.server}`,
    ),
  );
  if (!res.ok) {
    out.push(
      fail(
        'app',
        `no app "${config.app}" in ${config.org}/${config.project} (${res.status})`,
        'Check ota.json, or run `ota init`.',
      ),
    );
    return out;
  }
  const app = (await res.json()) as { id: string; ingestKey?: string };
  out.push(ok('app', `${config.org}/${config.project}/${config.app} (${app.id})`));

  // The signing key, and whether the server has it. `publicPem`: the key the app must trust.
  const api = new Api(config.server, token.token, token.source);
  let publicPem: string | undefined;
  if (isManaged(config)) {
    out.push(
      ok('signing key', `managed by OTA (key ${config.signing.keyId}), no private key here`),
    );
    try {
      publicPem = (await checkManagedKey(api, appPath(config), config.signing.keyId)).publicKey;
      out.push(ok('server key', `"${config.signing.keyId}" is active on the server`));
    } catch (err) {
      if (!(err instanceof CliError)) throw err;
      out.push(fail('server key', err.message, 'Run `ota keys list`, and fix ota.json signing.'));
    }
  } else {
    let signer: Signer | null = null;
    try {
      signer = loadSigner(ctx.env, config, dir);
      out.push(
        ok(
          'signing key',
          ctx.env.OTA_SIGNING_KEY ? 'OTA_SIGNING_KEY' : (config.signing.privateKey ?? ''),
        ),
      );
    } catch (err) {
      if (!(err instanceof CliError)) throw err;
      out.push(
        fail('signing key', err.message, 'Run `ota keys init`, or set OTA_SIGNING_KEY in CI.'),
      );
    }
    if (signer) {
      try {
        await checkSigner(api, appPath(config), signer);
        out.push(ok('server key', `"${signer.keyId}" is active on the server`));
        publicPem = signer.publicPem;
      } catch (err) {
        if (!(err instanceof CliError)) throw err;
        out.push(fail('server key', err.message, 'Run `ota keys init`, or fix ota.json signing.'));
      }
    }
  }

  // Crash reporting: only when the app has @ota/observability.
  const ingestKey = (await hasObservability(dir)) ? (app.ingestKey ?? '') : undefined;
  if (config.framework === 'expo')
    out.push(...(await expoChecks(ctx, config, dir, app.id, publicPem, ingestKey)));
  else out.push(...(await reactNativeChecks(config, dir, app.id, publicPem, ingestKey)));
  return out;
}

function observabilityCheck(want: string, found: (string | undefined)[]): CheckResult {
  return want &&
    found.length > 0 &&
    found.every((v) => v === want || (v !== undefined && isBuildTimeValue(v)))
    ? ok('observability', 'ingest key matches')
    : fail(
        'observability',
        'ingest key missing or different',
        "Run `ota init --force` to write the app's ingest key, then make a new build.",
      );
}

/** The engine's values in the main AndroidManifest.xml and the app Info.plist, against what they must be. */
async function reactNativeChecks(
  config: OtaConfig,
  dir: string,
  appId: string,
  publicPem?: string,
  ingestKey?: string,
): Promise<CheckResult[]> {
  const want: Partial<Record<NativeKey, string>> = {
    serverUrl: config.server.replace(/\/+$/, ''),
    appId,
  };
  if (publicPem) {
    try {
      want.publicKey = rawEd25519Base64(publicPem);
    } catch {
      // A non-Ed25519 signing key already fails "server key"; nothing to compare here.
    }
  }
  const out: CheckResult[] = [];
  const platforms = [
    ['android', config.platforms.includes('android') ? await androidValues(dir) : undefined],
    ['ios', config.platforms.includes('ios') ? await iosValues(dir) : undefined],
  ] as const;
  for (const [platform, have] of platforms) {
    if (!have) continue;
    for (const key of Object.keys(want) as NativeKey[]) {
      const name = `${platform} ${key}`;
      const setting = platform === 'android' ? `dev.ota.${key}` : NATIVE_KEYS[key];
      const expected = want[key]!;
      const value = have[key];
      if (value === undefined) out.push(fail(name, 'not set', `Set ${setting} to ${expected}`));
      else if (isBuildTimeValue(value))
        out.push({ name, status: 'warn', detail: 'set at build time, not checked' });
      else if ((key === 'serverUrl' ? value.replace(/\/+$/, '') : value) === expected)
        out.push(ok(name, value));
      else out.push(fail(name, `is ${value}`, `Set ${setting} to ${expected}`));
    }
  }
  if (ingestKey !== undefined) {
    const found = platforms.filter(([, have]) => have).map(([, have]) => have!.ingestKey);
    out.push(observabilityCheck(ingestKey, found));
  }
  return out;
}

async function expoChecks(
  ctx: Ctx,
  config: OtaConfig,
  dir: string,
  appId: string,
  publicPem?: string,
  ingestKey?: string,
): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  const certPath = config.signing.certificate;
  if (!certPath || !existsSync(path.join(dir, certPath))) {
    out.push(
      fail(
        'certificate',
        `${certPath ?? 'signing.certificate'} is missing`,
        'Run `ota keys init`.',
      ),
    );
  } else if (publicPem) {
    const same = spkiOf(readFileSync(path.join(dir, certPath), 'utf8')) === spkiOf(publicPem);
    out.push(
      same
        ? ok('certificate', `${certPath} matches the signing key`)
        : fail(
            'certificate',
            `${certPath} is for a different key than the signing key`,
            'Use the certificate made with this key.',
          ),
    );
  }

  const want = `${config.server}/v1/expo/${appId}/manifest`;
  let cfg: Record<string, unknown>;
  try {
    cfg = await expoConfig(adapterContext(ctx, { dir, config }), 'prebuild');
  } catch (err) {
    out.push(fail('updates.url', (err as Error).message));
    return out;
  }
  if (ingestKey !== undefined)
    out.push(observabilityCheck(ingestKey, [observabilityPluginProps(cfg.plugins)?.ingestKey]));
  const updates = (cfg.updates ?? {}) as { url?: string; codeSigningMetadata?: { keyid?: string } };
  out.push(
    updates.url === want
      ? ok('updates.url', want)
      : fail(
          'updates.url',
          `is ${updates.url ?? 'not set'}`,
          `Set "updates.url" to ${want} (see \`ota init\`).`,
        ),
  );
  const keyid = updates.codeSigningMetadata?.keyid;
  out.push(
    keyid === config.signing.keyId
      ? ok('codeSigningMetadata', `keyid "${keyid}"`)
      : fail(
          'codeSigningMetadata',
          `keyid is ${keyid ? `"${keyid}"` : 'not set'}`,
          `Set updates.codeSigningMetadata.keyid to "${config.signing.keyId}".`,
        ),
  );

  const manifest = path.join(dir, 'android/app/src/main/AndroidManifest.xml');
  if (existsSync(manifest)) {
    const tag = /<meta-data\b[^>]*expo\.modules\.updates\.EXPO_UPDATE_URL[^>]*>/.exec(
      readFileSync(manifest, 'utf8'),
    )?.[0];
    const baked = tag ? /android:value="([^"]+)"/.exec(tag)?.[1] : undefined;
    out.push(
      baked === want
        ? ok('android prebuild', 'AndroidManifest.xml has the update URL')
        : fail(
            'android prebuild',
            `AndroidManifest.xml has ${baked ?? 'no update URL'}`,
            'Run `npx expo prebuild`, then rebuild the app.',
          ),
    );
  }
  return out;
}
