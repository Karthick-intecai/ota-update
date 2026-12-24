import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { ID1, ID2, tempUpdates, testKeys, verifies } from './helpers.ts';

const keys = testKeys();
function app(state?: Record<string, unknown>) {
  return buildApp({ updatesDir: tempUpdates(state), privateKeyPem: keys.privateKeyPem });
}
const q = (extra = '') => `/api/manifest?platform=android&runtimeVersion=poc-2${extra}`;

describe('GET /api/manifest', () => {
  it('returns 204 when current is latest', async () => {
    const res = await app().inject({ url: q(`&currentUpdateId=${ID2}`) });
    expect(res.statusCode).toBe(204);
  });

  it('returns a signed update envelope for the latest update', async () => {
    const res = await app().inject({ url: q(`&currentUpdateId=${ID1}`) });
    expect(res.statusCode).toBe(200);
    const env = res.json<{ kind: string; payload: string; signature: string; keyId: string }>();
    expect(env.kind).toBe('update');
    expect(env.keyId).toBe('main');
    expect(verifies(env.payload, env.signature, keys.publicKey)).toBe(true);
    const m = JSON.parse(Buffer.from(env.payload, 'base64').toString('utf8'));
    expect(m).toMatchObject({ id: ID2, platform: 'android', runtimeVersion: 'poc-2' });
    expect(m.launchAsset.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('serves the ios manifest for platform=ios', async () => {
    const res = await app().inject({ url: '/api/manifest?platform=ios&runtimeVersion=poc-2' });
    const m = JSON.parse(Buffer.from(res.json().payload, 'base64').toString('utf8'));
    expect(m.platform).toBe('ios');
    expect(m.launchAsset.path).toBe('main.jsbundle');
  });

  it('400 on platform=web', async () => {
    const res = await app().inject({ url: '/api/manifest?platform=web&runtimeVersion=poc-2' });
    expect(res.statusCode).toBe(400);
  });

  it('400 on missing runtimeVersion', async () => {
    const res = await app().inject({ url: '/api/manifest?platform=android' });
    expect(res.statusCode).toBe(400);
  });

  it('204 for an unknown runtime', async () => {
    const res = await app().inject({ url: '/api/manifest?platform=android&runtimeVersion=nope' });
    expect(res.statusCode).toBe(204);
  });

  it('rollBackToEmbedded returns a signed directive', async () => {
    const res = await app({ rollBackToEmbedded: true }).inject({ url: q() });
    const env = res.json<{ kind: string; payload: string; signature: string }>();
    expect(env.kind).toBe('directive');
    expect(verifies(env.payload, env.signature, keys.publicKey)).toBe(true);
    const d = JSON.parse(Buffer.from(env.payload, 'base64').toString('utf8'));
    expect(d.type).toBe('rollBackToEmbedded');
    expect(Date.parse(d.createdAt)).not.toBeNaN();
  });

  it('tamperSignature returns a signature that fails verification', async () => {
    const res = await app({ tamperSignature: true }).inject({ url: q() });
    const env = res.json<{ payload: string; signature: string }>();
    expect(verifies(env.payload, env.signature, keys.publicKey)).toBe(false);
  });
});
