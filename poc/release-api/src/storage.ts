import { createHash } from 'node:crypto';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Config } from './config.ts';

export class HashMismatch extends Error {}

const SHA256 = /^[0-9a-f]{64}$/;

function key(sha256: string): string {
  if (!SHA256.test(sha256)) throw new Error(`not a sha256: ${JSON.stringify(sha256)}`);
  return `blobs/${sha256}`;
}

/** Content-addressed blobs in the S3 bucket, at blobs/<sha256>. */
export class Blobs {
  private readonly s3: S3Client;
  private readonly bucket: string;

  constructor(cfg: Config['s3']) {
    this.bucket = cfg.bucket;
    this.s3 = new S3Client({
      endpoint: cfg.endpoint,
      region: 'us-east-1',
      forcePathStyle: true,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    });
  }

  async has(sha256: string): Promise<boolean> {
    return (await this.size(sha256)) !== null;
  }

  /** Stored size in bytes, or null when there is no such blob. */
  async size(sha256: string): Promise<number | null> {
    try {
      const r = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key(sha256) }));
      return r.ContentLength ?? null;
    } catch (err) {
      const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (e.name === 'NotFound' || e.$metadata?.httpStatusCode === 404) return null;
      throw err;
    }
  }

  async put(sha256: string, bytes: Buffer): Promise<void> {
    const k = key(sha256);
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (actual !== sha256) throw new HashMismatch(`sha256 mismatch: url says ${sha256}, bytes are ${actual}`);
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: k, Body: bytes }));
  }

  /** Reads a blob, optionally from a byte offset. `total` is always the full size. */
  async get(sha256: string, range?: { start: number }): Promise<{ body: Buffer; total: number }> {
    const r = await this.s3.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key(sha256),
        ...(range ? { Range: `bytes=${range.start}-` } : {}),
      }),
    );
    const body = Buffer.from(await r.Body!.transformToByteArray());
    const total = r.ContentRange ? Number(r.ContentRange.split('/')[1]) : body.length;
    return { body, total };
  }
}
