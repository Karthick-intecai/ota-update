import { createHash, randomUUID } from 'node:crypto';
import type { ReleaseRequest } from '@ota/poc-adapter-api';
import { loadConfig, type Config } from '../src/config.ts';
import { Db } from '../src/db.ts';
import { Blobs } from '../src/storage.ts';

export const START_INFRA = 'start infra: docker compose -f infra/docker-compose.yml up -d --wait';

export function testConfig(): Config {
  return loadConfig(process.env);
}

/** Connects to the shared Postgres + SeaweedFS, or fails with how to start them. Never skips. */
export async function requireInfra(): Promise<{ db: Db; blobs: Blobs; config: Config }> {
  const config = testConfig();
  let db: Db;
  try {
    db = await Db.connect(config.databaseUrl);
  } catch (err) {
    throw new Error(`${START_INFRA} (Postgres: ${(err as Error).message})`, { cause: err });
  }
  const blobs = new Blobs(config.s3);
  try {
    await blobs.has('0'.repeat(64));
  } catch (err) {
    await db.close();
    throw new Error(`${START_INFRA} (SeaweedFS: ${(err as Error).message})`, { cause: err });
  }
  return { db, blobs, config };
}

/** A unique app id per test, so tests never see each other's rows. */
export function freshApp(): string {
  return `t-${randomUUID().slice(0, 8)}`;
}

export const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

/** Uploads bytes and returns the file entry for a ReleaseRequest. */
export async function putBlob(
  blobs: Blobs,
  bytes: Buffer | string,
  path: string,
  role: 'launch' | 'asset',
  contentType = 'application/octet-stream',
): Promise<ReleaseRequest['files'][number]> {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const h = sha256(buf);
  await blobs.put(h, buf);
  return { role, path, sha256: h, size: buf.length, contentType };
}

/** A small valid release: one launch file (unique bytes) and one PNG asset. */
export async function sampleRelease(
  blobs: Blobs,
  over: Partial<ReleaseRequest> = {},
): Promise<ReleaseRequest> {
  const launch = await putBlob(blobs, `bundle ${randomUUID()}`, 'index.android.bundle', 'launch', 'application/javascript');
  const asset = await putBlob(blobs, Buffer.from(`\x89PNG ${randomUUID()}`), 'assets/logo.png', 'asset', 'image/png');
  return {
    adapterId: 'test',
    platform: 'android',
    runtimeId: 'poc-2',
    metadata: {},
    files: [launch, asset],
    ...over,
  };
}
