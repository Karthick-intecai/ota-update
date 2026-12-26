import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { PatchWorker } from '../src/patches/worker';
import { BlobStore, blobKey } from '../src/storage/blob-store';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, resetDb } from './helpers/db';
import { releaseFlow, type ReleaseOrg } from './helpers/release-flow';
import { sha256Hex } from './helpers/signing';

const run = promisify(execFile);

let t: TestApp;
let flow: ReturnType<typeof releaseFlow>;
let store: BlobStore;
let A: ReleaseOrg;
let pid: string;

beforeAll(async () => {
  t = await startTestApp();
  flow = releaseFlow(t);
  store = new BlobStore(t.config.s3);
});

afterAll(async () => {
  await t?.close();
  await closeDbs();
});

beforeEach(async () => {
  await resetDb();
  A = await flow.makeReleaseOrg('acme');
  pid = await flow.publicIdOf(A);
});

function get(
  app: TestApp,
  appId: string,
  sha: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${app.url}/v1/assets/${appId}/${sha}`, { headers });
}

/** A bundle and a small edit of it, so bsdiff makes a small patch. */
function similarPair(): [Buffer, Buffer] {
  const base = randomBytes(64 * 1024);
  const next = Buffer.from(base);
  next.write('changed!', 1000);
  return [base, next];
}

async function bspatch(from: Buffer, patch: Buffer): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'bspatch-'));
  try {
    await writeFile(join(dir, 'from'), from);
    await writeFile(join(dir, 'patch'), patch);
    await run('bspatch', [join(dir, 'from'), join(dir, 'to'), join(dir, 'patch')]);
    return await readFile(join(dir, 'to'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function buildPatches(): Promise<void> {
  const worker = new PatchWorker(appDb(), store);
  for (let i = 0; i < 10 && (await worker.runOnce()) !== 'idle'; i++);
}

const PNG = Buffer.from('\x89PNG fake image bytes');

describe('GET /v1/assets/:appId/:sha256', () => {
  test('serves a committed file with its content type and an immutable cache header', async () => {
    const r1 = await flow.publish(A, { assets: [PNG] });
    let res = await get(t, pid, r1.launchSha256);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(r1.bytes)).toBe(true);
    expect(res.headers.get('content-type')).toBe('application/javascript');
    expect(res.headers.get('content-length')).toBe(String(r1.bytes.length));
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    res = await get(t, pid, sha256Hex(PNG));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
  });

  test('404 for a malformed sha, an unknown app, or a sha the app has not released', async () => {
    const r1 = await flow.publish(A);
    expect((await get(t, pid, 'abc')).status).toBe(404);
    expect((await get(t, pid, r1.launchSha256.toUpperCase())).status).toBe(404);
    expect((await get(t, 'app_doesnotexist', r1.launchSha256)).status).toBe(404);
    // Another app of the same org: the blob exists in the org, but not in this app's releases.
    const ex = await flow.makeExpoApp(A);
    expect((await get(t, await flow.publicIdOf(ex), r1.launchSha256)).status).toBe(404);
    // Another org's release.
    const B = await flow.makeReleaseOrg('beta');
    const rb = await flow.publish(B);
    expect((await get(t, pid, rb.launchSha256)).status).toBe(404);
  });

  test('404 when the committed file is missing from storage', async () => {
    const r1 = await flow.publish(A);
    await store.delete([blobKey(A.id, r1.launchSha256)]);
    expect((await get(t, pid, r1.launchSha256)).status).toBe(404);
  });

  test('226 with a bsdiff patch from the device update’s launch file', async () => {
    const [base, next] = similarPair();
    const r1 = await flow.publish(A, { bytes: base });
    const r2 = await flow.publish(A, { bytes: next });
    await buildPatches();
    const res = await get(t, pid, r2.launchSha256, {
      'a-im': 'bsdiff',
      'expo-current-update-id': r1.id.toUpperCase(),
    });
    expect(res.status).toBe(226);
    expect(res.headers.get('im')).toBe('bsdiff');
    expect(res.headers.get('expo-base-update-id')).toBe(r1.id);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    const patch = Buffer.from(await res.arrayBuffer());
    expect(patch.length).toBeLessThan(next.length);
    expect(res.headers.get('content-length')).toBe(String(patch.length));
    expect((await bspatch(base, patch)).equals(next)).toBe(true);
  });

  test('falls back to the full file when no patch applies', async () => {
    const [base, next] = similarPair();
    const r1 = await flow.publish(A, { bytes: base });
    const r2 = await flow.publish(A, { bytes: next, assets: [PNG] });
    // Patch not built yet.
    let res = await get(t, pid, r2.launchSha256, {
      'a-im': 'bsdiff',
      'expo-current-update-id': r1.id,
    });
    expect(res.status).toBe(200);
    await buildPatches();
    const full = async (headers: Record<string, string>, sha = r2.launchSha256) => {
      res = await get(t, pid, sha, headers);
      expect(res.status).toBe(200);
    };
    await full({ 'expo-current-update-id': r1.id }); // no A-IM
    await full({ 'a-im': 'bsdiff', 'expo-current-update-id': randomUUID() }); // unknown base
    await full({ 'a-im': 'bsdiff', 'expo-current-update-id': 'not-a-uuid' });
    await full({ 'a-im': 'bsdiff', 'expo-current-update-id': r1.id }, sha256Hex(PNG)); // an asset
    // A base from another runtime with the same launch bytes as r1: never a cross-runtime patch.
    const other = await flow.publish(A, { bytes: base, runtimeVersion: '2.0.0' });
    await full({ 'a-im': 'bsdiff', 'expo-current-update-id': other.id });
  });
});

describe('asset rate limit', () => {
  let small: TestApp;

  beforeAll(async () => {
    small = await startTestApp(
      {},
      { deviceLimits: { manifestPerDevice: 1000, manifestPerIp: 1000, assetsPerIp: 2 } },
    );
  });

  afterAll(async () => {
    await small?.close();
  });

  test('429 with retry-after once an address passes its limit', async () => {
    const r1 = await flow.publish(A);
    for (let i = 0; i < 2; i++) expect((await get(small, pid, r1.launchSha256)).status).toBe(200);
    const res = await get(small, pid, r1.launchSha256);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  });
});
