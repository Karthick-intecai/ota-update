import { createPublicKey, verify, createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { convertCertificatePEMToCertificate } from '@expo/code-signing-certificates';
import { describe, expect, test } from 'vitest';
import { loadSigner } from '../src/core/signing.js';
import { ota } from './helpers/cli.js';
import { makeProject } from './helpers/project.js';
import { testServer } from './helpers/server.js';

const server = testServer();
type Key = { keyId: string; algorithm: string; status: string };
const keysOf = (p: { org: string; project: string; app: string; token: string }) =>
  server.call<{ items: Key[] } | Key[]>(
    'GET',
    `/v1/orgs/${p.org}/projects/${p.project}/apps/${p.app}/keys`,
    {
      token: p.token,
    },
  );
const list = async (p: Parameters<typeof keysOf>[0]) => {
  const r = await keysOf(p);
  return Array.isArray(r) ? r : r.items;
};
const spki = (pem: string) =>
  createPublicKey(pem).export({ type: 'spki', format: 'der' }).toString('base64');

describe('ota keys init', () => {
  test('expo: private key 0600, public key, certificate with the same key; registers rsa "main"', async () => {
    const p = await makeProject(server, 'expo');
    const r = await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
    expect(r.code).toBe(0);
    const priv = path.join(p.dir, 'keys/ota-main-private.pem');
    expect(statSync(priv).mode & 0o777).toBe(0o600);
    const pub = readFileSync(path.join(p.dir, 'keys/ota-main-public.pem'), 'utf8');
    const certPem = readFileSync(path.join(p.dir, 'keys/ota-main-certificate.pem'), 'utf8');
    const cert = convertCertificatePEMToCertificate(certPem);
    expect(cert.validity.notAfter.getFullYear() - cert.validity.notBefore.getFullYear()).toBe(10);
    expect(spki(certPem)).toBe(spki(pub));
    expect(spki(readFileSync(priv, 'utf8'))).toBe(spki(pub));
    expect(await list(p)).toEqual([
      expect.objectContaining({ keyId: 'main', algorithm: 'rsa-v1_5-sha256', status: 'active' }),
    ]);
    expect(r.out + r.err).not.toMatch(/PRIVATE KEY/);
  });

  test('react-native: registers ed25519', async () => {
    const p = await makeProject(server, 'react-native');
    expect((await ota(['keys', 'init'], { cwd: p.dir, env: p.env })).code).toBe(0);
    expect(await list(p)).toEqual([
      expect.objectContaining({ keyId: 'main', algorithm: 'ed25519' }),
    ]);
    expect(existsSync(path.join(p.dir, 'keys/ota-main-certificate.pem'))).toBe(false);
  });

  test('ota keys init on React Native prints the dev.ota.publicKey value', async () => {
    const p = await makeProject(server, 'react-native');
    const r = await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
    expect(r.code).toBe(0);
    const pub = readFileSync(path.join(p.dir, 'keys/ota-main-public.pem'), 'utf8');
    const raw = createPublicKey(pub)
      .export({ type: 'spki', format: 'der' })
      .subarray(-32)
      .toString('base64');
    expect(r.out).toContain(
      `<meta-data android:name="dev.ota.publicKey" android:value="${raw}" />`,
    );
    expect(r.out).toContain(`<key>OTAPublicKey</key><string>${raw}</string>`);
    expect(r.out + r.err).not.toMatch(/PRIVATE KEY/);
  });

  test('refuses when the private key file already exists', async () => {
    const p = await makeProject(server, 'react-native');
    await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
    const r = await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/already exists/);
  });

  test('.gitignore is created when missing', async () => {
    const p = await makeProject(server, 'react-native');
    await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
    expect(readFileSync(path.join(p.dir, '.gitignore'), 'utf8')).toBe(
      'keys/ota-main-private.pem\n',
    );
  });

  test('.gitignore without a trailing newline gets the line once, on its own line', async () => {
    const p = await makeProject(server, 'react-native');
    writeFileSync(path.join(p.dir, '.gitignore'), 'node_modules');
    await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
    const gi = readFileSync(path.join(p.dir, '.gitignore'), 'utf8');
    expect(gi).toBe('node_modules\nkeys/ota-main-private.pem\n');
  });

  test('.gitignore that already lists the key is left alone', async () => {
    const p = await makeProject(server, 'react-native');
    writeFileSync(path.join(p.dir, '.gitignore'), 'keys/ota-main-private.pem\n');
    await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
    expect(readFileSync(path.join(p.dir, '.gitignore'), 'utf8')).toBe(
      'keys/ota-main-private.pem\n',
    );
  });
});

describe('ota keys list / rotate', () => {
  test('list prints keyId, algorithm and status', async () => {
    const p = await makeProject(server, 'react-native');
    await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
    const r = await ota(['keys', 'list'], { cwd: p.dir, env: p.env });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/main\s+ed25519\s+active/);
  });

  test('rotate --key-id k2 writes new files, registers k2, updates ota.json and warns about store builds', async () => {
    const p = await makeProject(server, 'expo');
    await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
    const r = await ota(['keys', 'rotate', '--key-id', 'k2', '--own-key'], {
      cwd: p.dir,
      env: p.env,
    });
    expect(r.code).toBe(0);
    expect(existsSync(path.join(p.dir, 'keys/ota-k2-private.pem'))).toBe(true);
    expect(existsSync(path.join(p.dir, 'keys/ota-k2-certificate.pem'))).toBe(true);
    const cfg = JSON.parse(readFileSync(path.join(p.dir, 'ota.json'), 'utf8'));
    expect(cfg.signing).toEqual({
      keyId: 'k2',
      privateKey: 'keys/ota-k2-private.pem',
      certificate: 'keys/ota-k2-certificate.pem',
    });
    expect((await list(p)).map((k) => k.keyId).sort()).toEqual(['k2', 'main']);
    expect(r.err).toMatch(/store build/);
    expect(readFileSync(path.join(p.dir, '.gitignore'), 'utf8')).toMatch(
      /keys\/ota-k2-private\.pem/,
    );
  });
});

describe('loadSigner', () => {
  test('signatures verify with the public key (rsa and ed25519); OTA_SIGNING_KEY wins over the file', async () => {
    for (const fw of ['expo', 'react-native'] as const) {
      const p = await makeProject(server, fw);
      await ota(['keys', 'init'], { cwd: p.dir, env: p.env });
      const signer = loadSigner({}, p.config, p.dir)!;
      const bytes = Buffer.from('hello');
      const sig = Buffer.from(signer.sign(bytes), 'base64');
      const pub = readFileSync(path.join(p.dir, 'keys/ota-main-public.pem'), 'utf8');
      expect(verify(fw === 'expo' ? 'sha256' : null, bytes, pub, sig)).toBe(true);
      const fromEnv = loadSigner(
        { OTA_SIGNING_KEY: readFileSync(path.join(p.dir, 'keys/ota-main-private.pem'), 'utf8') },
        { ...p.config, signing: { ...p.config.signing, privateKey: 'keys/missing.pem' } },
        p.dir,
      )!;
      expect(createHash('sha256').update(fromEnv.publicPem).digest('hex')).toBe(
        createHash('sha256').update(signer.publicPem).digest('hex'),
      );
    }
  });

  test('no private key file and no OTA_SIGNING_KEY → an error naming ota keys init', async () => {
    const p = await makeProject(server, 'react-native');
    expect(() => loadSigner({}, p.config, p.dir)).toThrow(/ota keys init|OTA_SIGNING_KEY/);
  });
});
