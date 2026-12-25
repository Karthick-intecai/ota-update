import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { b64url, expoSignatureValid, freshApp, parseMultipart, sampleRelease, sha256, startApp } from './helpers.ts';

let s: Awaited<ReturnType<typeof startApp>>;
beforeAll(async () => (s = await startApp()));
afterAll(async () => s?.stop());

const headers = (extra: Record<string, string> = {}) => ({
  'expo-protocol-version': '1',
  'expo-platform': 'android',
  'expo-runtime-version': 'poc-2',
  'expo-expect-signature': 'sig, keyid="main", alg="rsa-v1_5-sha256"',
  accept: 'multipart/mixed',
  ...extra,
});

async function manifest(app: string, extra: Record<string, string> = {}) {
  const res = await fetch(`${s.url}/expo/v1/${app}/manifest`, { headers: headers(extra) });
  const text = await res.text();
  return { res, parts: res.status === 200 ? parseMultipart(res.headers.get('content-type') ?? '', text) : [], text };
}

async function published(over = {}) {
  const app = freshApp();
  const req = await sampleRelease(s.deps.blobs, over);
  const rel = await s.deps.db.publish(app, req);
  return { app, req, rel };
}

describe('expo-updates-v1 manifest', () => {
  it('serves a signed multipart manifest built from the release', async () => {
    const { app, req, rel } = await published({ metadata: { expoClient: { name: 'demo', runtimeVersion: 'poc-2' } } });
    const { res, parts } = await manifest(app);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^multipart\/mixed; boundary=/);
    expect(res.headers.get('expo-protocol-version')).toBe('1');
    expect(parts.map((p) => p.name)).toEqual(['manifest', 'extensions']);
    const mpart = parts[0]!;
    expect(expoSignatureValid(mpart, s.keys.expoCertPem)).toBe(true);
    const m = JSON.parse(mpart.body);
    expect(m.id).toBe(rel.id);
    expect(m.runtimeVersion).toBe('poc-2');
    expect(m.createdAt).toBe(rel.createdAt.toISOString());
    expect(m.metadata).toEqual({});
    expect(m.extra).toEqual({ expoClient: { name: 'demo', runtimeVersion: 'poc-2' } });
    expect(m.launchAsset.hash).toBe(b64url(req.files[0]!.sha256));
    expect(m.launchAsset.key).toBe(req.files[0]!.sha256);
    expect(m.launchAsset.contentType).toBe('application/javascript');
    expect(m.launchAsset).not.toHaveProperty('fileExtension');
    expect(m.assets).toHaveLength(1);
    expect(m.assets[0]).toMatchObject({ hash: b64url(req.files[1]!.sha256), contentType: 'image/png', fileExtension: '.png' });
    expect(JSON.parse(parts[1]!.body)).toEqual({ assetRequestHeaders: {} });
  });

  it('asset URLs download the exact bytes', async () => {
    const { app, req } = await published();
    const m = JSON.parse((await manifest(app)).parts[0]!.body);
    for (const [entry, f] of [[m.launchAsset, req.files[0]!], [m.assets[0], req.files[1]!]] as const) {
      expect(entry.url.startsWith(`${s.url}/expo/v1/${app}/assets?`)).toBe(true);
      const r = await fetch(entry.url);
      expect(r.status).toBe(200);
      expect(sha256(Buffer.from(await r.arrayBuffer()))).toBe(f.sha256);
    }
  });

  it('says noUpdateAvailable when the device runs the release (id compared without case)', async () => {
    const { app, rel } = await published();
    const { parts } = await manifest(app, { 'expo-current-update-id': rel.id.toUpperCase() });
    expect(parts.map((p) => p.name)).toEqual(['directive']);
    expect(JSON.parse(parts[0]!.body)).toEqual({ type: 'noUpdateAvailable' });
    expect(expoSignatureValid(parts[0]!, s.keys.expoCertPem)).toBe(true);
  });

  it('says noUpdateAvailable when nothing is deployed for that runtime or platform', async () => {
    const { app } = await published();
    const cases: Record<string, string>[] = [{ 'expo-runtime-version': 'poc-3' }, { 'expo-platform': 'ios' }];
    for (const extra of cases) {
      const { parts } = await manifest(app, extra);
      expect(JSON.parse(parts[0]!.body)).toEqual({ type: 'noUpdateAvailable' });
    }
  });

  it('serves a signed rollBackToEmbedded directive with the rollback time', async () => {
    const { app } = await published();
    const at = await s.deps.db.rollback(app, 'android', 'poc-2');
    const { parts } = await manifest(app);
    expect(JSON.parse(parts[0]!.body)).toEqual({ type: 'rollBackToEmbedded', parameters: { commitTime: at.toISOString() } });
    expect(expoSignatureValid(parts[0]!, s.keys.expoCertPem)).toBe(true);
  });

  it('serves expoClient {} for a release without it', async () => {
    const { app } = await published();
    expect(JSON.parse((await manifest(app)).parts[0]!.body).extra).toEqual({ expoClient: {} });
  });

  it('does not sign when the client does not ask', async () => {
    const { app } = await published();
    const res = await fetch(`${s.url}/expo/v1/${app}/manifest`, {
      headers: { 'expo-platform': 'android', 'expo-runtime-version': 'poc-2' },
    });
    const parts = parseMultipart(res.headers.get('content-type') ?? '', await res.text());
    expect(parts[0]!.headers['expo-signature']).toBeUndefined();
  });

  it('refuses a bad platform or missing runtime', async () => {
    const { app } = await published();
    expect((await manifest(app, { 'expo-platform': 'web' })).res.status).toBe(400);
    const res = await fetch(`${s.url}/expo/v1/${app}/manifest`, { headers: { 'expo-platform': 'android' } });
    expect(res.status).toBe(400);
  });
});

describe('expo-updates-v1 assets', () => {
  it('404s anything that is not an artifact of that release', async () => {
    const { app, rel } = await published();
    const other = await published();
    const base = { runtimeVersion: 'poc-2', updateId: rel.id, platform: 'android' };
    for (const q of [
      { ...base, asset: '../x' },
      { ...base, asset: 'assets/unlisted.png' },
      { ...base, updateId: other.rel.id, asset: 'index.android.bundle' },
      { ...base, platform: 'ios', asset: 'index.android.bundle' },
      { ...base, runtimeVersion: 'poc-3', asset: 'index.android.bundle' },
    ]) {
      const r = await fetch(`${s.url}/expo/v1/${app}/assets?${new URLSearchParams(q)}`);
      expect(r.status, JSON.stringify(q)).toBe(404);
    }
  });
});
