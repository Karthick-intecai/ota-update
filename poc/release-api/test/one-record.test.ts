import { verify } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { b64url, expoSignatureValid, freshApp, parseMultipart, sampleRelease, startApp } from './helpers.ts';

let s: Awaited<ReturnType<typeof startApp>>;
beforeAll(async () => (s = await startApp()));
afterAll(async () => s?.stop());

// The roadmap's POC 4 criterion, taken literally: one release row, served through both facades.
describe('one release record, both device protocols', () => {
  it('serves the same release, files and bytes through expo-updates-v1 and native-v1', async () => {
    const app = freshApp();
    const req = await sampleRelease(s.deps.blobs, { metadata: { expoClient: { name: 'x' } } });
    const rel = await s.deps.db.publish(app, req);

    // Expo facade.
    const er = await fetch(`${s.url}/expo/v1/${app}/manifest`, {
      headers: {
        'expo-platform': 'android',
        'expo-runtime-version': 'poc-2',
        'expo-expect-signature': 'sig, keyid="main", alg="rsa-v1_5-sha256"',
      },
    });
    const [mpart] = parseMultipart(er.headers.get('content-type') ?? '', await er.text());
    expect(expoSignatureValid(mpart!, s.keys.expoCertPem)).toBe(true);
    const em = JSON.parse(mpart!.body);

    // Native facade.
    const nr = await fetch(`${s.url}/native/v1/${app}/api/manifest?platform=android&runtimeVersion=poc-2`);
    const env = await nr.json();
    const payload = Buffer.from(env.payload, 'base64');
    expect(verify(null, payload, s.keys.nativePublicKey, Buffer.from(env.signature, 'base64'))).toBe(true);
    const nm = JSON.parse(payload.toString('utf8'));

    // Same release.
    expect(em.id).toBe(rel.id);
    expect(nm.id).toBe(rel.id);

    // Same files: Expo lists Base64URL hashes, native lists hex hashes, of the same bytes.
    const expoFiles = [em.launchAsset, ...em.assets].map((a: { hash: string }) => a.hash);
    const nativeFiles = [nm.launchAsset, ...nm.assets].map((a: { sha256: string }) => a.sha256);
    expect(expoFiles).toEqual(nativeFiles.map(b64url));
    expect(nativeFiles).toEqual(req.files.map((f) => f.sha256));

    // Identical bytes from both asset routes.
    const expoUrls = [em.launchAsset, ...em.assets].map((a: { url: string }) => a.url);
    for (const [i, f] of req.files.entries()) {
      const viaExpo = Buffer.from(await (await fetch(expoUrls[i]!)).arrayBuffer());
      const q = new URLSearchParams({ runtimeVersion: 'poc-2', updateId: rel.id, platform: 'android', path: f.path });
      const viaNative = Buffer.from(await (await fetch(`${s.url}/native/v1/${app}/api/assets?${q}`)).arrayBuffer());
      expect(viaExpo.length).toBe(f.size);
      expect(Buffer.compare(viaExpo, viaNative)).toBe(0);
    }
  });
});
