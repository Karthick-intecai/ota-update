import { verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshApp, sampleRelease, sha256, startApp } from './helpers.ts';

let s: Awaited<ReturnType<typeof startApp>>;
beforeAll(async () => (s = await startApp()));
afterAll(async () => s?.stop());

interface Envelope { kind: string; payload: string; signature: string; keyId: string }
const manifest = (app: string, q: Record<string, string>) =>
  fetch(`${s.url}/native/v1/${app}/api/manifest?${new URLSearchParams(q)}`);
const asset = (app: string, q: Record<string, string>, headers: Record<string, string> = {}) =>
  fetch(`${s.url}/native/v1/${app}/api/assets?${new URLSearchParams(q)}`, { headers });
const verifies = (env: Envelope) =>
  verify(null, Buffer.from(env.payload, 'base64'), s.keys.nativePublicKey, Buffer.from(env.signature, 'base64'));
const payload = (env: Envelope) => JSON.parse(Buffer.from(env.payload, 'base64').toString('utf8'));

async function published(over = {}) {
  const app = freshApp();
  const req = await sampleRelease(s.deps.blobs, over);
  const rel = await s.deps.db.publish(app, req);
  return { app, req, rel };
}

describe('native-v1 manifest', () => {
  it('serves a signed update envelope for the deployed release', async () => {
    const { app, req, rel } = await published();
    const res = await manifest(app, { platform: 'android', runtimeVersion: 'poc-2' });
    expect(res.status).toBe(200);
    const env = (await res.json()) as Envelope;
    expect(env.kind).toBe('update');
    expect(env.keyId).toBe('main');
    expect(verifies(env)).toBe(true);
    const m = payload(env);
    expect(m.id).toBe(rel.id);
    expect(m.runtimeVersion).toBe('poc-2');
    expect(m.platform).toBe('android');
    expect(m.createdAt).toBe(rel.createdAt.toISOString());
    expect(m.launchAsset).toEqual({ path: req.files[0]!.path, sha256: req.files[0]!.sha256, size: req.files[0]!.size });
    expect(m.assets).toEqual([{ path: req.files[1]!.path, sha256: req.files[1]!.sha256, size: req.files[1]!.size }]);
  });

  it('has the same keys and types as the shared engine vector', async () => {
    const vectors = JSON.parse(
      readFileSync(new URL('../../../sdk/test-vectors/manifests.json', import.meta.url), 'utf8'),
    ) as { cases: { expect: string; payloadB64: string }[] };
    const v = JSON.parse(Buffer.from(vectors.cases.find((c) => c.expect === 'update')!.payloadB64, 'base64').toString());
    const { app } = await published();
    const m = payload((await (await manifest(app, { platform: 'android', runtimeVersion: 'poc-2' })).json()) as Envelope);
    const shape = (o: Record<string, unknown>) => Object.keys(o).sort().map((k) => [k, Array.isArray(o[k]) ? 'array' : typeof o[k]]);
    expect(shape(m)).toEqual(shape(v));
    expect(shape(m.launchAsset)).toEqual(shape(v.launchAsset));
  });

  it('answers 204 when the device already runs the release', async () => {
    const { app, rel } = await published();
    const res = await manifest(app, { platform: 'android', runtimeVersion: 'poc-2', currentUpdateId: rel.id });
    expect(res.status).toBe(204);
  });

  it('serves a signed rollBackToEmbedded directive after a rollback', async () => {
    const { app } = await published();
    const at = await s.deps.db.rollback(app, 'android', 'poc-2');
    const env = (await (await manifest(app, { platform: 'android', runtimeVersion: 'poc-2' })).json()) as Envelope;
    expect(env.kind).toBe('directive');
    expect(verifies(env)).toBe(true);
    expect(payload(env)).toEqual({ type: 'rollBackToEmbedded', createdAt: at.toISOString() });
  });

  it('never serves another runtime or platform', async () => {
    const { app } = await published();
    expect((await manifest(app, { platform: 'android', runtimeVersion: 'poc-3' })).status).toBe(204);
    expect((await manifest(app, { platform: 'ios', runtimeVersion: 'poc-2' })).status).toBe(204);
    expect((await manifest(freshApp(), { platform: 'android', runtimeVersion: 'poc-2' })).status).toBe(204);
  });

  it('refuses a bad platform or missing runtime', async () => {
    const { app } = await published();
    expect((await manifest(app, { platform: 'web', runtimeVersion: 'poc-2' })).status).toBe(400);
    expect((await manifest(app, { platform: 'android' })).status).toBe(400);
  });
});

describe('native-v1 assets', () => {
  it('serves a listed file, whole and from an offset', async () => {
    const { app, req, rel } = await published();
    const f = req.files[0]!;
    const q = { runtimeVersion: 'poc-2', updateId: rel.id, platform: 'android', path: f.path };
    const full = await asset(app, q);
    expect(full.status).toBe(200);
    const bytes = Buffer.from(await full.arrayBuffer());
    expect(sha256(bytes)).toBe(f.sha256);
    const part = await asset(app, q, { range: 'bytes=2-' });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe(`bytes 2-${f.size - 1}/${f.size}`);
    expect(Buffer.compare(Buffer.from(await part.arrayBuffer()), bytes.subarray(2))).toBe(0);
  });

  it('answers 416 for an offset past the end', async () => {
    const { app, req, rel } = await published();
    const f = req.files[0]!;
    const res = await asset(app, { runtimeVersion: 'poc-2', updateId: rel.id, platform: 'android', path: f.path }, { range: `bytes=${f.size}-` });
    expect(res.status).toBe(416);
  });

  it('404s anything that is not an artifact of that release', async () => {
    const { app, rel } = await published();
    const other = await published();
    const base = { runtimeVersion: 'poc-2', updateId: rel.id, platform: 'android' };
    for (const q of [
      { ...base, path: '../x' },
      { ...base, path: 'assets/unlisted.png' },
      { ...base, updateId: other.rel.id, path: 'index.android.bundle' },
      { ...base, runtimeVersion: 'poc-3', path: 'index.android.bundle' },
      { ...base, platform: 'ios', path: 'index.android.bundle' },
      { ...base, updateId: 'not-a-uuid', path: 'index.android.bundle' },
    ]) {
      expect((await asset(app, q)).status, JSON.stringify(q)).toBe(404);
    }
  });
});

describe('native-v1 fault probe', () => {
  it('reports no fault point', async () => {
    const res = await fetch(`${s.url}/native/v1/anything/api/poc/fault`);
    expect(await res.json()).toEqual({ point: null });
  });
});
