import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { publishUpdate, republish } from '../src/publish.ts';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function exportDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'rn-export-'));
  writeFileSync(path.join(dir, 'index.android.bundle'), 'HBC bytecode');
  mkdirSync(path.join(dir, 'drawable-mdpi'));
  writeFileSync(path.join(dir, 'drawable-mdpi', 'src_assets_logoa.png'), 'png');
  return dir;
}

describe('publish', () => {
  it('writes a manifest whose sha256 and size match the copied files', async () => {
    const updatesDir = mkdtempSync(path.join(tmpdir(), 'rn-updates-'));
    const id = await publishUpdate({ exportDir: exportDir(), platform: 'android', updatesDir, runtimeVersion: 'poc-2' });
    const dir = path.join(updatesDir, 'poc-2', id, 'android');
    const m = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    expect(m).toMatchObject({ id, platform: 'android', runtimeVersion: 'poc-2' });
    expect(m.launchAsset.path).toBe('index.android.bundle');
    expect(m.assets.map((a: { path: string }) => a.path)).toEqual(['drawable-mdpi/src_assets_logoa.png']);
    for (const f of [m.launchAsset, ...m.assets]) {
      const bytes = readFileSync(path.join(dir, f.path));
      expect(f.sha256).toBe(sha(bytes));
      expect(f.size).toBe(bytes.length);
    }
  });

  it('republish creates a new id with a newer createdAt and identical file hashes', async () => {
    const updatesDir = mkdtempSync(path.join(tmpdir(), 'rn-updates-'));
    const src = await publishUpdate({
      exportDir: exportDir(), platform: 'android', updatesDir, runtimeVersion: 'poc-2', now: new Date('2026-01-01T00:00:00Z'),
    });
    const id = await republish({ updatesDir, runtimeVersion: 'poc-2', sourceId: src });
    expect(id).not.toBe(src);
    const read = (x: string) => JSON.parse(readFileSync(path.join(updatesDir, 'poc-2', x, 'android', 'manifest.json'), 'utf8'));
    const [a, b] = [read(src), read(id)];
    expect(Date.parse(b.createdAt)).toBeGreaterThan(Date.parse(a.createdAt));
    expect(b.launchAsset).toEqual(a.launchAsset);
    expect(b.assets).toEqual(a.assets);
  });
});
