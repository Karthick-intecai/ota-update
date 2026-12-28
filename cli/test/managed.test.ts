import { createPublicKey, verify, X509Certificate } from 'node:crypto';
import {
  convertCertificatePEMToCertificate,
  validateSelfSignedCertificate,
} from '@expo/code-signing-certificates';
import type { pki } from 'node-forge';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { projectChecks } from '../src/doctor/project.js';
import { ota } from './helpers/cli.js';
import { makeProject, type TestProject } from './helpers/project.js';
import { testServer } from './helpers/server.js';

// The server with a key safe: every new app gets managed key "managed".
const server = testServer('managed');
const appBase = (p: TestProject) => `/v1/orgs/${p.org}/projects/${p.project}/apps/${p.app}`;
const readConfig = (dir: string) => JSON.parse(readFileSync(path.join(dir, 'ota.json'), 'utf8'));
interface Key {
  keyId: string;
  custody: string;
  status: string;
  publicKey: string;
  certificate: string | null;
}
const keys = (p: TestProject) =>
  server.call<Key[]>('GET', `${appBase(p)}/keys`, { token: p.token });
const privateFiles = (dir: string) =>
  existsSync(path.join(dir, 'keys'))
    ? readdirSync(path.join(dir, 'keys')).filter((f) => f.includes('private'))
    : [];

/** `ota init` on the project's existing app (made by makeProject, so it has its managed key). */
async function init(p: TestProject) {
  return ota(
    [
      'init',
      '--server',
      server.url,
      '--org',
      p.org,
      '--project',
      p.project,
      '--app',
      p.app,
      '--force',
    ],
    { cwd: p.dir, env: p.env },
  );
}

