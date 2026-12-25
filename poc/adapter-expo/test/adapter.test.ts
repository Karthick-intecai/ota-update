import { fileURLToPath } from 'node:url';
import { assertConformant, type AdapterContext } from '@ota/poc-adapter-api';
import { describe, expect, it } from 'vitest';
import adapter from '../src/index.ts';

const fx = (p: string) => fileURLToPath(new URL(`./fixtures/${p}`, import.meta.url));
const ctx = (options: Record<string, unknown> = {}): AdapterContext => ({
  projectDir: fx('.'),
  options: { exportDir: fx('export'), expoConfigFile: fx('expo-config.json'), ...options },
  log: () => {},
});

describe('adapter-expo', () => {
  it('is api v1 with id expo', () => {
    expect(adapter.descriptor).toEqual({ id: 'expo', apiVersion: 1 });
  });

  it.each(['android', 'ios'] as const)('conforms on %s', async (platform) => {
    const set = await assertConformant(adapter, ctx(), platform);
    expect(set.runtimeId).toBe('poc-1');
    expect(set.metadata.expoClient).toMatchObject({ runtimeVersion: 'poc-1', slug: 'sdk-58' });
  });

  it('maps the export: bundle as launch, assets with their extensions', async () => {
    const set = await adapter.build(ctx(), 'android');
    expect(set.files.map((f) => [f.role, f.path, f.contentType])).toEqual([
      ['launch', '_expo/static/js/android/entry-abc.hbc', 'application/javascript'],
      ['asset', 'assets/9f8e7d.png', 'image/png'],
      ['asset', 'assets/1a2b3c.ttf', 'font/ttf'],
    ]);
    expect(set.files[1]!.localPath).toBe(fx('export/assets/9f8e7d'));
  });

  it('refuses a runtimeVersion policy object', async () => {
    await expect(adapter.resolveRuntimeId(ctx({ expoConfigFile: fx('expo-config-policy.json') }), 'android')).rejects.toThrow(
      'runtimeVersion must be a string',
    );
  });

  it('refuses an export without the platform', async () => {
    await expect(adapter.build(ctx({ exportDir: fx('.') }), 'android')).rejects.toThrow('metadata.json');
  });
});
