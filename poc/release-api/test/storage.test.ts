import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.ts';
import { HashMismatch, type Blobs } from '../src/storage.ts';
import { requireInfra, sha256 } from './helpers.ts';

let db: Db;
let blobs: Blobs;
beforeAll(async () => ({ db, blobs } = await requireInfra()));
afterAll(async () => db?.close());

describe('blob storage', () => {
  it('round-trips bytes by hash', async () => {
    const b = randomBytes(300);
    await blobs.put(sha256(b), b);
    expect(await blobs.has(sha256(b))).toBe(true);
    const got = await blobs.get(sha256(b));
    expect(got.total).toBe(300);
    expect(Buffer.compare(got.body, b)).toBe(0);
  });

  it('serves a range from an offset', async () => {
    const b = randomBytes(50);
    await blobs.put(sha256(b), b);
    const got = await blobs.get(sha256(b), { start: 3 });
    expect(got.total).toBe(50);
    expect(Buffer.compare(got.body, b.subarray(3))).toBe(0);
  });

  it('refuses bytes that do not match the hash and stores nothing', async () => {
    const b = randomBytes(10);
    const claimed = sha256(randomBytes(10));
    await expect(blobs.put(claimed, b)).rejects.toBeInstanceOf(HashMismatch);
    expect(await blobs.has(claimed)).toBe(false);
  });

  it('has() is false for an unknown hash', async () => {
    expect(await blobs.has(sha256(randomBytes(8)))).toBe(false);
  });
});