describe('managed signing in the CLI', () => {
  test('ota init on an Expo app: certificate from the server, no private key', async () => {
    const p = await makeProject(server, 'expo', { writeConfig: false });
    const r = await init(p);
    expect(r.err).not.toMatch(/error:/);
    expect(r.code).toBe(0);
    expect(readConfig(p.dir).signing).toEqual({
      keyId: 'managed',
      custody: 'managed',
      certificate: 'keys/ota-managed-certificate.pem',
    });
    const [key] = await keys(p);
    expect(readFileSync(path.join(p.dir, 'keys/ota-managed-certificate.pem'), 'utf8')).toBe(
      key!.certificate,
    );
    expect(privateFiles(p.dir)).toEqual([]);
    expect(r.err).toContain(
      'Signing: managed by OTA (key managed). No private key is stored on this machine.',
    );
    expect(r.out).toContain(
      '"codeSigningMetadata": { "keyid": "managed", "alg": "rsa-v1_5-sha256" }',
    );
    expect(r.err).not.toMatch(/ota keys init/);
  });

  test('ota init on a React Native app: public key file and the OTAPublicKey value', async () => {
    const p = await makeProject(server, 'react-native', { writeConfig: false });
    const r = await init(p);
    expect(r.code).toBe(0);
    expect(readConfig(p.dir).signing).toEqual({
      keyId: 'managed',
      custody: 'managed',
      publicKey: 'keys/ota-managed-public.pem',
    });
    const [key] = await keys(p);
    const raw = createPublicKey(key!.publicKey)
      .export({ type: 'spki', format: 'der' })
      .subarray(-32)
      .toString('base64');
    expect(r.out).toContain(`<key>OTAPublicKey</key><string>${raw}</string>`);
    expect(r.out).toContain(
      `<meta-data android:name="dev.ota.publicKey" android:value="${raw}" />`,
    );
    expect(privateFiles(p.dir)).toEqual([]);
  });

  test('ota release on a managed app commits with no key file and no OTA_SIGNING_KEY', async () => {
    const p = await makeProject(server, 'expo', { writeConfig: false });
    expect((await init(p)).code).toBe(0);
    const r = await ota(['release', '--from', 'dist'], { cwd: p.dir, env: p.env });
    expect(r.err).not.toMatch(/error:/);
    expect(r.code).toBe(0);
    const id = r.out.trim().split(' ')[1];
    const rel = await server.call<{ status: string; keyId: string }>(
      'GET',
      `${appBase(p)}/releases/${id}`,
      { token: p.token },
    );
    expect(rel).toMatchObject({ status: 'committed', keyId: 'managed' });
  });

  test("Expo's own checker accepts the managed certificate, and release signatures verify with it", async () => {
    const p = await makeProject(server, 'expo', { writeConfig: false });
    expect((await init(p)).code).toBe(0);
    const pem = readFileSync(path.join(p.dir, 'keys/ota-managed-certificate.pem'), 'utf8');
    const cert = convertCertificatePEMToCertificate(pem);
    // validateSelfSignedCertificate also compares a private key's n and e with the public key's;
    // there is no private key here, so the certificate's own public key stands in for both.
    expect(() =>
      validateSelfSignedCertificate(cert, {
        publicKey: cert.publicKey as pki.rsa.PublicKey,
        privateKey: cert.publicKey as unknown as pki.rsa.PrivateKey,
      }),
    ).not.toThrow();
    const r = await ota(['release', '--from', 'dist'], { cwd: p.dir, env: p.env });
    expect(r.code).toBe(0);
    const rel = await server.call<{ description: string; descriptionSignature: string }>(
      'GET',
      `${appBase(p)}/releases/${r.out.trim().split(' ')[1]}`,
      { token: p.token },
    );
    // What expo-updates checks: RSA SHA-256 over the manifest bytes with the certificate's key.
    expect(
      verify(
        'sha256',
        Buffer.from(rel.description, 'base64'),
        new X509Certificate(pem).publicKey,
        Buffer.from(rel.descriptionSignature, 'base64'),
      ),
    ).toBe(true);
  });

  test('an own-key ota.json still releases with its key file', async () => {
    const p = await makeProject(server, 'expo');
    expect((await ota(['keys', 'init'], { cwd: p.dir, env: p.env })).code).toBe(0);
    const r = await ota(['release', '--from', 'dist'], { cwd: p.dir, env: p.env });
    expect(r.code).toBe(0);
    const rel = await server.call<{ keyId: string }>(
      'GET',
      `${appBase(p)}/releases/${r.out.trim().split(' ')[1]}`,
      { token: p.token },
    );
    expect(rel.keyId).toBe('main');
  });

  test('ota keys rotate --key-id k2 makes a managed key and switches ota.json to it', async () => {
    const p = await makeProject(server, 'expo', { writeConfig: false });
    expect((await init(p)).code).toBe(0);
    const r = await ota(['keys', 'rotate', '--key-id', 'k2'], { cwd: p.dir, env: p.env });
    expect(r.err).not.toMatch(/error:/);
    expect(r.code).toBe(0);
    expect(readConfig(p.dir).signing).toEqual({
      keyId: 'k2',
      custody: 'managed',
      certificate: 'keys/ota-k2-certificate.pem',
    });
    const k2 = (await keys(p)).find((k) => k.keyId === 'k2');
    expect(k2).toMatchObject({ custody: 'managed', status: 'active' });
    expect(readFileSync(path.join(p.dir, 'keys/ota-k2-certificate.pem'), 'utf8')).toBe(
      k2!.certificate,
    );
    expect(privateFiles(p.dir)).toEqual([]);
    expect(r.err).toMatch(/store build/);
  });

  test('ota keys rotate --own-key still makes a local key', async () => {
    const p = await makeProject(server, 'expo', { writeConfig: false });
    expect((await init(p)).code).toBe(0);
    const r = await ota(['keys', 'rotate', '--key-id', 'k3', '--own-key'], {
      cwd: p.dir,
      env: p.env,
    });
    expect(r.code).toBe(0);
    expect(readConfig(p.dir).signing).toEqual({
      keyId: 'k3',
      privateKey: 'keys/ota-k3-private.pem',
      certificate: 'keys/ota-k3-certificate.pem',
    });
    expect(privateFiles(p.dir)).toEqual(['ota-k3-private.pem']);
    expect((await keys(p)).find((k) => k.keyId === 'k3')).toMatchObject({ custody: 'customer' });
  });

  test('ota doctor on a managed app does not ask for a private key', async () => {
    const p = await makeProject(server, 'react-native', { writeConfig: false });
    expect((await init(p)).code).toBe(0);
    const checks = await projectChecks({
      io: { cwd: p.dir, out: () => {}, err: () => {}, openBrowser: async () => {} },
      env: p.env,
    });
    const byName = Object.fromEntries(checks.map((c) => [c.name, c]));
    expect(byName['signing key']).toMatchObject({ status: 'ok' });
    expect(byName['signing key']!.detail).toMatch(/managed by OTA/);
    expect(byName['server key']).toMatchObject({ status: 'ok' });
  });

  test('ota keys list shows who holds each key', async () => {
    const p = await makeProject(server, 'react-native', { writeConfig: false });
    expect((await init(p)).code).toBe(0);
    const r = await ota(['keys', 'list'], { cwd: p.dir, env: p.env });
    expect(r.out).toMatch(/^managed\s+ed25519\s+active\s+managed by OTA$/m);
  });
});
