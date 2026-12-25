import { createHash, verify } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertConformant } from '@ota/poc-adapter-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../ota-cli/src/config.ts';
import { release } from '../../ota-cli/src/release.ts';
import { freshApp, startApp } from '../../release-api/test/helpers.ts';
import adapter from '../src/index.ts';

const site = fileURLToPath(new URL('./fixtures/site', import.meta.url));
const ctx = { projectDir: site, options: { runtimeId: 'web-1' }, log: () => {} };

describe('adapter-web', () => {
  it('conforms: index.html is the launch file, everything else an asset', async () => {
    const set = await assertConformant(adapter, ctx, 'android');
    expect(set.files.map((f) => [f.role, f.path])).toEqual([
      ['launch', 'index.html'],
      ['asset', 'app.js.txt'],
      ['asset', 'img/logo.png'],
    ]);
    expect(set.files[0]!.contentType).toBe('text/html');
  });

  it('needs options.runtimeId', async () => {
    await expect(adapter.resolveRuntimeId({ ...ctx, options: {} }, 'ios')).rejects.toThrow('runtimeId');
  });
});

describe('a web release through the unchanged CLI and backend', () => {
  let s: Awaited<ReturnType<typeof startApp>>;
  beforeAll(async () => (s = await startApp()));
  afterAll(async () => s?.stop());

  it('is served by native-v1, signed, with every file downloadable', async () => {
    const app = freshApp();
    const dir = mkdtempSync(path.join(tmpdir(), 'web-demo-'));
    const file = path.join(dir, 'ota.config.json');
    writeFileSync(
      file,
      JSON.stringify({
        server: s.url,
        app,
        projectDir: site,
        adapter: fileURLToPath(new URL('../src/index.ts', import.meta.url)),
        options: { runtimeId: 'web-1' },
      }),
    );
    const { id } = await release(await loadConfig(file), 'android', { log: () => {} });

    const res = await fetch(`${s.url}/native/v1/${app}/api/manifest?platform=android&runtimeVersion=web-1`);
    const env = await res.json();
    expect(env.kind).toBe('update');
    const payload = Buffer.from(env.payload, 'base64');
    expect(verify(null, payload, s.keys.nativePublicKey, Buffer.from(env.signature, 'base64'))).toBe(true);
    const m = JSON.parse(payload.toString('utf8'));
    expect(m.id).toBe(id);
    expect(m.launchAsset.path).toBe('index.html');
    for (const f of [m.launchAsset, ...m.assets]) {
      const q = new URLSearchParams({ runtimeVersion: 'web-1', updateId: id, platform: 'android', path: f.path });
      const body = Buffer.from(await (await fetch(`${s.url}/native/v1/${app}/api/assets?${q}`)).arrayBuffer());
      expect(createHash('sha256').update(body).digest('hex'), f.path).toBe(f.sha256);
    }
  });
});
