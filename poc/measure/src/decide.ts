// CLI: node src/decide.ts <poc-3-patches.csv> <poc-3-signing.csv>
// Prints both POC 3 decisions, computed only by the rules fixed in stats.ts before measuring.
import { readFileSync } from 'node:fs';
import { readPairs, readSigning } from './csv.ts';
import { BC_DEX_LIMIT_BYTES, decidePatches, decideSigning, ED25519_VERIFY_LIMIT_MS, PATCH_SHIP_BELOW, ratios } from './stats.ts';

const [patchesCsv, signingCsv] = process.argv.slice(2);
if (!patchesCsv || !signingCsv) {
  console.error('usage: decide.ts <poc-3-patches.csv> <poc-3-signing.csv>');
  process.exit(2);
}
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
for (const platform of ['android', 'ios']) {
  const pairs = readPairs(readFileSync(patchesCsv, 'utf8'), platform);
  if (pairs.length === 0) continue;
  const ok = pairs.filter((p) => p.ok);
  const r = ratios(pairs);
  const d = decidePatches(pairs);
  console.log(`[${platform}] pairs=${pairs.length} ok=${ok.length} failed=${pairs.length - ok.length}`);
  console.log(`[${platform}] plain ratios: ${r.plain.map(pct).join(' ')}`);
  console.log(`[${platform}] base  ratios: ${r.base.map(pct).join(' ')}`);
  console.log(`[${platform}] PATCHES: method=${d.method} median=${pct(d.medianRatio)} threshold=<${pct(PATCH_SHIP_BELOW)} -> ${d.ship ? 'SHIP in MVP' : 'full bundles only'}`);
}
const s = readSigning(readFileSync(signingCsv, 'utf8'));
console.log(
  `SIGNING: bouncycastle_dex=${s.bcDexBytes} B (limit <${BC_DEX_LIMIT_BYTES}) ed25519_median=${s.ed25519MedianMs} ms (limit <${ED25519_VERIFY_LIMIT_MS}) p256_median=${s.p256MedianMs} ms -> ${decideSigning(s.bcDexBytes, s.ed25519MedianMs)}`,
);
