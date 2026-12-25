import { execFileSync } from 'node:child_process';
import { X509Certificate, createHash, generateKeyPairSync, randomUUID, verify, type KeyObject } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ReleaseRequest } from '@ota/poc-adapter-api';
import { buildApp } from '../src/app.ts';
import { loadConfig, type Config } from '../src/config.ts';
import { Db } from '../src/db.ts';
import { Blobs } from '../src/storage.ts';

export const START_INFRA = 'start infra: docker compose -f infra/docker-compose.yml up -d --wait';

export function testConfig(): Config {
  return loadConfig(process.env);
}

/** Connects to the shared Postgres + SeaweedFS, or fails with how to start them. Never skips. */
export async function requireInfra(): Promise<{ db: Db; blobs: Blobs; config: Config }> {
  const config = testConfig();
  let db: Db;
  try {
    db = await Db.connect(config.databaseUrl);
  } catch (err) {
    throw new Error(`${START_INFRA} (Postgres: ${(err as Error).message})`, { cause: err });
  }
  const blobs = new Blobs(config.s3);
  try {
    await blobs.has('0'.repeat(64));
  } catch (err) {
    await db.close();
    throw new Error(`${START_INFRA} (SeaweedFS: ${(err as Error).message})`, { cause: err });
  }
  return { db, blobs, config };
}

/** A unique app id per test, so tests never see each other's rows. */
export function freshApp(): string {
  return `t-${randomUUID().slice(0, 8)}`;
}

export const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

/** Uploads bytes and returns the file entry for a ReleaseRequest. */
export async function putBlob(
  blobs: Blobs,
  bytes: Buffer | string,
  path: string,
  role: 'launch' | 'asset',
  contentType = 'application/octet-stream',
): Promise<ReleaseRequest['files'][number]> {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const h = sha256(buf);
  await blobs.put(h, buf);
  return { role, path, sha256: h, size: buf.length, contentType };
}

/** A small valid release: one launch file (unique bytes) and one PNG asset. */
export async function sampleRelease(
  blobs: Blobs,
  over: Partial<ReleaseRequest> = {},
): Promise<ReleaseRequest> {
  const launch = await putBlob(blobs, `bundle ${randomUUID()}`, 'index.android.bundle', 'launch', 'application/javascript');
  const asset = await putBlob(blobs, Buffer.from(`\x89PNG ${randomUUID()}`), 'assets/logo.png', 'asset', 'image/png');
  return {
    adapterId: 'test',
    platform: 'android',
    runtimeId: 'poc-2',
    metadata: {},
    files: [launch, asset],
    ...over,
  };
}

export interface TestKeys {
  /** Ed25519 public key (native-v1 signatures). */
  nativePublicKey: KeyObject;
  /** PEM certificate whose public key checks expo-signature (expo-updates-v1). */
  expoCertPem: string;
}

let keyCache: { cfg: { expoPrivateKeyPem: string; nativePrivateKeyPem: string }; keys: TestKeys } | null = null;

/** Throwaway keys per test run: an Ed25519 pair and an RSA key + self-signed certificate via openssl. */
export function testKeys(): { cfg: { expoPrivateKeyPem: string; nativePrivateKeyPem: string }; keys: TestKeys } {
  if (keyCache) return keyCache;
  const ed = generateKeyPairSync('ed25519');
  const dir = mkdtempSync(path.join(tmpdir(), 'poc4-keys-'));
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=poc4-test', '-days', '1',
    '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'),
  ], { stdio: 'ignore' });
  keyCache = {
    cfg: {
      expoPrivateKeyPem: readFileSync(path.join(dir, 'key.pem'), 'utf8'),
      nativePrivateKeyPem: ed.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    },
    keys: { nativePublicKey: ed.publicKey, expoCertPem: readFileSync(path.join(dir, 'cert.pem'), 'utf8') },
  };
  return keyCache;
}

/** A real server on a random port, with throwaway keys. Close with `stop()`. */
export async function startApp(): Promise<{
  url: string;
  deps: { db: Db; blobs: Blobs; config: Config };
  keys: TestKeys;
  admin: (path: string, init?: RequestInit) => Promise<Response>;
  stop: () => Promise<void>;
}> {
  const infra = await requireInfra();
  const { cfg, keys } = testKeys();
  const config: Config = { ...infra.config, ...cfg, port: 0 };
  const app = buildApp({ db: infra.db, blobs: infra.blobs, config });
  const addr = await app.listen({ host: '127.0.0.1', port: 0 });
  config.publicBaseUrl = addr;
  const admin = (p: string, init: RequestInit = {}) =>
    fetch(`${addr}${p}`, {
      ...init,
      headers: { authorization: `Bearer ${config.adminToken}`, ...(init.headers as Record<string, string>) },
    });
  return {
    url: addr,
    deps: { db: infra.db, blobs: infra.blobs, config },
    keys,
    admin,
    stop: async () => {
      await app.close();
      await infra.db.close();
    },
  };
}

export interface Part {
  name: string;
  headers: Record<string, string>;
  body: string;
}

/** Minimal multipart/mixed parser for tests (same as POC 1's). */
export function parseMultipart(contentType: string, body: string): Part[] {
  const m = /boundary=([^;]+)/.exec(contentType);
  if (!m?.[1]) throw new Error(`no boundary in ${contentType}`);
  const boundary = m[1].replace(/^"|"$/g, '');
  const parts: Part[] = [];
  for (const chunk of body.split(`--${boundary}`).slice(1)) {
    if (chunk.startsWith('--')) break;
    const sep = chunk.indexOf('\r\n\r\n');
    const head = chunk.slice(2, sep);
    const partBody = chunk.slice(sep + 4).replace(/\r\n$/, '');
    const headers: Record<string, string> = {};
    for (const line of head.split('\r\n')) {
      const i = line.indexOf(':');
      headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
    }
    const name = /name="([^"]+)"/.exec(headers['content-disposition'] ?? '')?.[1] ?? '';
    parts.push({ name, headers, body: partBody });
  }
  return parts;
}

/** Checks an expo-signature header (sig="<b64>", keyid="main") against a part body with the certificate. */
export function expoSignatureValid(part: Part, certPem: string): boolean {
  const m = /sig="([^"]+)"/.exec(part.headers['expo-signature'] ?? '');
  if (!m?.[1] || !/keyid="main"/.test(part.headers['expo-signature'] ?? '')) return false;
  const pub = new X509Certificate(certPem).publicKey;
  return verify('sha256', Buffer.from(part.body, 'utf8'), pub, Buffer.from(m[1], 'base64'));
}

export const b64url = (hex: string): string => Buffer.from(hex, 'hex').toString('base64url');
