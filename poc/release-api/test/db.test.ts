import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Blobs } from '../src/storage.ts';
import type { Db } from '../src/db.ts';
import { START_INFRA, freshApp, requireInfra, sampleRelease } from './helpers.ts';

let db: Db;
let blobs: Blobs;
beforeAll(async () => ({ db, blobs } = await requireInfra()));
afterAll(async () => db?.close());

describe('release model', () => {
  it('publish moves the deployment to the new release', async () => {
    const app = freshApp();
    const req = await sampleRelease(blobs);
    const rel = await db.publish(app, req);
    const d = await db.deployment(app, 'android', 'poc-2');
    expect(d.kind).toBe('release');
    if (d.kind !== 'release') return;
    expect(d.release.id).toBe(rel.id);
    expect(d.release.adapterId).toBe('test');
    expect(d.release.artifacts.map((a) => [a.role, a.path, a.sha256, a.size])).toEqual(
      req.files.map((f) => [f.role, f.path, f.sha256, f.size]),
    );
  });

  it('a later publish replaces the earlier one', async () => {
    const app = freshApp();
    await db.publish(app, await sampleRelease(blobs));
    const second = await db.publish(app, await sampleRelease(blobs));
    const d = await db.deployment(app, 'android', 'poc-2');
    expect(d.kind === 'release' && d.release.id).toBe(second.id);
  });

  it('publishing for android leaves ios untouched', async () => {
    const app = freshApp();
    await db.publish(app, await sampleRelease(blobs));
    expect((await db.deployment(app, 'ios', 'poc-2')).kind).toBe('none');
  });

  it('publishing for one runtime leaves another runtime untouched', async () => {
    const app = freshApp();
    const old = await db.publish(app, await sampleRelease(blobs));
    await db.publish(app, await sampleRelease(blobs, { runtimeId: 'poc-3' }));
    const d = await db.deployment(app, 'android', 'poc-2');
    expect(d.kind === 'release' && d.release.id).toBe(old.id);
  });

  it('rollback then publish', async () => {
    const app = freshApp();
    await db.publish(app, await sampleRelease(blobs));
    const at = await db.rollback(app, 'android', 'poc-2');
    const d = await db.deployment(app, 'android', 'poc-2');
    expect(d).toEqual({ kind: 'rolledBack', at });
    await db.publish(app, await sampleRelease(blobs));
    expect((await db.deployment(app, 'android', 'poc-2')).kind).toBe('release');
  });

  it('rollback with nothing published still records the rollback', async () => {
    const app = freshApp();
    await db.rollback(app, 'ios', 'poc-2');
    expect((await db.deployment(app, 'ios', 'poc-2')).kind).toBe('rolledBack');
  });

  it('rejects an invalid set and stores nothing', async () => {
    const app = freshApp();
    const req = await sampleRelease(blobs);
    req.files[1]!.role = 'launch';
    await expect(db.publish(app, req)).rejects.toThrow('exactly one launch');
    expect((await db.deployment(app, 'android', 'poc-2')).kind).toBe('none');
  });

  it('release() is scoped to its app', async () => {
    const a = freshApp();
    const rel = await db.publish(a, await sampleRelease(blobs));
    expect((await db.release(a, rel.id))?.id).toBe(rel.id);
    expect(await db.release(freshApp(), rel.id)).toBeNull();
    expect(await db.release(a, 'not-a-uuid')).toBeNull();
  });

  it('keeps metadata as given', async () => {
    const app = freshApp();
    const rel = await db.publish(app, await sampleRelease(blobs, { metadata: { expoClient: { name: 'x' } } }));
    expect((await db.release(app, rel.id))?.metadata).toEqual({ expoClient: { name: 'x' } });
  });
});

describe('requireInfra', () => {
  it('fails with how to start infra when Postgres is unreachable', async () => {
    const saved = process.env.OTA_DATABASE_URL;
    process.env.OTA_DATABASE_URL = 'postgres://ota:ota@127.0.0.1:1/ota';
    try {
      await expect(requireInfra()).rejects.toThrow(START_INFRA);
    } finally {
      if (saved === undefined) delete process.env.OTA_DATABASE_URL;
      else process.env.OTA_DATABASE_URL = saved;
    }
  });
});
