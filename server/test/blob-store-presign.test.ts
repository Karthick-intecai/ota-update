import { describe, expect, test } from 'vitest';
import { BlobStore } from '../src/storage/blob-store';

const s3 = {
  endpoint: 'http://s3:8333',
  publicEndpoint: 'http://s3.ota.localhost:8080',
  bucket: 'ota-artifacts',
  accessKeyId: 'k',
  secretAccessKey: 's',
  region: 'us-east-1',
  forcePathStyle: true,
};

describe('BlobStore presigned uploads', () => {
  test('are signed for the public endpoint, not the internal one', async () => {
    const url = new URL(await new BlobStore(s3).presignPut('server/x', 10));
    expect(url.origin).toBe('http://s3.ota.localhost:8080');
    expect(url.pathname).toBe('/ota-artifacts/server/x');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toContain('host');
  });

  test('use the internal endpoint when no public one differs', async () => {
    const url = new URL(
      await new BlobStore({ ...s3, publicEndpoint: s3.endpoint }).presignPut('server/x', 10),
    );
    expect(url.origin).toBe('http://s3:8333');
  });
});
