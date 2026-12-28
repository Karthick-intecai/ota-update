import { createPublicKey, randomUUID, verify } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { loadConfig } from '../src/config';
import { HttpKeySafe, KeySafeUnavailable, transitKeyName } from '../src/keys/key-safe';
import { testEnv } from './helpers/env';

const config = loadConfig(testEnv());
const safe = () => new HttpKeySafe(config.keySafe!);
const fresh = () => transitKeyName(randomUUID(), 'main');

describe('key safe (OpenBao transit)', () => {
  test('transitKeyName is app-<app uuid>-<keyId>', () => {
    const id = randomUUID();
    expect(transitKeyName(id, 'k2')).toBe(`app-${id}-k2`);
  });

  test('ed25519: the public key verifies its signatures', async () => {
    const name = fresh();
    await safe().createKey(name, 'ed25519');
    const pem = await safe().publicKeyPem(name);
    expect(createPublicKey(pem).asymmetricKeyType).toBe('ed25519');
    const bytes = Buffer.from('release description');
    const sig = await safe().sign(name, bytes, 'ed25519');
    expect(verify(null, bytes, pem, Buffer.from(sig, 'base64'))).toBe(true);
  });

  test('rsa-2048: PKCS#1 v1.5 SHA-256 signatures verify', async () => {
    const name = fresh();
    await safe().createKey(name, 'rsa-2048');
    const pem = await safe().publicKeyPem(name);
    const key = createPublicKey(pem);
    expect(key.asymmetricKeyType).toBe('rsa');
    expect(key.asymmetricKeyDetails?.modulusLength).toBe(2048);
    const bytes = Buffer.from('{"id":"x"}');
    const sig = await safe().sign(name, bytes, 'rsa-2048');
    expect(verify('sha256', bytes, pem, Buffer.from(sig, 'base64'))).toBe(true);
  });

  test('creating the same key twice keeps the same key', async () => {
    const name = fresh();
    await safe().createKey(name, 'ed25519');
    const first = await safe().publicKeyPem(name);
    await safe().createKey(name, 'ed25519');
    expect(await safe().publicKeyPem(name)).toBe(first);
  });

  test('keys cannot be exported', async () => {
    const name = fresh();
    await safe().createKey(name, 'ed25519');
    const res = await fetch(`${config.keySafe!.url}/v1/transit/export/signing-key/${name}`, {
      headers: { 'X-Vault-Token': config.keySafe!.token },
    });
    expect(res.ok).toBe(false);
  });

  test('a wrong token or a closed port is KeySafeUnavailable', async () => {
    const bad = new HttpKeySafe({ url: config.keySafe!.url, token: 'wrong' });
    await expect(bad.createKey(fresh(), 'ed25519')).rejects.toBeInstanceOf(KeySafeUnavailable);
    const closed = new HttpKeySafe({ url: 'http://127.0.0.1:1', token: 'x' });
    await expect(closed.publicKeyPem(fresh())).rejects.toBeInstanceOf(KeySafeUnavailable);
  });

  test('without a token configured there is no key safe', () => {
    const env = { ...testEnv(), OTA_KEY_SAFE_TOKEN: '' };
    expect(loadConfig(env).keySafe).toBeNull();
  });
});
