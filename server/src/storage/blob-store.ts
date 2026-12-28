import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  NotFound,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Config } from '../config';

/** Where a verified, content-addressed file lives (only the server writes here). */
export const blobKey = (orgId: string, sha256: string) => `server/orgs/${orgId}/blobs/${sha256}`;
/** Where a client uploads a draft's file through a presigned link; checked at commit. */
export const stagingKey = (orgId: string, releaseId: string, sha256: string) =>
  `server/orgs/${orgId}/uploads/${releaseId}/${sha256}`;
export const stagingPrefix = (orgId: string, releaseId: string) =>
  `server/orgs/${orgId}/uploads/${releaseId}/`;
/** A server-only copy of a staged file, hashed at commit: no upload link can change it. */
export const verifyKey = (orgId: string, releaseId: string, sha256: string) =>
  `server/orgs/${orgId}/verify/${releaseId}/${sha256}`;
export const verifyPrefix = (orgId: string, releaseId: string) =>
  `server/orgs/${orgId}/verify/${releaseId}/`;
export const patchKey = (orgId: string, fromSha: string, toSha: string) =>
  `server/orgs/${orgId}/patches/${fromSha}-${toSha}`;

const isMissing = (err: unknown) =>
  err instanceof NoSuchKey ||
  err instanceof NotFound ||
  (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404;

/** Release files in S3-compatible storage (SeaweedFS locally). Keys come from the helpers above. */
export class BlobStore {
  private readonly client: S3Client;
  /** Signs upload links for the address clients reach (`publicEndpoint`); never sends requests. */
  private readonly presigner: S3Client;
  private readonly bucket: string;

  constructor(s3: Config['s3']) {
    this.bucket = s3.bucket;
    this.client = BlobStore.clientFor(s3, s3.endpoint);
    this.presigner =
      s3.publicEndpoint === s3.endpoint ? this.client : BlobStore.clientFor(s3, s3.publicEndpoint);
  }

  private static clientFor(s3: Config['s3'], endpoint: string): S3Client {
    return new S3Client({
      endpoint,
      region: s3.region,
      forcePathStyle: s3.forcePathStyle,
      // Otherwise presigned PUTs carry a checksum of the empty body and storage refuses uploads.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: { accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey },
    });
  }

  /** A PUT link for `key`, valid `ttlSeconds`, with Content-Length signed. */
  presignPut(key: string, contentLength: number, ttlSeconds = 900): Promise<string> {
    return getSignedUrl(
      this.presigner,
      new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentLength: contentLength }),
      { expiresIn: ttlSeconds, signableHeaders: new Set(['content-length']) },
    );
  }

  /** Resolves when the bucket answers; rejects otherwise, or after `timeoutMs` (readiness). */
  async ping(timeoutMs: number): Promise<void> {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }), {
      abortSignal: AbortSignal.timeout(timeoutMs),
    });
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch (err) {
      if (isMissing(err)) return false;
      throw err;
    }
  }

  /** SHA-256 (hex) and size of the stored bytes, streamed; null when the key is absent. */
  async hashAndSize(key: string): Promise<{ sha256: string; size: number } | null> {
    let body: Readable;
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      body = res.Body as Readable;
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of body) {
      const buf = chunk as Buffer;
      hash.update(buf);
      size += buf.length;
    }
    return { sha256: hash.digest('hex'), size };
  }

  async copy(from: string, to: string): Promise<void> {
    await this.client.send(
      new CopyObjectCommand({ Bucket: this.bucket, Key: to, CopySource: `${this.bucket}/${from}` }),
    );
  }

  /** The stored bytes as a stream, with their size; null when the key is absent. */
  async stream(key: string): Promise<{ body: Readable; size: number } | null> {
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return { body: res.Body as Readable, size: Number(res.ContentLength ?? 0) };
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
  }

  async put(key: string, body: Buffer): Promise<void> {
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body }));
  }

  async get(key: string): Promise<Buffer> {
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await res.Body!.transformToByteArray());
  }

  async delete(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 1000) {
      const batch = keys.slice(i, i + 1000);
      if (batch.length === 0) continue;
      await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
        }),
      );
    }
  }

  /** Deletes every key under `prefix`; returns how many. */
  async deletePrefix(prefix: string): Promise<number> {
    let count = 0;
    let token: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }),
      );
      const keys = (page.Contents ?? []).map((o) => o.Key!).filter(Boolean);
      await this.delete(keys);
      count += keys.length;
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return count;
  }
}
