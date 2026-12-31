import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const plugin = require('../app.plugin.js') as {
  withIngestKeyAndroid: (manifest: Manifest, key: string | Props) => Manifest;
  withIngestKeyIos: (
    plist: Record<string, unknown>,
    key: string | Props,
  ) => Record<string, unknown>;
};

type Props = { ingestKey: string; appId?: string; serverUrl?: string; testHooks?: boolean };
type MetaData = { $: { 'android:name': string; 'android:value': string } };
type Manifest = { manifest: { application: { 'meta-data'?: MetaData[] }[] } };

describe('Expo config plugin', () => {
  it('adds dev.ota.ingestKey and keeps an existing dev.ota.appId', () => {
    const manifest: Manifest = {
      manifest: {
        application: [
          { 'meta-data': [{ $: { 'android:name': 'dev.ota.appId', 'android:value': 'app_x' } }] },
        ],
      },
    };
    const out = plugin.withIngestKeyAndroid(manifest, 'oik_abc');
    const meta = out.manifest.application[0]!['meta-data']!;
    expect(meta).toContainEqual({
      $: { 'android:name': 'dev.ota.appId', 'android:value': 'app_x' },
    });
    expect(meta).toContainEqual({
      $: { 'android:name': 'dev.ota.ingestKey', 'android:value': 'oik_abc' },
    });
    const again = plugin.withIngestKeyAndroid(out, 'oik_new');
    expect(
      again.manifest.application[0]!['meta-data']!.filter(
        (m) => m.$['android:name'] === 'dev.ota.ingestKey',
      ),
    ).toEqual([{ $: { 'android:name': 'dev.ota.ingestKey', 'android:value': 'oik_new' } }]);
  });

  it('adds OTAIngestKey and keeps existing OTA keys', () => {
    const out = plugin.withIngestKeyIos({ OTAAppId: 'app_x' }, 'oik_abc');
    expect(out).toEqual({ OTAAppId: 'app_x', OTAIngestKey: 'oik_abc' });
  });

  it('adds the app id and server only when missing, and the test-hooks flag when asked', () => {
    const manifest: Manifest = {
      manifest: {
        application: [
          {
            'meta-data': [{ $: { 'android:name': 'dev.ota.appId', 'android:value': 'app_keep' } }],
          },
        ],
      },
    };
    const props = {
      ingestKey: 'oik_k',
      appId: 'app_new',
      serverUrl: 'http://10.0.2.2:4000',
      testHooks: true,
    };
    const meta = plugin.withIngestKeyAndroid(manifest, props).manifest.application[0]![
      'meta-data'
    ]!;
    const value = (n: string) =>
      meta.filter((m) => m.$['android:name'] === n).map((m) => m.$['android:value']);
    expect(value('dev.ota.appId')).toEqual(['app_keep']);
    expect(value('dev.ota.serverUrl')).toEqual(['http://10.0.2.2:4000']);
    expect(value('dev.ota.ingestKey')).toEqual(['oik_k']);
    expect(value('dev.ota.obsTestHooks')).toEqual(['true']);
    expect(plugin.withIngestKeyIos({ OTAServerURL: 'http://keep' }, props)).toEqual({
      OTAServerURL: 'http://keep',
      OTAAppId: 'app_new',
      OTAIngestKey: 'oik_k',
      OTAObsTestHooks: 'true',
    });
  });

  it('the plugin entry hands every option to the manifest and Info.plist steps', async () => {
    // Run the real plugin with the Expo example's config-plugins (the plugin finds them from cwd).
    const cwd = process.cwd();
    process.chdir(new URL('../../../examples/expo-app', import.meta.url).pathname);
    try {
      const withOtaObservability = require('../app.plugin.js') as (
        config: Record<string, unknown>,
        props: Props,
      ) => { mods: { android: { manifest: Mod }; ios: { infoPlist: Mod } } };
      type Mod = (c: Record<string, unknown>) => Promise<{ modResults: unknown }>;
      const props = { ingestKey: 'oik_k', appId: 'app_x', serverUrl: 'http://s', testHooks: true };
      const config = withOtaObservability({ name: 'x', slug: 'x' }, props);
      const manifest: Manifest = { manifest: { application: [{}] } };
      const android = await config.mods.android.manifest({
        name: 'x',
        modResults: manifest,
        modRequest: { platform: 'android' },
      });
      const meta = (android.modResults as Manifest).manifest.application[0]!['meta-data']!;
      expect(meta.map((m) => m.$['android:name']).sort()).toEqual([
        'dev.ota.appId',
        'dev.ota.ingestKey',
        'dev.ota.obsTestHooks',
        'dev.ota.serverUrl',
      ]);
      const ios = await config.mods.ios.infoPlist({
        name: 'x',
        modResults: {},
        modRequest: { platform: 'ios' },
      });
      expect(ios.modResults).toEqual({
        OTAAppId: 'app_x',
        OTAServerURL: 'http://s',
        OTAIngestKey: 'oik_k',
        OTAObsTestHooks: 'true',
      });
    } finally {
      process.chdir(cwd);
    }
  });

  it('package.json files never point outside the package', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      files: string[];
    };
    expect(pkg.files.some((f) => f.startsWith('..'))).toBe(false);
  });
});
