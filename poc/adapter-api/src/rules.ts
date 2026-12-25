import { PLATFORMS, ROLES, type ArtifactSet, type ReleaseRequest } from './types.ts';

const SEGMENT = /^[A-Za-z0-9._-]+$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** Relative path of safe segments joined by '/': no '', '.', '..', absolute paths or backslashes. */
export function isSafePath(p: string): boolean {
  if (typeof p !== 'string' || p.length === 0 || p.length > 512) return false;
  return p.split('/').every((s) => SEGMENT.test(s) && s !== '.' && s !== '..');
}

interface SetShape {
  platform: string;
  runtimeId: string;
  files: { role: string; path: string; sha256: string; size: number }[];
}

/** The rules every release must meet, shared by the CLI core and the backend. [] means valid. */
export function checkArtifactSet(set: SetShape): string[] {
  const errs: string[] = [];
  if (!(PLATFORMS as readonly string[]).includes(set.platform)) {
    errs.push(`platform must be one of ${PLATFORMS.join('|')}, got ${JSON.stringify(set.platform)}`);
  }
  if (typeof set.runtimeId !== 'string' || set.runtimeId.length === 0 || set.runtimeId.length > 256) {
    errs.push('runtimeId must be a non-empty string of at most 256 characters');
  }
  if (!Array.isArray(set.files)) return [...errs, 'files must be an array'];
  const launches = set.files.filter((f) => f.role === 'launch').length;
  if (launches !== 1) errs.push(`exactly one launch file required, got ${launches}`);
  const seen = new Set<string>();
  for (const f of set.files) {
    const at = JSON.stringify(f.path);
    if (!(ROLES as readonly string[]).includes(f.role)) errs.push(`${at}: role must be launch|asset`);
    if (!isSafePath(f.path)) errs.push(`${at}: unsafe path`);
    if (seen.has(f.path)) errs.push(`${at}: duplicate path`);
    seen.add(f.path);
    if (typeof f.sha256 !== 'string' || !SHA256.test(f.sha256)) errs.push(`${at}: sha256 must be 64 lowercase hex`);
    if (!Number.isSafeInteger(f.size) || f.size < 0) errs.push(`${at}: size must be a non-negative integer`);
  }
  return errs;
}

export function toReleaseRequest(set: ArtifactSet, adapterId: string): ReleaseRequest {
  return {
    adapterId,
    platform: set.platform,
    runtimeId: set.runtimeId,
    metadata: set.metadata,
    files: set.files.map(({ localPath: _localPath, ...f }) => f),
  };
}
