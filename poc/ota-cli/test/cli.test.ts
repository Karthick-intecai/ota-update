import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshApp, startApp } from '../../release-api/test/helpers.ts';
import { loadConfig } from '../src/config.ts';
import { loadAdapter } from '../src/load-adapter.ts';
import { release, rollback } from '../src/release.ts';

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
let s: Awaited<ReturnType<typeof startApp>>;
beforeAll(async () => (s = await startApp()));
afterAll(async () => s?.stop());

/** Writes an ota.config.json in a temp dir and loads it. */
async function config(over: Record<string, unknown> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'ota-cli-'));
  const file = path.join(dir, 'ota.config.json');
  writeFileSync(
    file,
    JSON.stringify({
      server: s.url,
      app: freshApp(),
      projectDir: '.',
      adapter: path.join(fixtures, 'fake-adapter/index.ts'),
      options: {},
      ...over,
    }),
  );
  return loadConfig(file);
}

const nativeManifest = (app: string, rt = 'fake-1') =>
  fetch(`${s.url}/native/v1/${app}/api/manifest?platform=android&runtimeVersion=${rt}`);
const silent = { log: () => {} };

describe('ota-poc release', () => {
  it('builds with the configured adapter, uploads blobs and creates the release', async () => {
    const cfg = await config();
    const r = await release(cfg, 'android', silent);
    expect(r.uploaded + r.skipped).toBe(2);
    expect(r.id).toMatch(/^[0-9a-f-]{36}$/);
    const env = await (await nativeManifest(cfg.app)).json();
    expect(JSON.parse(Buffer.from(env.payload, 'base64').toString()).id).toBe(r.id);
    const rel = await s.deps.db.release(cfg.app, r.id);
    expect(rel?.adapterId).toBe('fake');
    expect(rel?.metadata).toEqual({ from: 'fake' });
  });

  it('skips blobs the server already has', async () => {
    const cfg = await config();
    await release(cfg, 'android', silent);
    const again = await release(cfg, 'android', silent);
    expect(again).toMatchObject({ uploaded: 0, skipped: 2 });
  });

  it('fails clearly for a missing adapter and posts nothing', async () => {
    const cfg = await config({ adapter: './nope.ts' });
    await expect(release(cfg, 'android', silent)).rejects.toThrow('adapter not found: ./nope.ts');
    expect((await nativeManifest(cfg.app)).status).toBe(204);
  });

  it('fails clearly for an unknown adapter package', async () => {
    await expect(loadAdapter('@ota/no-such-adapter', fixtures, fixtures)).rejects.toThrow(
      'adapter not found: @ota/no-such-adapter',
    );
  });

  it('loads an adapter installed as a package in the project', async () => {
    const project = mkdtempSync(path.join(tmpdir(), 'ota-cli-proj-'));
    const pkg = path.join(project, 'node_modules', '@acme', 'ota-adapter-demo');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(path.join(project, 'package.json'), '{"name":"proj","private":true}');
    writeFileSync(path.join(pkg, 'package.json'), '{"name":"@acme/ota-adapter-demo","type":"module","main":"index.js"}');
    writeFileSync(
      path.join(pkg, 'index.js'),
      "export default { descriptor: { id: 'acme', apiVersion: 1 }, resolveRuntimeId: async () => 'r', build: async () => ({}) };",
    );
    const a = await loadAdapter('@acme/ota-adapter-demo', project, project);
    expect(a.descriptor.id).toBe('acme');
  });

  it('refuses an adapter on another api version', async () => {
    const cfg = await config({ adapter: path.join(fixtures, 'fake-adapter/v2.ts') });
    await expect(release(cfg, 'android', silent)).rejects.toThrow('adapter fake-v2 uses api v2, this CLI supports v1');
  });

  it('refuses a set that breaks the rules and uploads nothing', async () => {
    const extraFile = path.join(mkdtempSync(path.join(tmpdir(), 'ota-cli-x-')), 'extra.bin');
    const unique = `unique ${randomUUID()}`;
    writeFileSync(extraFile, unique);
    const cfg = await config({ options: { mode: 'twoLaunch', extraFile } });
    await expect(release(cfg, 'android', silent)).rejects.toThrow('exactly one launch');
    expect(await s.deps.blobs.has(createHash('sha256').update(unique).digest('hex'))).toBe(false);
    expect((await nativeManifest(cfg.app)).status).toBe(204);
  });

  it('uploads a new file on a valid release', async () => {
    const extraFile = path.join(mkdtempSync(path.join(tmpdir(), 'ota-cli-x-')), 'extra.bin');
    const unique = `unique ${randomUUID()}`;
    writeFileSync(extraFile, unique);
    const r = await release(await config({ options: { extraFile } }), 'android', silent);
    expect(r.uploaded).toBeGreaterThanOrEqual(1);
    expect(await s.deps.blobs.has(createHash('sha256').update(unique).digest('hex'))).toBe(true);
  });
});

describe('ota-poc rollback', () => {
  it('rolls back the runtime the adapter reports', async () => {
    const cfg = await config();
    await release(cfg, 'android', silent);
    await rollback(cfg, 'android', silent);
    const env = await (await nativeManifest(cfg.app)).json();
    expect(env.kind).toBe('directive');
  });
});

describe('CLI core', () => {
  it('never names a framework', () => {
    const src = fileURLToPath(new URL('../src/', import.meta.url));
    for (const f of readdirSync(src)) {
      const text = readFileSync(path.join(src, f), 'utf8');
      expect(text, f).not.toMatch(/\b(expo|react-native|hermes|web)\b/i);
    }
  });
});
