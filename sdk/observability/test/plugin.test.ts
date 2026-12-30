import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const plugin = require('../app.plugin.js') as {
  withIngestKeyAndroid: (manifest: Manifest, key: string) => Manifest;
  withIngestKeyIos: (plist: Record<string, unknown>, key: string) => Record<string, unknown>;
};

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

  it('package.json files never point outside the package', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      files: string[];
    };
    expect(pkg.files.some((f) => f.startsWith('..'))).toBe(false);
  });
});
