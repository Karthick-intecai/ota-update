import { describe, expect, it } from 'vitest';
import { readPairs, readSigning } from '../src/csv.ts';

const PATCHES = `pair,platform,full_raw,full_gzip,full_brotli,plain_patch,plain_patch_brotli,base_patch,base_patch_brotli,plain_make_ms,plain_apply_ms,base_make_ms,base_apply_ms,assets_changed,assets_changed_bytes,ok
a->b,android,100,50,40,20,20,8,8,1,1,1,1,0,0,true
b->c,android,100,50,40,30,30,12,12,1,1,1,1,0,0,false
b->c,ios,100,50,40,30,30,12,12,1,1,1,1,0,0,true
`;

const SIGNING = `metric,variant,value,unit,method
dex_org.bouncycastle,A,36314,bytes,x
dex_org.bouncycastle,B,0,bytes,x
verify_median_us,ed25519-bc,3189,us,run=1
verify_p95_us,ed25519-bc,4144,us,same
verify_median_us,p256,304,us,run=1
verify_median_us,ed25519-bc,3333,us,run=2
verify_median_us,ed25519-bc,3271,us,run=3
`;

describe('readPairs', () => {
  it('leaves out pairs that cross a native boundary (eligible=false) instead of counting them as failed', () => {
    const csv = `pair,platform,full_brotli,plain_patch,base_patch,ok,eligible
a->b,android,40,20,8,true,true
b->c,android,40,30,,false,false
`;
    expect(readPairs(csv, 'android').map((r) => r.pair)).toEqual(['a->b']);
  });

  it('keeps only the requested platform and carries ok', () => {
    const rows = readPairs(PATCHES, 'android');
    expect(rows).toEqual([
      { pair: 'a->b', ok: true, fullBrotli: 40, plainPatch: 20, basePatch: 8 },
      { pair: 'b->c', ok: false, fullBrotli: 40, plainPatch: 30, basePatch: 12 },
    ]);
  });
});

describe('readSigning', () => {
  it('takes variant A BouncyCastle dex and the median of Ed25519 per-run medians in ms', () => {
    expect(readSigning(SIGNING)).toEqual({ bcDexBytes: 36314, ed25519MedianMs: 3.271, p256MedianMs: 0.304 });
  });
});
