import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import { BASE_URL, FIXTURE_UPDATES, ID1, ID2, fixtureFile } from './helpers.ts';

const BUNDLE = '_expo/static/js/android/entry.hbc';
const assetUrl = (id: string, asset: string) =>
  `/api/assets?runtimeVersion=poc-1&updateId=${id}&platform=android&asset=${encodeURIComponent(asset)}`;

let updatesDir: string;
let scratch: string;
beforeEach(async () => {
  updatesDir = await mkdtemp(path.join(tmpdir(), 'poc-patch-'));
  scratch = await mkdtemp(path.join(tmpdir(), 'poc-patch-out-'));
  await cp(FIXTURE_UPDATES, updatesDir, { recursive: true });
});
afterEach(async () => {
  await rm(updatesDir, { recursive: true, force: true });
  await rm(scratch, { recursive: true, force: true });
});

const app = () => buildApp({ updatesDir, baseUrl: BASE_URL });
const patchHeaders = (current: string) => ({ 'a-im': 'bsdiff', 'expo-current-update-id': current });

/** Applies a patch to update 1's bundle with the system bspatch and returns the result. */
async function applyPatch(patch: Buffer, name: string): Promise<Buffer> {
  const patchFile = path.join(scratch, `${name}.bsdiff`);
  const out = path.join(scratch, `${name}.out`);
  await writeFile(patchFile, patch);
  execFileSync('bspatch', [path.join(FIXTURE_UPDATES, 'poc-1', ID1, BUNDLE), out, patchFile]);
  return readFile(out);
}

describe('bsdiff patches', () => {
  test('patch served', async () => {
    const res = await app().inject({
      method: 'GET',
      url: assetUrl(ID2, BUNDLE),
      headers: patchHeaders(ID1),
    });
    expect(res.statusCode).toBe(226);
    expect(res.headers['im']).toBe('bsdiff');
    expect(res.headers['expo-base-update-id']).toBe(ID1);
    expect((await applyPatch(res.rawPayload, 'single')).equals(fixtureFile(ID2, BUNDLE))).toBe(
      true,
    );
  });

  test('unknown base → full asset', async () => {
    const res = await app().inject({
      method: 'GET',
      url: assetUrl(ID2, BUNDLE),
      headers: patchHeaders('99999999-9999-4999-8999-999999999999'),
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['im']).toBeUndefined();
    expect(res.rawPayload.equals(fixtureFile(ID2, BUNDLE))).toBe(true);
  });

  test('non-launch asset → full asset', async () => {
    const res = await app().inject({
      method: 'GET',
      url: assetUrl(ID2, 'assets/a1'),
      headers: patchHeaders(ID1),
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['im']).toBeUndefined();
    expect(res.rawPayload.equals(fixtureFile(ID2, 'assets/a1'))).toBe(true);
  });

  test('same id → full asset', async () => {
    const res = await app().inject({
      method: 'GET',
      url: assetUrl(ID2, BUNDLE),
      headers: patchHeaders(ID2),
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['im']).toBeUndefined();
  });

  test('concurrent requests', async () => {
    const a = app();
    const req = () =>
      a.inject({ method: 'GET', url: assetUrl(ID2, BUNDLE), headers: patchHeaders(ID1) });
    const [r1, r2] = await Promise.all([req(), req()]);
    expect([r1.statusCode, r2.statusCode]).toEqual([226, 226]);
    expect(r1.rawPayload.equals(r2.rawPayload)).toBe(true);
    expect((await applyPatch(r1.rawPayload, 'concurrent')).equals(fixtureFile(ID2, BUNDLE))).toBe(
      true,
    );
  });
});
