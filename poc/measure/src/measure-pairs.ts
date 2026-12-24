// CLI: node src/measure-pairs.ts <hbcDir> <out.csv> [platform]
// Reads <hbcDir>/tags.txt (oldest first) and <tag>.hbc / <tag>.base.hbc / <tag>.assets.tsv; appends one CSV row per pair.
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changedAssets, measurePair } from './pair.ts';

export const HEADER =
  'pair,platform,full_raw,full_gzip,full_brotli,plain_patch,plain_patch_brotli,base_patch,base_patch_brotli,' +
  'plain_make_ms,plain_apply_ms,base_make_ms,base_apply_ms,assets_changed,assets_changed_bytes,ok,eligible,note';

const [hbcDir, out, platform = 'android'] = process.argv.slice(2);
if (!hbcDir || !out) {
  console.error('usage: measure-pairs.ts <hbcDir> <out.csv> [platform]');
  process.exit(2);
}
const tags = readFileSync(join(hbcDir, 'tags.txt'), 'utf8').split('\n').filter(Boolean);
if (!existsSync(out)) writeFileSync(out, `${HEADER}\n`);
for (let i = 1; i < tags.length; i++) {
  const [a, b] = [tags[i - 1]!, tags[i]!];
  const work = mkdtempSync(join(tmpdir(), 'poc3-'));
  // <b>.boundary (written by bundle-tags.sh) marks a pair across a Hermes bytecode version change: no base patch.
  const boundary = join(hbcDir, `${b}.boundary`);
  const eligible = !existsSync(boundary);
  const note = eligible ? '' : readFileSync(boundary, 'utf8').trim().replaceAll(',', ';');
  const bBase = eligible ? join(hbcDir, `${b}.base.hbc`) : join(hbcDir, `${b}.hbc`);
  const m = await measurePair(join(hbcDir, `${a}.hbc`), join(hbcDir, `${b}.hbc`), bBase, work);
  const at = join(hbcDir, `${a}.assets.tsv`);
  const bt = join(hbcDir, `${b}.assets.tsv`);
  const assets = existsSync(at) && existsSync(bt) ? changedAssets(at, bt) : { count: -1, bytes: -1 };
  const row = [
    `${a}->${b}`, platform, m.fullRaw, m.fullGzip, m.fullBrotli, m.plainPatch, m.plainPatchBrotli,
    eligible ? m.basePatch : '',
    eligible ? m.basePatchBrotli : '', m.plainMakeMs, m.plainApplyMs, eligible ? m.baseMakeMs : '',
    eligible ? m.baseApplyMs : '', assets.count, assets.bytes, m.ok, eligible, note,
  ].join(',');
  appendFileSync(out, `${row}\n`);
  console.log(row);
}
