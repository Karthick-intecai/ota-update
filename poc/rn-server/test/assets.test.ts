import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { FIXTURE_UPDATES, ID2, tempUpdates, testKeys } from './helpers.ts';

const keys = testKeys();
const BUNDLE = 'index.android.bundle';
const full = readFileSync(`${FIXTURE_UPDATES}/poc-2/${ID2}/android/${BUNDLE}`);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const url = (p: string, id = ID2) =>
  `/api/assets?runtimeVersion=poc-2&updateId=${id}&platform=android&path=${encodeURIComponent(p)}`;
function app(state?: Record<string, unknown>) {
  return buildApp({ updatesDir: tempUpdates(state), privateKeyPem: keys.privateKeyPem });
}

describe('GET /api/assets', () => {
  it('serves a listed file in full with 200', async () => {
    const res = await app().inject({ url: url(BUNDLE) });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(full)).toBe(true);
  });

  it('range request returns 206 with the tail bytes', async () => {
    const res = await app().inject({ url: url(BUNDLE), headers: { range: 'bytes=5-' } });
    expect(res.statusCode).toBe(206);
    expect(res.headers['content-range']).toBe(`bytes 5-${full.length - 1}/${full.length}`);
    expect(res.rawPayload.equals(full.subarray(5))).toBe(true);
  });

  it('ignoreRange returns 200 with the full body', async () => {
    const res = await app({ ignoreRange: true }).inject({ url: url(BUNDLE), headers: { range: 'bytes=5-' } });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(full)).toBe(true);
  });

  it('path traversal to the private key is 404', async () => {
    for (const p of ['../../keys/private-key.pem', '../../../../keys/private-key.pem', '/etc/passwd']) {
      expect((await app().inject({ url: url(p) })).statusCode).toBe(404);
    }
  });

  it('an unlisted file is 404', async () => {
    expect((await app().inject({ url: url('manifest.json') })).statusCode).toBe(404);
  });

  it('tamperFileHash serves bytes whose sha256 differs from the manifest', async () => {
    const res = await app({ tamperFileHash: true }).inject({ url: url(BUNDLE) });
    expect(res.rawPayload.length).toBe(full.length);
    expect(sha(res.rawPayload)).not.toBe(sha(full));
  });

  it('truncateDownloads sends fewer bytes than the file size', async () => {
    const a = app({ truncateDownloads: true });
    await a.listen({ port: 0, host: '127.0.0.1' });
    const { port } = a.server.address() as { port: number };
    const got = await fetch(`http://127.0.0.1:${port}${url(BUNDLE)}`)
      .then((r) => r.arrayBuffer())
      .then((b) => b.byteLength)
      .catch(() => -1);
    await a.close();
    expect(got).toBeLessThan(full.length);
  });

  it('GET /api/poc/fault returns the armed fault point', async () => {
    const res = await app({ faultPoint: 'BEFORE_RENAME' }).inject({ url: '/api/poc/fault' });
    expect(res.json()).toEqual({ point: 'BEFORE_RENAME' });
    expect((await app().inject({ url: '/api/poc/fault' })).json()).toEqual({ point: null });
  });
});
