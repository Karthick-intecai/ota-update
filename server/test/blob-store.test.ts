import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, describe, expect, test } from 'vitest';
import { loadConfig } from '../src/config';
import { BlobStore, blobKey, patchKey, stagingKey } from '../src/storage/blob-store';
import { testEnv } from './helpers/env';

const store = new BlobStore(loadConfig(testEnv()).s3);
const org = randomUUID();
const prefix = `server/orgs/${org}/`;
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

afterAll(async () => {
  await store.deletePrefix(prefix);
});

describe('keys', () => {
  test('are namespaced per organization', () => {
    expect(blobKey(org, 'ab')).toBe(`server/orgs/${org}/blobs/ab`);
    expect(stagingKey(org, 'r1', 'ab')).toBe(`server/orgs/${org}/uploads/r1/ab`);
    expect(patchKey(org, 'aa', 'bb')).toBe(`server/orgs/${org}/patches/aa-bb`);
  });
});

describe('BlobStore (SeaweedFS)', () => {
  test('presigned PUT uploads bytes that hashAndSize reads back', async () => {
    const body = randomBytes(1000);
    const key = stagingKey(org, 'r1', sha(body));
    const url = await store.presignPut(key, body.length);
    const res = await fetch(url, {
      method: 'PUT',
      body,
      headers: { 'content-length': String(body.length) },
    });
    expect(res.status).toBe(200);
    expect(await store.hashAndSize(key)).toEqual({ sha256: sha(body), size: 1000 });
  });

  test('a presigned PUT with a larger body than signed is refused', async () => {
    const body = randomBytes(2000);
    const url = await store.presignPut(stagingKey(org, 'r2', 'x'), 1000);
    const res = await fetch(url, { method: 'PUT', body });
    expect(res.ok).toBe(false);
  });

  test('hashAndSize of a missing key is null and exists is false', async () => {
    expect(await store.hashAndSize(blobKey(org, 'missing'))).toBeNull();
    expect(await store.exists(blobKey(org, 'missing'))).toBe(false);
  });

  test('copy then get returns identical bytes', async () => {
    const body = randomBytes(500);
    await store.put(stagingKey(org, 'r3', 'c'), body);
    await store.copy(stagingKey(org, 'r3', 'c'), blobKey(org, 'c'));
    expect((await store.get(blobKey(org, 'c'))).equals(body)).toBe(true);
    expect(await store.exists(blobKey(org, 'c'))).toBe(true);
  });

  test('deletePrefix removes only keys under it', async () => {
    await store.put(stagingKey(org, 'r4', 'a'), Buffer.from('a'));
    await store.put(stagingKey(org, 'r4', 'b'), Buffer.from('b'));
    await store.put(stagingKey(org, 'r5', 'a'), Buffer.from('a'));
    expect(await store.deletePrefix(`server/orgs/${org}/uploads/r4/`)).toBe(2);
    expect(await store.exists(stagingKey(org, 'r4', 'a'))).toBe(false);
    expect(await store.exists(stagingKey(org, 'r5', 'a'))).toBe(true);
  });

  test('stream returns the bytes and size; null for a missing key', async () => {
    const key = `test/stream/${randomUUID()}`;
    const bytes = randomBytes(70_000);
    await store.put(key, bytes);
    const got = await store.stream(key);
    expect(got!.size).toBe(bytes.length);
    const chunks: Buffer[] = [];
    for await (const c of got!.body) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).equals(bytes)).toBe(true);
    expect(await store.stream(`test/stream/${randomUUID()}`)).toBeNull();
  });
});
