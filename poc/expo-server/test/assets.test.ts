import { describe, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import {
  BASE_URL,
  FIXTURE_UPDATES,
  ID2,
  fixtureFile,
  manifestHeaders,
  parseMultipart,
} from './helpers.ts';

async function manifest(app: ReturnType<typeof buildApp>) {
  const res = await app.inject({ method: 'GET', url: '/api/manifest', headers: manifestHeaders() });
  return JSON.parse(
    parseMultipart(String(res.headers['content-type']), res.body).find(
      (p) => p.name === 'manifest',
    )!.body,
  );
}
const pathOf = (url: string) => url.slice(BASE_URL.length);

describe('GET /api/assets', () => {
  test('asset served', async () => {
    const app = buildApp({ updatesDir: FIXTURE_UPDATES, baseUrl: BASE_URL });
    const m = await manifest(app);
    const bundle = await app.inject({ method: 'GET', url: pathOf(m.launchAsset.url) });
    expect(bundle.statusCode).toBe(200);
    expect(bundle.rawPayload.equals(fixtureFile(ID2, '_expo/static/js/android/entry.hbc'))).toBe(
      true,
    );
    expect(bundle.headers['content-type']).toMatch(/^application\/javascript/);
    const png = await app.inject({ method: 'GET', url: pathOf(m.assets[0].url) });
    expect(png.statusCode).toBe(200);
    expect(png.headers['content-type']).toBe('image/png');
  });

  test('asset path traversal → 404', async () => {
    const app = buildApp({ updatesDir: FIXTURE_UPDATES, baseUrl: BASE_URL });
    for (const asset of ['../../../package.json', '%2e%2e%2fupdate.json']) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/assets?runtimeVersion=poc-1&updateId=${ID2}&platform=android&asset=${asset}`,
      });
      expect(res.statusCode).toBe(404);
    }
  });
});
