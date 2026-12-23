import { describe, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import {
  BASE_URL,
  FIXTURE_UPDATES,
  ID2,
  b64urlSha256,
  fixtureFile,
  manifestHeaders,
  parseMultipart,
} from './helpers.ts';

const app = () => buildApp({ updatesDir: FIXTURE_UPDATES, baseUrl: BASE_URL });

async function get(headers: Record<string, string>) {
  const res = await app().inject({ method: 'GET', url: '/api/manifest', headers });
  return {
    res,
    parts:
      res.statusCode === 200 ? parseMultipart(String(res.headers['content-type']), res.body) : [],
  };
}

describe('GET /api/manifest', () => {
  test('latest update manifest', async () => {
    const { res, parts } = await get(manifestHeaders());
    expect(res.statusCode).toBe(200);
    expect(res.headers['expo-protocol-version']).toBe('1');
    expect(res.headers['expo-sfv-version']).toBe('0');
    expect(res.headers['cache-control']).toBe('private, max-age=0');
    expect(String(res.headers['content-type'])).toMatch(/^multipart\/mixed; boundary=/);

    const manifest = JSON.parse(parts.find((p) => p.name === 'manifest')!.body);
    expect(manifest.id).toBe(ID2);
    expect(manifest.runtimeVersion).toBe('poc-1');
    expect(manifest.launchAsset.hash).toBe(
      b64urlSha256(fixtureFile(ID2, '_expo/static/js/android/entry.hbc')),
    );
    expect(manifest.launchAsset.contentType).toBe('application/javascript');
    expect(manifest.launchAsset.url).toContain('/api/assets?');
    expect(manifest.launchAsset.url).toContain(`updateId=${ID2}`);
    expect(manifest.assets[0].fileExtension).toBe('.png');
    expect(manifest.extra.expoClient.name).toBe('fixture');

    const ext = parts.find((p) => p.name === 'extensions');
    expect(JSON.parse(ext!.body)).toEqual({ assetRequestHeaders: {} });
  });

  test('already on latest → noUpdateAvailable', async () => {
    const { parts } = await get(manifestHeaders({ 'expo-current-update-id': ID2 }));
    expect(parts.find((p) => p.name === 'manifest')).toBeUndefined();
    expect(JSON.parse(parts.find((p) => p.name === 'directive')!.body)).toEqual({
      type: 'noUpdateAvailable',
    });
  });

  test('unknown runtime → noUpdateAvailable', async () => {
    const { parts } = await get(manifestHeaders({ 'expo-runtime-version': 'nope' }));
    expect(parts.find((p) => p.name === 'manifest')).toBeUndefined();
    expect(JSON.parse(parts.find((p) => p.name === 'directive')!.body)).toEqual({
      type: 'noUpdateAvailable',
    });
  });

  test('bad platform → 400', async () => {
    expect((await get(manifestHeaders({ 'expo-platform': 'web' }))).res.statusCode).toBe(400);
    const { 'expo-platform': _p, ...noPlatform } = manifestHeaders();
    expect((await get(noPlatform)).res.statusCode).toBe(400);
  });
});
