/**
 * The values a bare React Native app needs for the OTA engine (spec Phase 2.5 §6.4): the Android
 * `<meta-data>` lines and the iOS Info.plist keys, and readers for what a project already has.
 */
import { createPublicKey } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CliError } from './errors.js';

/** The 32 raw bytes of an Ed25519 public key (the end of its SPKI DER), base64: what the engine reads. */
export function rawEd25519Base64(publicPem: string): string {
  const key = createPublicKey(publicPem);
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new CliError(
      `The signing key is ${key.asymmetricKeyType}, not Ed25519: React Native apps need Ed25519.`,
    );
  }
  return key.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
}

export interface NativeValueInput {
  server: string;
  appId: string;
  channel: string;
  runtimeVersion: string;
  publicKey?: string;
  /** Crash reporting (@ota/observability): only when the app has the package. */
  ingestKey?: string;
}

const xml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Android meta-data name → iOS Info.plist key. */
export const NATIVE_KEYS = {
  serverUrl: 'OTAServerURL',
  appId: 'OTAAppId',
  channel: 'OTAChannel',
  runtimeVersion: 'OTARuntimeVersion',
  publicKey: 'OTAPublicKey',
  ingestKey: 'OTAIngestKey',
} as const;
export type NativeKey = keyof typeof NATIVE_KEYS;

/** The lines to paste: one `<meta-data>` per value, and one `<key>/<string>` pair per value. */
export function nativeValues(v: NativeValueInput): { android: string; ios: string } {
  const values: Record<NativeKey, string | undefined> = {
    serverUrl: v.server,
    appId: v.appId,
    channel: v.channel,
    runtimeVersion: v.runtimeVersion,
    publicKey: v.publicKey,
    ingestKey: v.ingestKey,
  };
  const entries = (Object.keys(NATIVE_KEYS) as NativeKey[])
    .map((k) => [k, values[k]] as const)
    .filter((e): e is readonly [NativeKey, string] => e[1] !== undefined);
  return {
    android: entries
      .map(([k, val]) => `<meta-data android:name="dev.ota.${k}" android:value="${xml(val)}" />`)
      .join('\n'),
    ios: entries
      .map(([k, val]) => `<key>${NATIVE_KEYS[k]}</key><string>${xml(val)}</string>`)
      .join('\n'),
  };
}

/** `${gradleProperty}` or `$(XCODE_SETTING)`: filled in at build time, so its value can't be read here. */
export const isBuildTimeValue = (v: string) => /\$\{[^}]*\}|\$\([^)]*\)/.test(v);

const unxml = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

export const ANDROID_MANIFEST = 'android/app/src/main/AndroidManifest.xml';

/** The app's `dev.ota.*` meta-data values, or undefined when there is no main AndroidManifest.xml. */
export async function androidValues(
  dir: string,
): Promise<Partial<Record<NativeKey, string>> | undefined> {
  const file = path.join(dir, ANDROID_MANIFEST);
  if (!existsSync(file)) return undefined;
  const out: Partial<Record<NativeKey, string>> = {};
  for (const [tag] of (await readFile(file, 'utf8')).matchAll(/<meta-data\b[^>]*>/g)) {
    const name = /android:name="dev\.ota\.([A-Za-z]+)"/.exec(tag)?.[1];
    const value = /android:value="([^"]*)"/.exec(tag)?.[1];
    if (name && name in NATIVE_KEYS && value !== undefined) out[name as NativeKey] = unxml(value);
  }
  return out;
}

/** The app target's Info.plist (`ios/<target>/Info.plist`, not Pods, build output or test targets). */
export async function iosPlistFile(dir: string): Promise<string | undefined> {
  const ios = path.join(dir, 'ios');
  if (!existsSync(ios)) return undefined;
  const dirs = (await readdir(ios, { withFileTypes: true }))
    .filter(
      (d) => d.isDirectory() && !/^(Pods|build)$|Tests$|\.xc(odeproj|workspace)$/.test(d.name),
    )
    .map((d) => d.name)
    .sort();
  for (const d of dirs) {
    const plist = path.join(ios, d, 'Info.plist');
    if (existsSync(plist)) return plist;
  }
  return undefined;
}

/** The app's OTA Info.plist values, or undefined when there is no app Info.plist. */
export async function iosValues(
  dir: string,
): Promise<Partial<Record<NativeKey, string>> | undefined> {
  const file = await iosPlistFile(dir);
  if (!file) return undefined;
  const text = await readFile(file, 'utf8');
  const out: Partial<Record<NativeKey, string>> = {};
  for (const k of Object.keys(NATIVE_KEYS) as NativeKey[]) {
    const m = new RegExp(`<key>${NATIVE_KEYS[k]}</key>\\s*<string>([^<]*)</string>`).exec(text);
    if (m) out[k] = unxml(m[1]!);
  }
  return out;
}

/** Whether the app depends on @ota/observability (crash reporting). */
export async function hasObservability(dir: string): Promise<boolean> {
  try {
    const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return '@ota/observability' in { ...pkg.dependencies, ...pkg.devDependencies };
  } catch {
    return false;
  }
}

export const OBSERVABILITY_PLUGIN = '@ota/observability';

export interface ObservabilityPluginProps {
  ingestKey: string;
  appId: string;
  serverUrl: string;
}

/** The plugin's options in an Expo config's plugins list, or undefined when it isn't there. */
export function observabilityPluginProps(
  plugins: unknown,
): Partial<ObservabilityPluginProps> | undefined {
  if (!Array.isArray(plugins)) return undefined;
  for (const p of plugins) {
    if (p === OBSERVABILITY_PLUGIN) return {};
    if (Array.isArray(p) && p[0] === OBSERVABILITY_PLUGIN)
      return (p[1] ?? {}) as Partial<ObservabilityPluginProps>;
  }
  return undefined;
}

/**
 * Adds (or updates) `["@ota/observability", props]` in app.json's `expo.plugins`. Returns false
 * when there is no app.json with an "expo" object (app.config.js: the caller prints the entry).
 */
export async function writeObservabilityPlugin(
  dir: string,
  props: ObservabilityPluginProps,
): Promise<boolean> {
  const file = path.join(dir, 'app.json');
  if (!existsSync(file)) return false;
  const json = JSON.parse(await readFile(file, 'utf8')) as { expo?: { plugins?: unknown[] } };
  if (!json.expo || typeof json.expo !== 'object') return false;
  const plugins = (json.expo.plugins ?? []).filter(
    (p) => p !== OBSERVABILITY_PLUGIN && !(Array.isArray(p) && p[0] === OBSERVABILITY_PLUGIN),
  );
  plugins.push([OBSERVABILITY_PLUGIN, props]);
  json.expo.plugins = plugins;
  await writeFile(file, `${JSON.stringify(json, null, 2)}\n`);
  return true;
}
