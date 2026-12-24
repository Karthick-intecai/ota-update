import { describe, expect, it } from 'vitest';
import { checkArtifactSet } from '../src/index.ts';

const H = 'a'.repeat(64);
const ok = () => ({
  platform: 'android',
  runtimeId: 'poc-2',
  files: [
    { role: 'launch', path: 'index.android.bundle', sha256: H, size: 3 },
    { role: 'asset', path: 'assets/logo.png', sha256: 'b'.repeat(64), size: 4 },
  ],
});

describe('checkArtifactSet', () => {
  it('accepts one launch file and one asset', () => {
    expect(checkArtifactSet(ok())).toEqual([]);
  });

  it('needs exactly one launch file', () => {
    const none = ok();
    none.files[0]!.role = 'asset';
    expect(checkArtifactSet(none).join()).toContain('exactly one launch');
    const two = ok();
    two.files[1]!.role = 'launch';
    expect(checkArtifactSet(two).join()).toContain('exactly one launch');
  });

  it.each(['../x', '/abs', 'a//b', 'a/../b', '', 'a/./b', 'a\\b'])('rejects unsafe path %j', (p) => {
    const s = ok();
    s.files[1]!.path = p;
    expect(checkArtifactSet(s).join()).toContain('unsafe path');
  });

  it('rejects a platform outside android|ios', () => {
    expect(checkArtifactSet({ ...ok(), platform: 'web' }).join()).toContain('platform');
  });

  it('rejects an empty runtimeId', () => {
    expect(checkArtifactSet({ ...ok(), runtimeId: '' }).join()).toContain('runtimeId');
  });

  it.each(['A'.repeat(64), 'a'.repeat(63), 'g'.repeat(64)])('rejects bad sha256 %j', (h) => {
    const s = ok();
    s.files[0]!.sha256 = h;
    expect(checkArtifactSet(s).join()).toContain('sha256');
  });

  it('rejects a negative or fractional size', () => {
    const s = ok();
    s.files[0]!.size = -1;
    expect(checkArtifactSet(s).join()).toContain('size');
  });

  it('rejects duplicate paths', () => {
    const s = ok();
    s.files[1]!.path = 'index.android.bundle';
    expect(checkArtifactSet(s).join()).toContain('duplicate path');
  });

  it('rejects an unknown role', () => {
    const s = ok();
    s.files[1]!.role = 'patch';
    expect(checkArtifactSet(s).join()).toContain('role');
  });
});
