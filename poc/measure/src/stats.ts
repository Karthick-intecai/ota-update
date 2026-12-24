// POC 3 decision rules, fixed before any data is measured (see the POC 3 design).

/** One measured release pair: the brotli'd full bundle and both patch sizes, in bytes. */
export interface PairRow {
  pair: string;
  ok: boolean;
  fullBrotli: number;
  plainPatch: number;
  basePatch: number;
}

export function median(xs: number[]): number {
  if (xs.length === 0) throw new Error('median of no values');
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Patch ÷ brotli full bundle, per method, for the pairs whose patches reproduced their target. */
export function ratios(rows: PairRow[]): { plain: number[]; base: number[] } {
  const ok = rows.filter((r) => r.ok);
  return { plain: ok.map((r) => r.plainPatch / r.fullBrotli), base: ok.map((r) => r.basePatch / r.fullBrotli) };
}

export const PATCH_SHIP_BELOW = 0.3;

/** The method with the lower median ratio (ties go to plain); ship patches iff that median < 0.30. */
export function decidePatches(rows: PairRow[]): { method: 'plain' | 'base'; medianRatio: number; ship: boolean } {
  const r = ratios(rows);
  const plain = median(r.plain);
  const base = median(r.base);
  const method = base < plain ? 'base' : 'plain';
  const medianRatio = method === 'base' ? base : plain;
  return { method, medianRatio, ship: medianRatio < PATCH_SHIP_BELOW };
}

export const BC_DEX_LIMIT_BYTES = 300_000;
export const ED25519_VERIFY_LIMIT_MS = 20;

/** Keep Ed25519 iff R8-shrunk BouncyCastle dex < 300 KB and a verify takes < 20 ms; else P-256. */
export function decideSigning(bcDexBytes: number, ed25519MedianMs: number): 'ed25519' | 'p256' {
  return bcDexBytes < BC_DEX_LIMIT_BYTES && ed25519MedianMs < ED25519_VERIFY_LIMIT_MS ? 'ed25519' : 'p256';
}
