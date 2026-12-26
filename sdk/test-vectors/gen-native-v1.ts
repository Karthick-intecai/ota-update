// Generates sdk/test-vectors/native-v1.json: the native-v1 (Phase 2.5) cases both engines must pass.
// Payload shapes match server/src/releases/protocols/native-v1.ts. Ed25519 is deterministic, so the
// output is byte-for-byte reproducible. Run: node sdk/test-vectors/gen-native-v1.ts
// TEST-ONLY KEY: the seed below is public; never use it to sign real updates.
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const OUT = fileURLToPath(new URL('./native-v1.json', import.meta.url));
const UNSAFE_IN = fileURLToPath(new URL('./unsafe-manifests.json', import.meta.url));
const UNSAFE_OUT = fileURLToPath(new URL('./unsafe-manifests-native-v1.json', import.meta.url));
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function keyFromSeed(seedHex: string) {
  const priv = createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, Buffer.from(seedHex, 'hex')]),
    format: 'der',
    type: 'pkcs8',
  });
  const pub = createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32);
  return { priv, pub };
}

const testKey = keyFromSeed('a1'.repeat(32));
const otherKey = keyFromSeed('b2'.repeat(32));
const b64 = (b: Buffer) => b.toString('base64');
const ID = '33333333-3333-4333-8333-333333333333';
const SHA = 'ab'.repeat(32);
const json = (o: unknown) => Buffer.from(JSON.stringify(o));

const release = (platform: string, over: Record<string, unknown> = {}) => {
  const path = platform === 'ios' ? 'main.jsbundle' : 'index.android.bundle';
  return json({
    id: ID,
    createdAt: '2026-12-03T00:00:00.000Z',
    runtimeVersion: '1.0.0',
    platform,
    sequence: 5,
    launchAsset: { path, sha256: SHA, size: 10, url: `https://ota.example.com/v1/assets/app_x/${SHA}` },
    assets: [],
    ...over,
  });
};
const rollback = (platform: string, over: Record<string, unknown> = {}) =>
  json({
    type: 'rollBackToEmbedded',
    id: ID,
    sequence: 6,
    commitTime: '2026-12-04T00:00:00.000Z',
    runtimeVersion: '1.0.0',
    platform,
    ...over,
  });
const signed = (bytes: Buffer, key = testKey.priv) => b64(sign(null, bytes, key));
const android = release('android');
const tampered = Buffer.from(android);
tampered[tampered.length - 3] ^= 0x01;
const noUrl = json({ ...JSON.parse(android.toString()), launchAsset: { path: 'index.android.bundle', sha256: SHA, size: 10 } });

const cases = [
  ['release-android', android, signed(android), 'android', 'release'],
  ['release-ios', release('ios'), signed(release('ios')), 'ios', 'release'],
  ['rollback', rollback('android'), signed(rollback('android')), 'android', 'rollback'],
  ['rollback-wrong-platform', rollback('ios'), signed(rollback('ios')), 'android', 'reject'],
  ['rollback-wrong-runtime', rollback('android', { runtimeVersion: '2' }), signed(rollback('android', { runtimeVersion: '2' })), 'android', 'reject'],
  ['bad-signature', android, b64(Buffer.alloc(64, 7)), 'android', 'reject'],
  ['payload-modified-after-signing', tampered, signed(android), 'android', 'reject'],
  ['wrong-key', android, signed(android, otherKey.priv), 'android', 'reject'],
  ['wrong-platform', release('ios'), signed(release('ios')), 'android', 'reject'],
  ['wrong-runtime', release('android', { runtimeVersion: '2' }), signed(release('android', { runtimeVersion: '2' })), 'android', 'reject'],
  ['no-sequence', release('android', { sequence: undefined }), signed(release('android', { sequence: undefined })), 'android', 'reject'],
  ['no-file-url', noUrl, signed(noUrl), 'android', 'reject'],
  ['not-json', Buffer.from('not json'), signed(Buffer.from('not json')), 'android', 'reject'],
].map(([name, payload, signature, platform, expect]) => ({
  name,
  payloadB64: b64(payload as Buffer),
  signatureB64: signature,
  platform,
  runtimeVersion: '1.0.0',
  expect,
}));

writeFileSync(
  OUT,
  JSON.stringify({ note: 'TEST-ONLY key (public seed); never trust it in an app', publicKeyB64: b64(testKey.pub), cases }, null, 2) + '\n',
);

// The parser cases of unsafe-manifests.json (POC 2 format) with the native-v1 fields added, so a
// reject case still fails for its unsafe id or path, not for a missing field.
type Case = { name: string; manifest: Record<string, any> };
const withNativeFields = (c: Case): Case => {
  const m = { ...c.manifest, sequence: 5 };
  const file = (f: Record<string, unknown>) => ({ ...f, url: `https://ota.example.com/v1/assets/app_x/${f.sha256}` });
  if (m.launchAsset && typeof m.launchAsset === 'object') m.launchAsset = file(m.launchAsset);
  if (Array.isArray(m.assets)) m.assets = m.assets.map((f: Record<string, unknown>) => (f && typeof f === 'object' ? file(f) : f));
  return { ...c, manifest: m };
};
const unsafe = JSON.parse(readFileSync(UNSAFE_IN, 'utf8')) as { note: string; accept: Case[]; reject: Case[] };
writeFileSync(
  UNSAFE_OUT,
  JSON.stringify(
    { note: `${unsafe.note} (native-v1 fields added by gen-native-v1.ts)`, accept: unsafe.accept.map(withNativeFields), reject: unsafe.reject.map(withNativeFields) },
    null,
    2,
  ) + '\n',
);
