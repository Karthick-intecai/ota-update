// Reads the two POC 3 result CSVs into the inputs of the decision rules (stats.ts).
import { median, type PairRow } from './stats.ts';

function rows(text: string): Record<string, string>[] {
  const [head, ...lines] = text.trim().split('\n');
  const cols = head!.split(',');
  return lines.filter(Boolean).map((l) => {
    const v = l.split(',');
    return Object.fromEntries(cols.map((c, i) => [c, v[i] ?? '']));
  });
}

/** poc-3-patches.csv rows for one platform. */
export function readPairs(text: string, platform: string): PairRow[] {
  return rows(text)
    // eligible=false: the pair crosses a native boundary (e.g. a Hermes bytecode version change), so it could
    // never ship as an OTA update; it is reported but is neither a measurement nor a failure.
    .filter((r) => r.platform === platform && r.eligible !== 'false')
    .map((r) => ({
      pair: r.pair!,
      ok: r.ok === 'true',
      fullBrotli: Number(r.full_brotli),
      plainPatch: Number(r.plain_patch),
      basePatch: Number(r.base_patch),
    }));
}

/** poc-3-signing.csv: variant A's (R8, BouncyCastle kept) org.bouncycastle dex, and median-of-run-medians in ms. */
export function readSigning(text: string): { bcDexBytes: number; ed25519MedianMs: number; p256MedianMs: number } {
  const r = rows(text);
  const bc = r.find((x) => x.metric === 'dex_org.bouncycastle' && x.variant === 'A');
  if (!bc) throw new Error('no dex_org.bouncycastle row for variant A');
  const runMs = (alg: string) =>
    median(r.filter((x) => x.metric === 'verify_median_us' && x.variant === alg).map((x) => Number(x.value) / 1000));
  return { bcDexBytes: Number(bc.value), ed25519MedianMs: runMs('ed25519-bc'), p256MedianMs: runMs('p256') };
}
