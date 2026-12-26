import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import {
  adapters,
  detectFramework,
  type ArtifactSet,
  type DraftFacts,
} from '../src/adapters/index.js';
import type { OtaConfig } from '../src/core/config.js';

// The server's own checkers, loaded through vite (the server's sources are not part of this
// package's typecheck, so they're typed here by the fields the tests use).
interface ServerDraft {
  releaseId: string;
  sequence: number;
  createdAt: Date;
  runtimeVersion: string;
  platform: 'android' | 'ios';
  assetBaseUrl: string;
  files: (Omit<ArtifactSet['files'][number], 'localPath'> & { ord: number })[];
}
interface Checker {
  checkDescription(bytes: Buffer, draft: ServerDraft): { field: string; message: string }[];
  checkRollback(bytes: Buffer, draft: ServerDraft): { field: string; message: string }[];
}
const PROTOCOLS = fileURLToPath(new URL('../../server/src/releases/protocols/', import.meta.url));
const { expoUpdatesV1 } = (await import(/* @vite-ignore */ `${PROTOCOLS}expo-updates-v1`)) as {
  expoUpdatesV1: Checker;
};
const { nativeV1 } = (await import(/* @vite-ignore */ `${PROTOCOLS}native-v1`)) as {
  nativeV1: Checker;
};

const FIX = fileURLToPath(new URL('./fixtures/', import.meta.url));
const EXPO_DIR = path.join(FIX, 'expo-app');
const RN_DIR = path.join(FIX, 'rn-app');
const log = () => {};
const cfg = (framework: OtaConfig['framework'], extra: Partial<OtaConfig> = {}): OtaConfig => ({
  server: 'http://x',
  org: 'o',
  project: 'p',
  app: 'a',
  framework,
  platforms: ['android'],
  signing: { keyId: 'main', privateKey: 'keys/x.pem' },
  ...extra,
});

const draft = (set: ArtifactSet): DraftFacts => ({
  releaseId: '0193f3a2-7c1d-7000-8000-000000000001',
  sequence: 7,
  rollbackSequence: 8,
  createdAt: '2026-12-26T10:00:00.000Z',
  rollbackCommitTime: '2026-12-26T10:00:00.001Z',
  runtimeVersion: set.runtimeVersion,
  platform: set.platform,
  assetBaseUrl: 'http://ota.test/v1/assets/app_123',
});
const serverDraft = (d: DraftFacts, set: ArtifactSet): ServerDraft => ({
  releaseId: d.releaseId,
  sequence: d.sequence,
  createdAt: new Date(d.createdAt),
  runtimeVersion: d.runtimeVersion,
  platform: d.platform,
  assetBaseUrl: d.assetBaseUrl,
  files: set.files.map(({ localPath: _l, ...f }, ord) => ({ ord, ...f })),
});

describe('expo adapter', () => {
  const ctx = {
    projectDir: EXPO_DIR,
    config: cfg('expo'),
    log,
    exportDir: path.join(EXPO_DIR, 'dist'),
    expoConfigFile: path.join(EXPO_DIR, 'expo-config.json'),
  };

  test('build from an export folder maps the launch file and the asset', async () => {
    const set = await adapters.expo.build(ctx, 'android');
    expect(set.runtimeVersion).toBe('1.0.0');
    expect(set.files.map((f) => [f.role, f.path, f.contentType])).toEqual([
      ['launch', '_expo/static/js/android/index-0123.hbc', 'application/javascript'],
      ['asset', 'assets/5f1e.png', 'image/png'],
    ]);
    expect(set.files[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  test('describe() bytes pass the server checker', async () => {
    const set = await adapters.expo.build(ctx, 'android');
    const d = draft(set);
    const { description, rollback } = adapters.expo.describe(d, set);
    expect(expoUpdatesV1.checkDescription(description, serverDraft(d, set))).toEqual([]);
    expect(expoUpdatesV1.checkRollback(rollback, serverDraft(d, set))).toEqual([]);
    expect(JSON.parse(description.toString()).extra.expoClient.slug).toBe('fixture');
  });

  test('a runtimeVersion policy object is refused with a fix', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ota-expo-'));
    const file = path.join(dir, 'cfg.json');
    writeFileSync(file, JSON.stringify({ slug: 'x', runtimeVersion: { policy: 'appVersion' } }));
    await expect(
      adapters.expo.runtimeVersion({ ...ctx, expoConfigFile: file }, 'android'),
    ).rejects.toThrow(/set runtimeVersion to a string/);
  });
});

describe('react-native adapter', () => {
  const ctx = {
    projectDir: RN_DIR,
    config: cfg('react-native'),
    log,
    exportDir: path.join(RN_DIR, 'bundle-android'),
  };

  test('runtime from ota.json wins over the native project', async () => {
    const c = { ...ctx, config: cfg('react-native', { runtimeVersion: '9.9.9' }) };
    expect(await adapters['react-native'].runtimeVersion(c, 'android')).toBe('9.9.9');
  });

  test('runtime from the AndroidManifest meta-data the engine reads', async () => {
    expect(await adapters['react-native'].runtimeVersion(ctx, 'android')).toBe('2.0.0');
  });

  test('a build-time placeholder in the native project is not a runtime: an error naming ota.json', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ota-rn-'));
    mkdirSync(path.join(dir, 'android/app/src/main'), { recursive: true });
    writeFileSync(
      path.join(dir, 'android/app/src/main/AndroidManifest.xml'),
      '<manifest><application><meta-data android:name="dev.ota.runtimeVersion" android:value="${otaRuntimeVersion}" /></application></manifest>',
    );
    mkdirSync(path.join(dir, 'ios/App'), { recursive: true });
    writeFileSync(
      path.join(dir, 'ios/App/Info.plist'),
      '<plist><dict><key>OTARuntimeVersion</key><string>$(OTA_RUNTIME_VERSION)</string></dict></plist>',
    );
    const c = { ...ctx, projectDir: dir };
    await expect(adapters['react-native'].runtimeVersion(c, 'android')).rejects.toThrow(
      /runtimeVersion/,
    );
    await expect(adapters['react-native'].runtimeVersion(c, 'ios')).rejects.toThrow(
      /runtimeVersion/,
    );
  });

  test('no runtime anywhere → an error naming ota.json', async () => {
    await expect(adapters['react-native'].runtimeVersion(ctx, 'ios')).rejects.toThrow(
      /runtimeVersion/,
    );
  });

  test('describe() bytes pass the server checker', async () => {
    const set = await adapters['react-native'].build(ctx, 'android');
    expect(set.files.map((f) => [f.role, f.path])).toEqual([
      ['launch', 'index.android.bundle'],
      ['asset', 'assets/logo.png'],
    ]);
    const d = draft(set);
    const { description, rollback } = adapters['react-native'].describe(d, set);
    expect(nativeV1.checkDescription(description, serverDraft(d, set))).toEqual([]);
    expect(nativeV1.checkRollback(rollback, serverDraft(d, set))).toEqual([]);
  });
});

describe('detectFramework', () => {
  test('expo, react-native, neither', async () => {
    expect(await detectFramework(EXPO_DIR)).toBe('expo');
    expect(await detectFramework(RN_DIR)).toBe('react-native');
    expect(await detectFramework(mkdtempSync(path.join(tmpdir(), 'ota-none-')))).toBeNull();
  });
});
