import { createPublicKey, randomUUID, verify } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { describe, expect, test, vi } from 'vitest';
import { loadConfig } from '../src/config';
import {
  HttpKeySafe,
  KEY_SAFE_POLICY,
  KeySafeUnavailable,
  transitKeyName,
} from '../src/keys/key-safe';
import { keySafeEnv, testEnv } from './helpers/env';

const config = loadConfig({ ...testEnv(), ...keySafeEnv() });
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

  test('a closed port is 503 key_safe_unavailable', async () => {
    const closed = new HttpKeySafe({ url: 'http://127.0.0.1:1', token: 'x' });
    await expect(closed.publicKeyPem(fresh())).rejects.toBeInstanceOf(KeySafeUnavailable);
  });

  test('a refusal (wrong token, missing key) is 500 key_safe_error, not a retryable outage', async () => {
    const bad = new HttpKeySafe({ url: config.keySafe!.url, token: 'wrong-token-value' });
    await expect(bad.createKey(fresh(), 'ed25519')).rejects.toMatchObject({
      code: 'key_safe_error',
      status: 500,
    });
    await expect(safe().sign(fresh(), Buffer.from('x'), 'ed25519')).rejects.toMatchObject({
      code: 'key_safe_error',
    });
  });

  test('failures are logged with their detail, never the token', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const bad = new HttpKeySafe({ url: config.keySafe!.url, token: 'wrong-token-value' });
      await bad.publicKeyPem(fresh()).catch(() => undefined);
      const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).toMatch(/GET \/v1\/transit\/keys\/app-.*: 403/);
      expect(logged).not.toContain('wrong-token-value');
    } finally {
      warn.mockRestore();
    }
  });

  test('signing stays on key version 1 after an operator rotates the transit key', async () => {
    const name = fresh();
    await safe().createKey(name, 'ed25519');
    const pem = await safe().publicKeyPem(name);
    const rotated = await fetch(`${config.keySafe!.url}/v1/transit/keys/${name}/rotate`, {
      method: 'POST',
      headers: { 'X-Vault-Token': config.keySafe!.token },
    });
    expect(rotated.ok).toBe(true);
    expect(await safe().publicKeyPem(name)).toBe(pem);
    const bytes = Buffer.from('after rotation');
    const sig = await safe().sign(name, bytes, 'ed25519');
    expect(verify(null, bytes, pem, Buffer.from(sig, 'base64'))).toBe(true);
  });

  test('a token scoped to transit/keys/app-* and transit/sign/app-* is enough', async () => {
    await safe().createKey(fresh(), 'ed25519'); // transit mounted by the root token
    const root = { 'X-Vault-Token': config.keySafe!.token, 'content-type': 'application/json' };
    const policy = await fetch(`${config.keySafe!.url}/v1/sys/policies/acl/ota-api-test`, {
      method: 'PUT',
      headers: root,
      body: JSON.stringify({ policy: KEY_SAFE_POLICY }),
    });
    expect(policy.ok).toBe(true);
    const created = await fetch(`${config.keySafe!.url}/v1/auth/token/create`, {
      method: 'POST',
      headers: root,
      body: JSON.stringify({ policies: ['ota-api-test'], ttl: '10m' }),
    });
    const token = ((await created.json()) as { auth: { client_token: string } }).auth.client_token;
    const scoped = new HttpKeySafe({ url: config.keySafe!.url, token });
    const name = fresh();
    await scoped.createKey(name, 'rsa-2048');
    const pem = await scoped.publicKeyPem(name);
    const bytes = Buffer.from('scoped');
    const sig = await scoped.sign(name, bytes, 'rsa-2048');
    expect(verify('sha256', bytes, pem, Buffer.from(sig, 'base64'))).toBe(true);
  });

  test('without a token configured there is no key safe', () => {
    expect(loadConfig(testEnv()).keySafe).toBeNull();
  });
});
