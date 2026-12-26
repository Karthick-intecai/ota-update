import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { withTenant } from '../src/db/client';
import { patchDueOrgs } from '../src/db/definer';
import { patchJobs, patches, releases } from '../src/db/schema';
import { findPatch, PatchWorker } from '../src/patches/worker';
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
});

const jobs = () => withTenant(appDb(), A.id, (tx) => tx.select().from(patchJobs));
const patchRows = () => withTenant(appDb(), A.id, (tx) => tx.select().from(patches));
const worker = () => new PatchWorker(appDb(), store);

/** A source bundle and a small edit of it, so bsdiff makes a small patch. */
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

describe('enqueuePatchJobs', () => {
  test('committing a third release enqueues two jobs, a fifth enqueues three (only 3 most recent)', async () => {
    const r1 = await flow.publish(A);
    expect(await jobs()).toHaveLength(0);
    const r2 = await flow.publish(A);
    expect(await jobs()).toHaveLength(1);
    const r3 = await flow.publish(A);
    const toR3 = (await jobs()).filter((j) => j.toSha256 === r3.launchSha256);
    expect(toR3.map((j) => j.fromSha256).sort()).toEqual([r1.launchSha256, r2.launchSha256].sort());
    await flow.publish(A);
    const r5 = await flow.publish(A);
    expect((await jobs()).filter((j) => j.toSha256 === r5.launchSha256)).toHaveLength(3);
    expect(
      (await jobs()).some(
        (j) => j.fromSha256 === r1.launchSha256 && j.toSha256 === r5.launchSha256,
      ),
    ).toBe(false);
  });

  test('another platform or runtime never feeds a patch', async () => {
    await flow.publish(A, { platform: 'ios' });
    await flow.publish(A, { runtimeVersion: '2.0.0' });
    await flow.publish(A);
    expect(await jobs()).toHaveLength(0);
  });
});

describe('PatchWorker.runOnce', () => {
  test('produces a patch that bspatch turns into the target bytes exactly', async () => {
    const [from, to] = similarPair();
    const r1 = await flow.publish(A, { bytes: from });
    const r2 = await flow.publish(A, { bytes: to });
    expect(await worker().runOnce()).toBe('done');
    const [job] = await jobs();
    expect(job!.status).toBe('done');
    const found = await withTenant(appDb(), A.id, (tx) =>
      findPatch(tx, A.id, r1.launchSha256, r2.launchSha256),
    );
    expect(found).not.toBeNull();
    const patch = await store.get(found!.key);
    expect(sha256Hex(patch!)).toBe(found!.sha256);
    expect(found!.size).toBe(patch!.length);
    expect((await bspatch(from, patch!)).equals(to)).toBe(true);
    expect(await worker().runOnce()).toBe('idle');
  });

  test('a patch ≥ 70% of target is dropped (status dropped, no patches row)', async () => {
    await flow.publish(A, { bytes: randomBytes(32 * 1024) });
    await flow.publish(A, { bytes: randomBytes(32 * 1024) });
    expect(await worker().runOnce()).toBe('dropped');
    expect((await jobs())[0]!.status).toBe('dropped');
    expect(await patchRows()).toHaveLength(0);
  });

  test('a missing source blob fails the job, retried with runAfter backoff, failed after 3 attempts with lastError', async () => {
    const r1 = await flow.publish(A);
    await flow.publish(A);
    await store.delete([blobKey(A.id, r1.launchSha256)]);
    const w = worker();
    const start = Date.now();
    expect(await w.runOnce()).toBe('retry');
    let [job] = await jobs();
    expect(job!.attempts).toBe(1);
    expect(job!.status).toBe('queued');
    expect(job!.runAfter.getTime()).toBeGreaterThanOrEqual(start + 29_000);
    expect(await w.runOnce()).toBe('idle');
    for (const attempt of [2, 3]) {
      await withTenant(appDb(), A.id, (tx) =>
        tx.update(patchJobs).set({ runAfter: sql`now() - interval '1 second'` }),
      );
      expect(await w.runOnce()).toBe(attempt === 3 ? 'failed' : 'retry');
    }
    [job] = await jobs();
    expect(job!.status).toBe('failed');
    expect(job!.attempts).toBe(3);
    expect(job!.lastError).toBeTruthy();
  });

  test('two workers running runOnce concurrently never process the same job', async () => {
    const [from, to] = similarPair();
    await flow.publish(A, { bytes: from });
    await flow.publish(A, { bytes: to });
    const results = await Promise.all([worker().runOnce(), worker().runOnce()]);
    expect(results.filter((r) => r === 'done')).toHaveLength(1);
    expect(await patchRows()).toHaveLength(1);
    expect((await jobs())[0]!.attempts).toBe(1);
  });

  test('runOnce expires a draft past expiresAt', async () => {
    const id = await flow.openDraft(A);
    await withTenant(appDb(), A.id, (tx) =>
      tx
        .update(releases)
        .set({ expiresAt: sql`now() - interval '1 second'` })
        .where(eq(releases.id, id)),
    );
    expect(await worker().runOnce()).toBe('idle');
    const [row] = await withTenant(appDb(), A.id, (tx) =>
      tx.select().from(releases).where(eq(releases.id, id)),
    );
    expect(row!.status).toBe('expired');
  });
});

describe('findPatch', () => {
  test('returns null for an unknown pair', async () => {
    expect(
      await withTenant(appDb(), A.id, (tx) => findPatch(tx, A.id, 'a'.repeat(64), 'b'.repeat(64))),
    ).toBeNull();
  });
});

describe('patch_due_orgs', () => {
  test('returns only the ids of orgs with due work, and is callable by ota_app', async () => {
    const B = await flow.makeReleaseOrg('beta');
    await flow.publish(B);
    expect(await patchDueOrgs(appDb(), 10)).toEqual([]);
    const [from, to] = similarPair();
    await flow.publish(A, { bytes: from });
    await flow.publish(A, { bytes: to });
    expect(await patchDueOrgs(appDb(), 10)).toEqual([A.id]);
    expect(await patchDueOrgs(appDb(), 0)).toEqual([]);
    await worker().runOnce();
    expect(await patchDueOrgs(appDb(), 10)).toEqual([]);
  });
});
