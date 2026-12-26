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

const asset = z.object({
  hash: z.string(),
  key: z.string(),
  contentType: z.string(),
  fileExtension: z.string().optional(),
  url: z.string(),
});
type Asset = z.infer<typeof asset>;

/** The Expo protocol v1 manifest (the multipart `manifest` part body). */
const manifest = z.object({
  id: z.string(),
  createdAt: z.string(),
  runtimeVersion: z.string(),
  launchAsset: asset,
  assets: z.array(asset),
  metadata: z.record(z.string(), z.unknown()),
  extra: z.record(z.string(), z.unknown()),
});

const directive = z.object({
  type: z.string(),
  parameters: z.object({ commitTime: z.string() }),
});

const b64url = (hex: string) => Buffer.from(hex, 'hex').toString('base64url');

/** The asset entry this file must have, as a comparable string. */
const expected = (d: DraftFacts, f: DraftFile) =>
  JSON.stringify([b64url(f.sha256), f.sha256, f.contentType, assetUrl(d, f.sha256)]);
const actual = (a: Asset) => JSON.stringify([a.hash, a.key, a.contentType, a.url]);

function sameMultiset(a: string[], b: string[]): boolean {
  return a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
}

export const expoUpdatesV1: ProtocolChecker = {
  protocol: 'expo-updates-v1',
  algorithm: 'rsa-v1_5-sha256',

  verify: (pem, bytes, sig) => verifySignature('rsa-v1_5-sha256', pem, bytes, sig),

  checkDescription(bytes, d): Mismatch[] {
    const parsed = parseJson(bytes, manifest);
    if (!parsed.ok) return parsed.mismatches;
    const m = parsed.value;
    const out = new Mismatches();
    out.expect(m.id.toLowerCase() === d.releaseId.toLowerCase(), 'id', 'is not the release id');
    out.expect(sameInstant(m.createdAt, d.createdAt), 'createdAt', 'is not the release time');
    out.expect(m.runtimeVersion === d.runtimeVersion, 'runtimeVersion', 'is not the draft runtime');
    const launch = d.files.find((f) => f.role === 'launch')!;
    out.expect(
      actual(m.launchAsset) === expected(d, launch),
      'launchAsset',
      'is not the launch file',
    );
    out.expect(
      sameMultiset(
        m.assets.map(actual),
        d.files.filter((f) => f.role === 'asset').map((f) => expected(d, f)),
      ),
      'assets',
      'do not list exactly the draft files (hash, key, content type, URL)',
    );
    return out.list;
  },

  checkRollback(bytes, d): Mismatch[] {
    const parsed = parseJson(bytes, directive);
    if (!parsed.ok) return parsed.mismatches;
    const out = new Mismatches();
    out.expect(parsed.value.type === 'rollBackToEmbedded', 'type', 'must be rollBackToEmbedded');
    out.expect(
      sameInstant(parsed.value.parameters.commitTime, commitTimeOf(d)),
      'commitTime',
      'must be the release time + 1 ms',
    );
    return out.list;
  },
};
