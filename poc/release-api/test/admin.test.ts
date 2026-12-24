import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshApp, sampleRelease, sha256, startApp } from './helpers.ts';

let s: Awaited<ReturnType<typeof startApp>>;
beforeAll(async () => (s = await startApp()));
afterAll(async () => s?.stop());

const octet = { 'content-type': 'application/octet-stream' };

describe('admin auth', () => {
  it.each([
    ['PUT', `/admin/blobs/${'a'.repeat(64)}`],
    ['HEAD', `/admin/blobs/${'a'.repeat(64)}`],
    ['POST', '/admin/apps/demo/releases'],
    ['POST', '/admin/apps/demo/rollback'],
  ])('%s %s without the bearer token is 401', async (method, p) => {
    const res = await fetch(`${s.url}${p}`, { method });
    expect(res.status).toBe(401);
    const wrong = await fetch(`${s.url}${p}`, { method, headers: { authorization: 'Bearer nope' } });
    expect(wrong.status).toBe(401);
  });
});

describe('blobs', () => {
  it('uploads by hash, then HEAD finds it', async () => {
    const b = randomBytes(64);
    const h = sha256(b);
    expect((await s.admin(`/admin/blobs/${h}`, { method: 'HEAD' })).status).toBe(404);
    const put = await s.admin(`/admin/blobs/${h}`, { method: 'PUT', body: b, headers: octet });
    expect(put.status).toBe(204);
    expect((await s.admin(`/admin/blobs/${h}`, { method: 'HEAD' })).status).toBe(200);
  });

  it('rejects bytes that do not match the hash', async () => {
    const h = sha256(randomBytes(8));
    const res = await s.admin(`/admin/blobs/${h}`, { method: 'PUT', body: randomBytes(8), headers: octet });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('sha256 mismatch');
    expect((await s.admin(`/admin/blobs/${h}`, { method: 'HEAD' })).status).toBe(404);
  });

  it('rejects a malformed hash', async () => {
    const res = await s.admin('/admin/blobs/../../etc', { method: 'PUT', body: 'x', headers: octet });
    expect([400, 404]).toContain(res.status);
    const res2 = await s.admin(`/admin/blobs/${'A'.repeat(64)}`, { method: 'PUT', body: 'x', headers: octet });
    expect(res2.status).toBe(400);
  });
});

describe('releases', () => {
  const post = (app: string, body: unknown) =>
    s.admin(`/admin/apps/${app}/releases`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    });

  it('creates a release (and the app) and returns its id', async () => {
    const app = freshApp();
    const res = await post(app, await sampleRelease(s.deps.blobs));
    expect(res.status).toBe(201);
    const { id } = await res.json();
    const d = await s.deps.db.deployment(app, 'android', 'poc-2');
    expect(d.kind === 'release' && d.release.id).toBe(id);
  });

  it('refuses a release naming a blob that was never uploaded', async () => {
    const req = await sampleRelease(s.deps.blobs);
    req.files[1]!.sha256 = sha256(randomBytes(16));
    const res = await post(freshApp(), req);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('missing blob');
  });

  it('refuses a release whose size disagrees with the stored blob', async () => {
    const req = await sampleRelease(s.deps.blobs);
    req.files[0]!.size += 1;
    const res = await post(freshApp(), req);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('size');
  });

  it('refuses an invalid set with the rule messages', async () => {
    const app = freshApp();
    const req = await sampleRelease(s.deps.blobs);
    req.files[1]!.role = 'launch';
    const res = await post(app, req);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('exactly one launch');
    expect((await s.deps.db.deployment(app, 'android', 'poc-2')).kind).toBe('none');
  });

  it('refuses an unsafe app id', async () => {
    const res = await post('bad%20app', await sampleRelease(s.deps.blobs));
    expect(res.status).toBe(400);
  });
});

describe('rollback', () => {
  it('records a rollback and returns when', async () => {
    const app = freshApp();
    const res = await s.admin(`/admin/apps/${app}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ platform: 'android', runtimeId: 'poc-2' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(200);
    const { rolledBackAt } = await res.json();
    expect(Number.isNaN(Date.parse(rolledBackAt))).toBe(false);
    expect((await s.deps.db.deployment(app, 'android', 'poc-2')).kind).toBe('rolledBack');
  });

  it('refuses a bad platform', async () => {
    const res = await s.admin(`/admin/apps/${freshApp()}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ platform: 'web', runtimeId: 'poc-2' }),
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(400);
  });
});
