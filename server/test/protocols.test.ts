import { describe, expect, test } from 'vitest';
import { checkerFor } from '../src/releases/protocols';
import type { DraftFacts } from '../src/releases/protocols/types';
import {
  expoDescription,
  expoRollback,
  makeEd25519,
  makeRsa,
  nativeDescription,
  nativeRollback,
  sha256Hex,
} from './helpers/signing';

const draft: DraftFacts = {
  releaseId: '0b6f6c2e-6a8e-4a52-9a43-2f1d6a2c1b11',
  sequence: 4,
  createdAt: new Date('2026-12-26T10:00:00.123Z'),
  runtimeVersion: '1.0.0',
  platform: 'android',
  assetBaseUrl: 'https://ota.example.com/v1/assets/app_123',
  files: [
    {
      ord: 0,
      role: 'launch',
      path: 'index.android.bundle',
      sha256: sha256Hex('bundle'),
      size: 6,
      contentType: 'application/javascript',
    },
    {
      ord: 1,
      role: 'asset',
      path: 'assets/logo.png',
      sha256: sha256Hex('logo'),
      size: 4,
      contentType: 'image/png',
    },
  ],
};
const other = { ...draft.files[1]!, ord: 2, path: 'assets/extra.png', sha256: sha256Hex('extra') };

const PROTOCOLS = [
  {
    name: 'expo-updates-v1',
    framework: 'expo' as const,
    key: makeRsa(),
    wrongKey: makeEd25519(),
    description: expoDescription,
    rollback: expoRollback,
  },
  {
    name: 'native-v1',
    framework: 'react-native' as const,
    key: makeEd25519(),
    wrongKey: makeRsa(),
    description: nativeDescription,
    rollback: nativeRollback,
  },
];

const fields = (m: { field: string }[]) => m.map((x) => x.field);

describe.each(PROTOCOLS)('$name', (p) => {
  const checker = checkerFor(p.framework);

  test('has the protocol and algorithm of its framework', () => {
    expect(checker.protocol).toBe(p.name);
    expect(checker.algorithm).toBe(p.framework === 'expo' ? 'rsa-v1_5-sha256' : 'ed25519');
  });

  test('accepts a description built from the draft', () => {
    expect(checker.checkDescription(p.description(draft), draft)).toEqual([]);
  });

  test('verify is true for the signature, false for one flipped byte and for another key', () => {
    const bytes = p.description(draft);
    const sig = p.key.sign(bytes);
    expect(checker.verify(p.key.publicKeyPem, bytes, sig)).toBe(true);
    const flipped = Buffer.from(bytes);
    flipped[5] = flipped[5]! ^ 1;
    expect(checker.verify(p.key.publicKeyPem, flipped, sig)).toBe(false);
    expect(checker.verify(p.wrongKey.publicKeyPem, bytes, sig)).toBe(false);
    expect(checker.verify(p.key.publicKeyPem, bytes, 'not base64 !!')).toBe(false);
  });

  test.each([
    ['another release id', { releaseId: '11111111-1111-4111-8111-111111111111' }],
    ['another runtime', { runtimeVersion: '2.0.0' }],
    ['another createdAt', { createdAt: new Date(draft.createdAt.getTime() + 1) }],
    ['a missing file', { files: [draft.files[0]!] }],
    ['an extra file', { files: [...draft.files, other] }],
    [
      'a hash that differs',
      { files: [draft.files[0]!, { ...draft.files[1]!, sha256: sha256Hex('x') }] },
    ],
    ['a URL on another host', { assetBaseUrl: 'https://evil.example.com/v1/assets/app_123' }],
    [
      'a launch asset that is not the launch file',
      {
        files: [
          { ...draft.files[0]!, role: 'asset' as const },
          { ...draft.files[1]!, role: 'launch' as const },
        ],
      },
    ],
  ])('reports a mismatch for %s', (_name, change) => {
    const signedFor = { ...draft, ...change };
    expect(checker.checkDescription(p.description(signedFor), draft).length).toBeGreaterThan(0);
  });

  test('invalid JSON is one mismatch on body', () => {
    expect(fields(checker.checkDescription(Buffer.from('{nope'), draft))).toEqual(['body']);
    expect(fields(checker.checkRollback(Buffer.from('[]'), draft))).toEqual(['body']);
  });

  test('accepts the matching rollback', () => {
    expect(checker.checkRollback(p.rollback(draft), draft)).toEqual([]);
  });

  test('refuses a rollback whose commitTime is not createdAt + 1 ms', () => {
    const late = { ...draft, createdAt: new Date(draft.createdAt.getTime() + 5) };
    expect(checker.checkRollback(p.rollback(late), draft).length).toBeGreaterThan(0);
  });

  test('refuses a rollback of another type', () => {
    expect(checker.checkRollback(p.rollback(draft, {}), draft)).toEqual([]);
    const body = JSON.parse(p.rollback(draft).toString()) as Record<string, unknown>;
    body.type = 'noUpdateAvailable';
    expect(checker.checkRollback(Buffer.from(JSON.stringify(body)), draft).length).toBeGreaterThan(
      0,
    );
  });
});

describe('native-v1 only', () => {
  const checker = checkerFor('react-native');

  test('reports sequence ≠ draft.sequence and platform ≠ draft.platform', () => {
    expect(
      fields(checker.checkDescription(nativeDescription(draft, { sequence: 6 }), draft)),
    ).toContain('sequence');
    expect(
      fields(checker.checkDescription(nativeDescription(draft, { platform: 'ios' }), draft)),
    ).toContain('platform');
  });

  test('reports a file size that differs', () => {
    const signedFor = { ...draft, files: [draft.files[0]!, { ...draft.files[1]!, size: 5 }] };
    expect(checker.checkDescription(nativeDescription(signedFor), draft).length).toBeGreaterThan(0);
  });

  test('refuses a rollback with sequence ≠ draft.sequence + 1, another id, runtime or platform', () => {
    for (const o of [
      { sequence: draft.sequence },
      { id: '11111111-1111-4111-8111-111111111111' },
      { runtimeVersion: '2' },
      { platform: 'ios' },
    ]) {
      expect(
        checker.checkRollback(nativeRollback(draft, o), draft).length,
        JSON.stringify(o),
      ).toBeGreaterThan(0);
    }
  });
});

describe('expo-updates-v1 only', () => {
  const checker = checkerFor('expo');

  test('hash must be the Base64URL SHA-256 and key the hex SHA-256', () => {
    const body = JSON.parse(expoDescription(draft).toString()) as {
      launchAsset: Record<string, string>;
    };
    body.launchAsset.hash = Buffer.from(draft.files[0]!.sha256, 'hex').toString('base64');
    expect(
      checker.checkDescription(Buffer.from(JSON.stringify(body)), draft).length,
    ).toBeGreaterThan(0);
  });

  test('a content type that differs is a mismatch', () => {
    const signedFor = {
      ...draft,
      files: [draft.files[0]!, { ...draft.files[1]!, contentType: 'image/jpeg' }],
    };
    expect(checker.checkDescription(expoDescription(signedFor), draft).length).toBeGreaterThan(0);
  });
});
