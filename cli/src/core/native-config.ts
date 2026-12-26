/**
 * The values a bare React Native app needs for the OTA engine (spec Phase 2.5 §6.4): the Android
 * `<meta-data>` lines and the iOS Info.plist keys, and readers for what a project already has.
 */
import { createPublicKey } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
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
