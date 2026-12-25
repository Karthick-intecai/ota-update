import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertConformant,
  contentTypeFor,
  describeFile,
  toReleaseRequest,
  type AdapterContext,
  type ArtifactSet,
  type FrameworkAdapter,
} from '../src/index.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'adapter-api-'));
const hello = path.join(dir, 'hello.txt');
writeFileSync(hello, 'hello');
const ctx: AdapterContext = { projectDir: dir, options: {}, log: () => {} };

function fake(build: () => Promise<ArtifactSet>, apiVersion = 1): FrameworkAdapter {
  return {
    descriptor: { id: 'fake', apiVersion },
    resolveRuntimeId: async () => 'rt-1',
    build,
  };
}

describe('describeFile', () => {
  it('hashes and sizes a file', async () => {
    const f = await describeFile(hello, 'hello.txt', 'launch');
    expect(f.sha256).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
    expect(f.size).toBe(5);
    expect(f.role).toBe('launch');
    expect(f.localPath).toBe(hello);
  });
});

describe('contentTypeFor', () => {
  it('maps known extensions and falls back', () => {
    expect(contentTypeFor('a.hbc')).toBe('application/javascript');
    expect(contentTypeFor('x.html')).toBe('text/html');
    expect(contentTypeFor('assets/logo.PNG')).toBe('image/png');
    expect(contentTypeFor('noext')).toBe('application/octet-stream');
  });
});

describe('toReleaseRequest', () => {
  it('drops localPath and adds adapterId', async () => {
    const f = await describeFile(hello, 'hello.txt', 'launch');
    const r = toReleaseRequest({ platform: 'ios', runtimeId: 'rt', files: [f], metadata: { a: 1 } }, 'fake');
    expect(r.adapterId).toBe('fake');
    expect(r.files[0]).not.toHaveProperty('localPath');
    expect(r.metadata).toEqual({ a: 1 });
  });
});

describe('assertConformant', () => {
  it('passes a valid adapter and returns its set', async () => {
    const f = await describeFile(hello, 'hello.txt', 'launch');
    const set = await assertConformant(
      fake(async () => ({ platform: 'android', runtimeId: 'rt-1', files: [f], metadata: {} })),
      ctx,
      'android',
    );
    expect(set.files).toHaveLength(1);
  });

  it('fails an adapter whose set has two launch files', async () => {
    const f = await describeFile(hello, 'hello.txt', 'launch');
    const g = { ...f, path: 'other.txt' };
    await expect(
      assertConformant(
        fake(async () => ({ platform: 'android', runtimeId: 'rt-1', files: [f, g], metadata: {} })),
        ctx,
        'android',
      ),
    ).rejects.toThrow('exactly one launch');
  });

  it('fails when a file does not match its sha256', async () => {
    const f = await describeFile(hello, 'hello.txt', 'launch');
    const wrong = { ...f, sha256: createHash('sha256').update('other').digest('hex') };
    await expect(
      assertConformant(
        fake(async () => ({ platform: 'android', runtimeId: 'rt-1', files: [wrong], metadata: {} })),
        ctx,
        'android',
      ),
    ).rejects.toThrow('sha256 mismatch');
  });

  it('fails when the set platform or runtime disagrees with the request', async () => {
    const f = await describeFile(hello, 'hello.txt', 'launch');
    await expect(
      assertConformant(
        fake(async () => ({ platform: 'ios', runtimeId: 'rt-2', files: [f], metadata: {} })),
        ctx,
        'android',
      ),
    ).rejects.toThrow(/platform.*runtimeId|runtimeId.*platform/s);
  });

  it('fails an adapter on another api version', async () => {
    const f = await describeFile(hello, 'hello.txt', 'launch');
    await expect(
      assertConformant(
        fake(async () => ({ platform: 'android', runtimeId: 'rt-1', files: [f], metadata: {} }), 2),
        ctx,
        'android',
      ),
    ).rejects.toThrow('api v2');
  });
});
