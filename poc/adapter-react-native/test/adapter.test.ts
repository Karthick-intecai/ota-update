import { fileURLToPath } from 'node:url';
import { assertConformant, type AdapterContext, type Platform } from '@ota/poc-adapter-api';
import { describe, expect, it } from 'vitest';
import adapter from '../src/index.ts';

const fx = (p: string) => fileURLToPath(new URL(`./fixtures/${p}`, import.meta.url));
const ctx = (platform: Platform, options: Record<string, unknown> = {}): AdapterContext => ({
  projectDir: fx('project'),
  options: { bundleDir: fx(`bundle-${platform}`), ...options },
  log: () => {},
});

describe('adapter-react-native', () => {
  it('is api v1 with id react-native', () => {
    expect(adapter.descriptor).toEqual({ id: 'react-native', apiVersion: 1 });
  });

  it.each(['android', 'ios'] as const)('conforms on %s', async (platform) => {
    const set = await assertConformant(adapter, ctx(platform), platform);
    expect(set.runtimeId).toBe('poc-2');
    expect(set.metadata).toEqual({});
  });

  it('reads the runtime from AndroidManifest meta-data and Info.plist', async () => {
    expect(await adapter.resolveRuntimeId(ctx('android'), 'android')).toBe('poc-2');
    expect(await adapter.resolveRuntimeId(ctx('ios'), 'ios')).toBe('poc-2');
  });

  it('maps the bundle output: platform bundle as launch, every other file as an asset', async () => {
    const a = await adapter.build(ctx('android'), 'android');
    expect(a.files.map((f) => [f.role, f.path])).toEqual([
      ['launch', 'index.android.bundle'],
      ['asset', 'drawable-mdpi/logo.png'],
    ]);
    const i = await adapter.build(ctx('ios'), 'ios');
    expect(i.files.map((f) => [f.role, f.path])).toEqual([
      ['launch', 'main.jsbundle'],
      ['asset', 'assets/logo.png'],
    ]);
  });

  it('fails clearly when the bundle output has no launch bundle', async () => {
    await expect(adapter.build(ctx('android', { bundleDir: fx('bundle-ios') }), 'android')).rejects.toThrow(
      'index.android.bundle',
    );
  });

  it('fails clearly when the project declares no runtime', async () => {
    await expect(adapter.resolveRuntimeId({ ...ctx('android'), projectDir: fx('.') }, 'android')).rejects.toThrow(
      'dev.ota.runtimeVersion',
    );
  });
});
