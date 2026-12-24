export type Platform = 'android' | 'ios';
export const PLATFORMS: readonly Platform[] = ['android', 'ios'];

export interface ManifestFile {
  path: string;
  sha256: string;
  size: number;
}

export interface Manifest {
  id: string;
  createdAt: string;
  runtimeVersion: string;
  platform: Platform;
  launchAsset: ManifestFile;
  assets: ManifestFile[];
}

/** An update for one platform as stored on disk: the exact manifest bytes plus its folder. */
export interface StoredUpdate {
  manifest: Manifest;
  manifestBytes: Buffer;
  dir: string;
}

export interface PocState {
  rollBackToEmbedded?: boolean;
  tamperSignature?: boolean;
  tamperFileHash?: boolean;
  truncateDownloads?: boolean;
  ignoreRange?: boolean;
  throttleBytesPerSec?: number;
  faultPoint?: string | null;
}

export interface Envelope {
  kind: 'update' | 'directive';
  payload: string;
  signature: string;
  keyId: string;
}
