import { describe, expect, it } from 'vitest';
import { decidePatches, decideSigning, median, ratios, type PairRow } from '../src/stats.ts';

const row = (pair: string, fullBrotli: number, plainPatch: number, basePatch: number, ok = true): PairRow => ({
  pair,
  ok,
  fullBrotli,
  plainPatch,
  basePatch,
});

describe('median', () => {
  it('takes the middle value of an odd count', () => expect(median([3, 1, 2])).toBe(2));
  it('averages the two middle values of an even count', () => expect(median([4, 1, 3, 2])).toBe(2.5));
  it('throws on no values', () => expect(() => median([])).toThrow());
});

describe('ratios', () => {
  it('divides each patch by the brotli full bundle and drops failed pairs', () => {
    const r = ratios([row('a', 100, 10, 5), row('b', 200, 50, 20, false), row('c', 50, 25, 10)]);
    expect(r).toEqual({ plain: [0.1, 0.5], base: [0.05, 0.2] });
  });
});

describe('decidePatches', () => {
  it('picks the method with the lower median and ships under 0.30', () => {
    const rows = [row('a', 100, 10, 5), row('b', 100, 20, 10), row('c', 100, 30, 20)];
    expect(decidePatches(rows)).toEqual({ method: 'base', medianRatio: 0.1, ship: true });
  });
  it('does not ship at exactly 0.30', () => {
    const rows = [row('a', 100, 30, 40), row('b', 100, 30, 40), row('c', 100, 30, 40)];
    expect(decidePatches(rows)).toEqual({ method: 'plain', medianRatio: 0.3, ship: false });
  });
  it('counts a pair whose patch is bigger than the full bundle', () => {
    const rows = [row('a', 100, 20, 99), row('b', 100, 140, 99), row('c', 100, 25, 99)];
    expect(decidePatches(rows).medianRatio).toBe(0.25);
  });
  it('breaks a tie in favour of plain', () => {
    expect(decidePatches([row('a', 100, 10, 10)]).method).toBe('plain');
  });
});

describe('decideSigning', () => {
  it('keeps Ed25519 when both limits are met', () => expect(decideSigning(299_999, 19.9)).toBe('ed25519'));
  it('picks P-256 at 300 KB of BouncyCastle', () => expect(decideSigning(300_000, 1)).toBe('p256'));
  it('picks P-256 at a 20 ms verify', () => expect(decideSigning(10_000, 20)).toBe('p256'));
});
