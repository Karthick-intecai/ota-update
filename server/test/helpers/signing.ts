import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import type { DraftFacts } from '../../src/releases/protocols/types';

export interface TestKey {
  publicKeyPem: string;
  /** Base64 signature over `bytes`, as the customer's CLI would make it. */
  sign(bytes: Buffer): string;
}

export function makeEd25519(): TestKey {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    sign: (bytes) => sign(null, bytes, privateKey).toString('base64'),
  };
}

export function makeRsa(): TestKey {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    sign: (bytes) => sign('sha256', bytes, privateKey).toString('base64'),
  };
}

const b64url = (hex: string) => Buffer.from(hex, 'hex').toString('base64url');
const json = (v: unknown) => Buffer.from(JSON.stringify(v));
const commitTime = (d: DraftFacts) => new Date(d.createdAt.getTime() + 1).toISOString();
const url = (d: DraftFacts, sha: string) => `${d.assetBaseUrl}/${sha}`;

/** An Expo protocol v1 manifest for the draft (spec §6.8.1); `overrides` replace top-level keys. */
export function expoDescription(d: DraftFacts, overrides: Record<string, unknown> = {}): Buffer {
  const asset = (f: DraftFacts['files'][number]) => ({
    hash: b64url(f.sha256),
    key: f.sha256,
    contentType: f.contentType,
    fileExtension: f.path.includes('.') ? `.${f.path.split('.').pop()}` : undefined,
    url: url(d, f.sha256),
  });
  const launch = d.files.find((f) => f.role === 'launch')!;
  return json({
    id: d.releaseId,
    createdAt: d.createdAt.toISOString(),
    runtimeVersion: d.runtimeVersion,
    launchAsset: asset(launch),
    assets: d.files.filter((f) => f.role === 'asset').map(asset),
    metadata: {},
    extra: {},
    ...overrides,
  });
}

export function expoRollback(d: DraftFacts, overrides: Record<string, unknown> = {}): Buffer {
  return json({
    type: 'rollBackToEmbedded',
    parameters: { commitTime: commitTime(d), ...overrides },
  });
}

/** A native-v1 payload for the draft (spec §6.8.1); `overrides` replace top-level keys. */
export function nativeDescription(d: DraftFacts, overrides: Record<string, unknown> = {}): Buffer {
  const file = (f: DraftFacts['files'][number]) => ({
    path: f.path,
    sha256: f.sha256,
    size: f.size,
    url: url(d, f.sha256),
  });
  const launch = d.files.find((f) => f.role === 'launch')!;
  return json({
    id: d.releaseId,
    createdAt: d.createdAt.toISOString(),
    runtimeVersion: d.runtimeVersion,
    platform: d.platform,
    sequence: d.sequence,
    launchAsset: file(launch),
    assets: d.files.filter((f) => f.role === 'asset').map(file),
    ...overrides,
  });
}

export function nativeRollback(d: DraftFacts, overrides: Record<string, unknown> = {}): Buffer {
  return json({
    type: 'rollBackToEmbedded',
    id: d.releaseId,
    sequence: d.sequence + 1,
    commitTime: commitTime(d),
    runtimeVersion: d.runtimeVersion,
    platform: d.platform,
    ...overrides,
  });
}

export const sha256Hex = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
