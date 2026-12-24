// Measures one release pair (A -> B): full-bundle sizes, both bsdiff patches, and their make/apply times.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';

const run = promisify(execFile);
const MAX = 1024 * 1024 * 1024;

export interface PairMeasurement {
  fullRaw: number;
  fullGzip: number;
  fullBrotli: number;
  plainPatch: number;
  plainPatchBrotli: number;
  basePatch: number;
  basePatchBrotli: number;
  plainMakeMs: number;
  plainApplyMs: number;
  baseMakeMs: number;
  baseApplyMs: number;
  /** false if either bspatch output isn't byte-identical to its target */
  ok: boolean;
}

const size = (p: string) => statSync(p).size;
const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

async function compressedSize(cmd: string, args: string[], file: string): Promise<number> {
  const { stdout } = await run(cmd, [...args, file], { encoding: 'buffer', maxBuffer: MAX });
  return stdout.length;
}

async function timed(cmd: string, args: string[]): Promise<number> {
  const t = performance.now();
  await run(cmd, args, { maxBuffer: MAX });
  return performance.now() - t;
}

/** bsdiff old -> target, then bspatch it back and compare. `corrupt` flips a patch byte first (tests only). */
async function patch(old: string, target: string, out: string, corrupt: boolean) {
  const makeMs = await timed('bsdiff', [old, target, out]);
  if (corrupt) {
    const p = readFileSync(out);
    const i = Math.floor(p.length / 2);
    p[i] = (p[i]! ^ 0xff) & 0xff;
    writeFileSync(out, p);
  }
  const rebuilt = `${out}.rebuilt`;
  let applyMs = 0;
  let ok: boolean;
  try {
    applyMs = await timed('bspatch', [old, rebuilt, out]);
    ok = sha(rebuilt) === sha(target);
  } catch {
    ok = false;
  }
  return { bytes: size(out), brotli: await compressedSize('brotli', ['-q', '11', '-c'], out), makeMs, applyMs, ok };
}

export async function measurePair(
  a: string,
  b: string,
  bBase: string,
  workDir: string,
  opts: { corruptPatch?: boolean } = {},
): Promise<PairMeasurement> {
  const plain = await patch(a, b, join(workDir, 'plain.patch'), opts.corruptPatch ?? false);
  const base = await patch(a, bBase, join(workDir, 'base.patch'), opts.corruptPatch ?? false);
  return {
    fullRaw: size(b),
    fullGzip: await compressedSize('gzip', ['-9', '-c'], b),
    fullBrotli: await compressedSize('brotli', ['-q', '11', '-c'], b),
    plainPatch: plain.bytes,
    plainPatchBrotli: plain.brotli,
    basePatch: base.bytes,
    basePatchBrotli: base.brotli,
    plainMakeMs: Math.round(plain.makeMs),
    plainApplyMs: Math.round(plain.applyMs),
    baseMakeMs: Math.round(base.makeMs),
    baseApplyMs: Math.round(base.applyMs),
    ok: plain.ok && base.ok,
  };
}

/** Assets in B (`sha256\tbytes\tpath` lines) whose hash didn't exist in A. */
export function changedAssets(aTsv: string, bTsv: string): { count: number; bytes: number } {
  const parse = (p: string) =>
    readFileSync(p, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => l.split('\t'))
      .map(([h, n]) => ({ hash: h!, bytes: Number(n) }));
  const known = new Set(parse(aTsv).map((x) => x.hash));
  const changed = parse(bTsv).filter((x) => !known.has(x.hash));
  return { count: changed.length, bytes: changed.reduce((s, x) => s + x.bytes, 0) };
}
