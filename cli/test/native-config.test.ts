import { createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { nativeValues, rawEd25519Base64 } from '../src/core/native-config.js';

const RAW_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

describe('native config values', () => {
  test('rawEd25519Base64 of a generated key is 44 chars and verifies a signature as a raw key', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const b64 = rawEd25519Base64(publicKey.export({ type: 'spki', format: 'pem' }).toString());
    expect(b64).toHaveLength(44);
    const raw = Buffer.from(b64, 'base64');
    expect(raw).toHaveLength(32);
    const fromRaw = createPublicKey({
      key: Buffer.concat([RAW_SPKI_PREFIX, raw]),
      format: 'der',
      type: 'spki',
    });
    const msg = Buffer.from('hello');
    expect(verify(null, msg, fromRaw, sign(null, msg, privateKey))).toBe(true);
  });

  test('rawEd25519Base64 refuses a non-Ed25519 key', () => {
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    expect(() =>
      rawEd25519Base64(publicKey.export({ type: 'spki', format: 'pem' }).toString()),
    ).toThrow(/Ed25519/);
  });

  test('nativeValues lists the meta-data lines and Info.plist keys; publicKey only when given', () => {
    const base = {
      server: 'https://ota.example.com',
      appId: 'app_1',
      channel: 'production',
      runtimeVersion: '1.0.0',
    };
    const without = nativeValues(base);
    expect(without.android.split('\n')).toEqual([
      '<meta-data android:name="dev.ota.serverUrl" android:value="https://ota.example.com" />',
      '<meta-data android:name="dev.ota.appId" android:value="app_1" />',
      '<meta-data android:name="dev.ota.channel" android:value="production" />',
      '<meta-data android:name="dev.ota.runtimeVersion" android:value="1.0.0" />',
    ]);
    expect(without.ios.split('\n')).toEqual([
      '<key>OTAServerURL</key><string>https://ota.example.com</string>',
      '<key>OTAAppId</key><string>app_1</string>',
      '<key>OTAChannel</key><string>production</string>',
      '<key>OTARuntimeVersion</key><string>1.0.0</string>',
    ]);
    const withKey = nativeValues({ ...base, publicKey: 'K'.repeat(43) + '=' });
    expect(withKey.android.split('\n')).toHaveLength(5);
    expect(withKey.android).toContain(
      `<meta-data android:name="dev.ota.publicKey" android:value="${'K'.repeat(43)}=" />`,
    );
    expect(withKey.ios).toContain(`<key>OTAPublicKey</key><string>${'K'.repeat(43)}=</string>`);
  });

  test('values are XML-escaped', () => {
    const v = nativeValues({
      server: 'https://a.example/?x=1&y=<2>',
      appId: 'a"b',
      channel: 'production',
      runtimeVersion: '1',
    });
    expect(v.android).toContain('android:value="https://a.example/?x=1&amp;y=&lt;2&gt;"');
    expect(v.android).toContain('android:value="a&quot;b"');
    expect(v.ios).toContain('<string>https://a.example/?x=1&amp;y=&lt;2&gt;</string>');
  });
});
