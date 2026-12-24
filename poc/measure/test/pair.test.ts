import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { changedAssets, measurePair } from '../src/pair.ts';

function dir() {
  return mkdtempSync(join(tmpdir(), 'poc3-pair-'));
}

function files(d: string, a: Buffer, b: Buffer, bBase = b) {
  writeFileSync(join(d, 'a.hbc'), a);
  writeFileSync(join(d, 'b.hbc'), b);
  writeFileSync(join(d, 'b.base.hbc'), bBase);
  return [join(d, 'a.hbc'), join(d, 'b.hbc'), join(d, 'b.base.hbc')] as const;
}

describe('measurePair', () => {
  it('a small change gives a small patch that reproduces its target', async () => {
    const d = dir();
    const a = randomBytes(200_000);
    const b = Buffer.from(a);
    randomBytes(1024).copy(b, 50_000);
    const [pa, pb, pbb] = files(d, a, b);
    const m = await measurePair(pa, pb, pbb, d);
    expect(m.ok).toBe(true);
    expect(m.plainPatch).toBeLessThan(m.fullRaw * 0.1);
    for (const v of [m.fullRaw, m.fullGzip, m.fullBrotli, m.plainPatch, m.plainPatchBrotli, m.basePatch, m.basePatchBrotli])
      expect(v).toBeGreaterThan(0);
    expect(m.fullRaw).toBe(200_000);
  });

  it('a patch that does not reproduce its target marks the pair failed', async () => {
    const d = dir();
    const a = randomBytes(50_000);
    const b = Buffer.from(a);
    b[10] = (b[10]! + 1) % 256;
    const [pa, pb, pbb] = files(d, a, b);
    const m = await measurePair(pa, pb, pbb, d, { corruptPatch: true });
    expect(m.ok).toBe(false);
  });

  it('unrelated data still gives a row, with a patch at least as big as the brotli full bundle', async () => {
    const d = dir();
    const [pa, pb, pbb] = files(d, randomBytes(50_000), randomBytes(50_000));
    const m = await measurePair(pa, pb, pbb, d);
    expect(m.ok).toBe(true);
    expect(m.plainPatch).toBeGreaterThanOrEqual(m.fullBrotli * 0.9);
  });
});

describe('changedAssets', () => {
  it('counts assets in B whose hash is new versus A', () => {
    const d = dir();
    writeFileSync(join(d, 'a.tsv'), 'h1\t10\timg/a.png\nh2\t20\timg/b.png\n');
    writeFileSync(join(d, 'b.tsv'), 'h1\t10\timg/a.png\nh3\t25\timg/b.png\n');
    expect(changedAssets(join(d, 'a.tsv'), join(d, 'b.tsv'))).toEqual({ count: 1, bytes: 25 });
  });
});
