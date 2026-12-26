import { z } from 'zod';
import {
  assetUrl,
  commitTimeOf,
  Mismatches,
  parseJson,
  sameInstant,
  verifySignature,
} from './common';
import type { DraftFacts, DraftFile, Mismatch, ProtocolChecker } from './types';

const file = z.object({
  path: z.string(),
  sha256: z.string(),
  size: z.number().int(),
  url: z.string(),
});
type File = z.infer<typeof file>;

/** POC 2's engine payload plus `sequence` and per-file `url` (spec §6.8.1). */
const payload = z.object({
  id: z.string(),
  createdAt: z.string(),
  runtimeVersion: z.string(),
  platform: z.string(),
  sequence: z.number().int(),
  launchAsset: file,
  assets: z.array(file),
});

const rollback = z.object({
  type: z.string(),
  id: z.string(),
  sequence: z.number().int(),
  commitTime: z.string(),
  runtimeVersion: z.string(),
  platform: z.string(),
});

const expected = (d: DraftFacts, f: DraftFile) =>
  JSON.stringify([f.path, f.sha256, f.size, assetUrl(d, f.sha256)]);
const actual = (f: File) => JSON.stringify([f.path, f.sha256, f.size, f.url]);

export const nativeV1: ProtocolChecker = {
  protocol: 'native-v1',
  algorithm: 'ed25519',

  verify: (pem, bytes, sig) => verifySignature('ed25519', pem, bytes, sig),

  checkDescription(bytes, d): Mismatch[] {
    const parsed = parseJson(bytes, payload);
    if (!parsed.ok) return parsed.mismatches;
    const p = parsed.value;
    const out = new Mismatches();
    out.expect(p.id.toLowerCase() === d.releaseId.toLowerCase(), 'id', 'is not the release id');
    out.expect(sameInstant(p.createdAt, d.createdAt), 'createdAt', 'is not the release time');
    out.expect(p.runtimeVersion === d.runtimeVersion, 'runtimeVersion', 'is not the draft runtime');
    out.expect(p.platform === d.platform, 'platform', 'is not the draft platform');
    out.expect(p.sequence === d.sequence, 'sequence', 'is not the allocated sequence');
    const launch = d.files.find((f) => f.role === 'launch')!;
    out.expect(
      actual(p.launchAsset) === expected(d, launch),
      'launchAsset',
      'is not the launch file',
    );
    const want = d.files
      .filter((f) => f.role === 'asset')
      .map((f) => expected(d, f))
      .sort();
    const got = p.assets.map(actual).sort();
    out.expect(
      want.length === got.length && want.join('\n') === got.join('\n'),
      'assets',
      'do not list exactly the draft files (path, hash, size, URL)',
    );
    return out.list;
  },

  checkRollback(bytes, d): Mismatch[] {
    const parsed = parseJson(bytes, rollback);
    if (!parsed.ok) return parsed.mismatches;
    const r = parsed.value;
    const out = new Mismatches();
    out.expect(r.type === 'rollBackToEmbedded', 'type', 'must be rollBackToEmbedded');
    out.expect(r.id.toLowerCase() === d.releaseId.toLowerCase(), 'id', 'is not the release id');
    out.expect(r.sequence === d.sequence + 1, 'sequence', 'must be the release sequence + 1');
    out.expect(
      sameInstant(r.commitTime, commitTimeOf(d)),
      'commitTime',
      'must be the release time + 1 ms',
    );
    out.expect(r.runtimeVersion === d.runtimeVersion, 'runtimeVersion', 'is not the draft runtime');
    out.expect(r.platform === d.platform, 'platform', 'is not the draft platform');
    return out.list;
  },
};
