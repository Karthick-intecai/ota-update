import { describe, expect, test } from 'vitest';
import { RateLimiter } from '../src/delivery/rate-limit';

describe('RateLimiter', () => {
  test('allows limit calls per window then refuses with retryAfterSec ≥ 1', () => {
    let now = 1_000_000;
    const limiter = new RateLimiter(3, 60_000, () => now);
    for (let i = 0; i < 3; i++) expect(limiter.take('k')).toEqual({ ok: true });
    now += 30_000;
    const refused = limiter.take('k');
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.retryAfterSec).toBe(30);
  });

  test('keys are independent', () => {
    const limiter = new RateLimiter(1, 60_000, () => 0);
    expect(limiter.take('a').ok).toBe(true);
    expect(limiter.take('b').ok).toBe(true);
    expect(limiter.take('a').ok).toBe(false);
  });

  test('a new window allows again', () => {
    let now = 0;
    const limiter = new RateLimiter(1, 60_000, () => now);
    limiter.take('k');
    expect(limiter.take('k').ok).toBe(false);
    now = 60_000;
    expect(limiter.take('k').ok).toBe(true);
  });

  test('expired keys are evicted', () => {
    let now = 0;
    const limiter = new RateLimiter(5, 60_000, () => now);
    for (let i = 0; i < 1000; i++) limiter.take(`k${i}`);
    expect(limiter.size).toBe(1000);
    now = 120_000;
    limiter.take('fresh');
    expect(limiter.size).toBe(1);
  });
});
