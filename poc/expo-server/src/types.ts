export type Platform = 'ios' | 'android';
export const PLATFORMS: readonly Platform[] = ['ios', 'android'];

export interface StoredUpdate {
  id: string;
  createdAt: string;
  runtimeVersion: string;
  /** Absolute path of the update directory. */
  dir: string;
  /** Launch bundle path, relative to `dir`. */
  launchAsset: string;
  assets: { path: string; ext: string }[];
  expoConfig: Record<string, unknown>;
}

export interface ManifestAsset {
  hash: string;
  key: string;
  contentType: string;
  fileExtension?: string;
  url: string;
}

export interface Manifest {
  id: string;
  createdAt: string;
  runtimeVersion: string;
  launchAsset: ManifestAsset;
  assets: ManifestAsset[];
  metadata: Record<string, string>;
  extra: { expoClient: Record<string, unknown> };
}

/** Experiment switches, read from `<updatesDir>/state.json` on every request. */
export interface PocState {
  rollBackToEmbedded?: boolean;
  tamperSignature?: boolean;
}
