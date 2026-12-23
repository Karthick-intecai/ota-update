import { generateKeyPairSync, verify } from 'node:crypto';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import {
  BASE_URL,
  FIXTURE_UPDATES,
  ID2,
  manifestHeaders,
  parseMultipart,
  type Part,
} from './helpers.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const privateKeyPem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
const EXPECT = { 'expo-expect-signature': 'sig, keyid="main", alg="rsa-v1_5-sha256"' };
const SIG_HEADER = /^sig="([A-Za-z0-9+/=]+)", keyid="main"$/;

let updatesDir: string;
beforeEach(async () => {
  updatesDir = await mkdtemp(path.join(tmpdir(), 'poc-sign-'));
  await cp(FIXTURE_UPDATES, updatesDir, { recursive: true });
});
afterEach(async () => {
  await rm(updatesDir, { recursive: true, force: true });
});

async function request(headers: Record<string, string>, key: string | null = privateKeyPem) {
  const app = buildApp({ updatesDir, baseUrl: BASE_URL, privateKeyPem: key ?? undefined });
  const res = await app.inject({ method: 'GET', url: '/api/manifest', headers });
  const parts =
    res.statusCode === 200 ? parseMultipart(String(res.headers['content-type']), res.body) : [];
  return { res, parts, part: (name: string) => parts.find((p) => p.name === name) };
}

function verifies(part: Part): boolean {
  const m = SIG_HEADER.exec(part.headers['expo-signature'] ?? '');
  expect(m, 'expo-signature header').not.toBeNull();
  return verify('sha256', Buffer.from(part.body), publicKey, Buffer.from(m![1]!, 'base64'));
}

describe('code signing', () => {
  test('signed manifest verifies', async () => {
    const { part } = await request(manifestHeaders(EXPECT));
    expect(verifies(part('manifest')!)).toBe(true);
  });

  test('directive is signed too', async () => {
    const { part } = await request(manifestHeaders({ ...EXPECT, 'expo-current-update-id': ID2 }));
    expect(verifies(part('directive')!)).toBe(true);
  });

  test('no expect header → no signature header', async () => {
    const { part } = await request(manifestHeaders());
    expect(part('manifest')!.headers['expo-signature']).toBeUndefined();
  });

  test('expect signature but no key → 500', async () => {
    const { res } = await request(manifestHeaders(EXPECT), null);
    expect(res.statusCode).toBe(500);
    expect(res.body).toContain('code signing requested but no private key configured');
  });

  test('tamperSignature', async () => {
    await writeFile(path.join(updatesDir, 'state.json'), '{"tamperSignature":true}');
    const { part } = await request(manifestHeaders(EXPECT));
    expect(verifies(part('manifest')!)).toBe(false);
  });

  test('rollBackToEmbedded', async () => {
    await writeFile(path.join(updatesDir, 'state.json'), '{"rollBackToEmbedded":true}');
    const { part } = await request(manifestHeaders(EXPECT));
    expect(part('manifest')).toBeUndefined();
    const directive = JSON.parse(part('directive')!.body);
    expect(directive.type).toBe('rollBackToEmbedded');
    expect(Number.isNaN(Date.parse(directive.parameters.commitTime))).toBe(false);
    expect(verifies(part('directive')!)).toBe(true);
  });
});
