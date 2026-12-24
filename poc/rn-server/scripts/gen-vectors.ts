// Generates sdk/test-vectors/*.json, the cases both native engines must pass.
// Ed25519 is deterministic, so the output is byte-for-byte reproducible.
// TEST-ONLY KEY: the seed below is public; never use it to sign real updates.
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const OUT = fileURLToPath(new URL('../../../sdk/test-vectors/', import.meta.url));
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function keyFromSeed(seedHex: string) {
  const priv = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, Buffer.from(seedHex, 'hex')]), format: 'der', type: 'pkcs8' });
  const pub = createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32);
  return { priv, pub };
}

// RFC 8032 section 7.1, TEST 1-3: secret keys and messages. Public keys and signatures are derived
// here and checked against the RFC values in test/vectors.test.ts.
const rfc = [
  { name: 'TEST 1', secretKey: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60', message: '' },
  { name: 'TEST 2', secretKey: '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb', message: '72' },
  { name: 'TEST 3', secretKey: 'c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7', message: 'af82' },
].map((t) => {
  const k = keyFromSeed(t.secretKey);
  return { ...t, publicKey: k.pub.toString('hex'), signature: sign(null, Buffer.from(t.message, 'hex'), k.priv).toString('hex') };
});

const testKey = keyFromSeed('a1'.repeat(32));
const otherKey = keyFromSeed('b2'.repeat(32));
const b64 = (b: Buffer) => b.toString('base64');
const manifest = (platform: string, runtimeVersion = 'poc-2') =>
  Buffer.from(JSON.stringify({
    id: '33333333-3333-4333-8333-333333333333', createdAt: '2026-12-03T00:00:00.000Z', runtimeVersion, platform,
    launchAsset: { path: platform === 'ios' ? 'main.jsbundle' : 'index.android.bundle', sha256: 'ab'.repeat(32), size: 10 },
    assets: [],
  }));
const signed = (bytes: Buffer, key = testKey.priv) => b64(sign(null, bytes, key));
const directive = Buffer.from(JSON.stringify({ type: 'rollBackToEmbedded', createdAt: '2026-12-04T00:00:00.000Z' }));
const android = manifest('android');
const tampered = Buffer.from(android); tampered[tampered.length - 3] ^= 0x01;

const cases = [
  { name: 'valid-android', payload: android, signature: signed(android), platform: 'android', expect: 'update' },
  { name: 'valid-ios', payload: manifest('ios'), signature: signed(manifest('ios')), platform: 'ios', expect: 'update' },
  { name: 'directive', payload: directive, signature: signed(directive), platform: 'android', expect: 'directive' },
  { name: 'bad-signature', payload: android, signature: b64(Buffer.alloc(64, 7)), platform: 'android', expect: 'reject' },
  { name: 'payload-modified-after-signing', payload: tampered, signature: signed(android), platform: 'android', expect: 'reject' },
  { name: 'wrong-key', payload: android, signature: signed(android, otherKey.priv), platform: 'android', expect: 'reject' },
  { name: 'wrong-platform', payload: manifest('ios'), signature: signed(manifest('ios')), platform: 'android', expect: 'reject' },
  { name: 'wrong-runtime', payload: manifest('android', 'other'), signature: signed(manifest('android', 'other')), platform: 'android', expect: 'reject' },
  { name: 'not-json', payload: Buffer.from('not json'), signature: signed(Buffer.from('not json')), platform: 'android', expect: 'reject' },
].map((c) => ({ name: c.name, payloadB64: b64(c.payload), signatureB64: c.signature, platform: c.platform, runtimeVersion: 'poc-2', expect: c.expect }));

const write = (file: string, data: unknown) => writeFileSync(OUT + file, JSON.stringify(data, null, 2) + '\n');
write('ed25519-rfc8032.json', { source: 'RFC 8032 section 7.1', cases: rfc });
write('manifests.json', { note: 'TEST-ONLY key (public seed); never trust it in an app', publicKeyB64: b64(testKey.pub), cases });
