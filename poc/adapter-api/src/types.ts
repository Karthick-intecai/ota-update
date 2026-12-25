export const ADAPTER_API_VERSION = 1;

/** Device platforms. Adapters add frameworks, never platforms. */
export type Platform = 'android' | 'ios';
export const PLATFORMS: readonly Platform[] = ['android', 'ios'];

export type ArtifactRole = 'launch' | 'asset';
export const ROLES: readonly ArtifactRole[] = ['launch', 'asset'];

export interface ArtifactFile {
  role: ArtifactRole;
  /** Safe relative path, as the device will see it. */
  path: string;
  /** Lowercase hex SHA-256 of the bytes. */
  sha256: string;
  size: number;
  contentType: string;
  /** Where the bytes are on the machine running the CLI. Never sent to the server. */
  localPath: string;
}

export interface ArtifactSet {
  platform: Platform;
  /** Opaque: the backend only compares it for equality. */
  runtimeId: string;
  files: ArtifactFile[];
  /** Framework extras, opaque to the backend core (a facade may read a key it owns). */
  metadata: Record<string, unknown>;
}

export type ReleaseRequest = Omit<ArtifactSet, 'files'> & {
  adapterId: string;
  files: Omit<ArtifactFile, 'localPath'>[];
};

export interface AdapterContext {
  projectDir: string;
  options: Record<string, unknown>;
  log(msg: string): void;
}

export interface FrameworkAdapter {
  descriptor: { id: string; apiVersion: number };
  resolveRuntimeId(ctx: AdapterContext, platform: Platform): Promise<string>;
  build(ctx: AdapterContext, platform: Platform): Promise<ArtifactSet>;
}
