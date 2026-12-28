import type { OtaConfig, Platform } from '../core/config.js';

export type { Platform };

export interface ArtifactFile {
  role: 'launch' | 'asset';
  /** Path inside the release, `/`-separated. */
  path: string;
  /** Lowercase hex. */
  sha256: string;
  size: number;
  contentType: string;
  /** Where the bytes are on this machine. */
  localPath: string;
}

/** One platform's files, ready to upload. */
export interface ArtifactSet {
  platform: Platform;
  runtimeVersion: string;
  files: ArtifactFile[];
  /** Framework data the description needs (Expo: the public config). */
  metadata: Record<string, unknown>;
}

/** What the server fixed when it opened the draft (its draft response). */
export interface DraftFacts {
  releaseId: string;
  sequence: number;
  rollbackSequence: number;
  /** ISO time. */
  createdAt: string;
  rollbackCommitTime: string;
  runtimeVersion: string;
  platform: Platform;
  assetBaseUrl: string;
}

export interface AdapterContext {
  projectDir: string;
  config: OtaConfig;
  log(message: string): void;
  /** A finished build to use instead of running the bundler (`ota release --from`). */
  exportDir?: string;
  /** Expo: a JSON file to use instead of running `expo config` (OTA_EXPO_CONFIG_FILE). */
  expoConfigFile?: string;
  /** `ota release --runtime-version`: label the build with this runtime instead of the project's. */
  runtimeVersion?: string;
}

export interface FrameworkAdapter {
  id: 'expo' | 'react-native';
  protocol: 'expo-updates-v1' | 'native-v1';
  keyAlgorithm: 'rsa-v1_5-sha256' | 'ed25519';
  detect(projectDir: string): Promise<boolean>;
  runtimeVersion(ctx: AdapterContext, platform: Platform): Promise<string>;
  build(ctx: AdapterContext, platform: Platform): Promise<ArtifactSet>;
  /** The bytes the CLI signs: the release description and its rollback, in the app's protocol. */
  describe(draft: DraftFacts, set: ArtifactSet): { description: Buffer; rollback: Buffer };
}
