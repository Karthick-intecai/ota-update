/** The server's views the dashboard reads (server/src/*: AppView, ReleaseView, DeploymentView). */
export type Platform = 'android' | 'ios';
export type Framework = 'expo' | 'react-native';

export interface App {
  id: string;
  slug: string;
  name: string;
  framework: Framework;
  platforms: Platform[];
  /** Public key `@ota/observability` reports crashes with (Phase 3.1). */
  ingestKey: string;
}

/** One crash or error report, as the events list returns it (no payload). */
export interface EventView {
  eventId: string;
  type: 'crash' | 'error' | 'anr' | 'hang' | 'message';
  level: string;
  timestamp: string;
  platform: string;
  nativeVersion: string;
  nativeBuild: string;
  /** `embedded`: the store build's own bundle; else the release id. */
  updateId: string;
  message: string;
  exceptionType: string;
  exceptionValue: string;
  mechanism: string;
}

export interface EventPage {
  items: EventView[];
  nextBefore: string | null;
}

export interface Funnel {
  offered: number;
  downloads: number;
  running: number;
  failed: number;
}

export interface ReleaseFile {
  path: string;
  role: string;
  sha256: string;
  size: number;
  contentType: string;
}

export interface Release {
  id: string;
  platform: Platform;
  runtimeVersion: string;
  protocol: string;
  status: string;
  sequence: number;
  createdAt: string;
  committedAt: string | null;
  message: string | null;
  keyId: string | null;
  files: ReleaseFile[];
  funnel?: Funnel;
}

export interface AppDeployment {
  environment: string;
  channel: string;
  platform: Platform;
  runtimeVersion: string;
  currentReleaseId: string;
  previousReleaseId: string | null;
  rolloutPercent: number;
  paused: boolean;
  rolledBackAt: string | null;
  updatedAt: string;
}

/** A deployment waiting for an owner or admin to approve it (release rules). */
export interface DeploymentRequest {
  id: string;
  env: string;
  channel: string;
  platform: Platform;
  runtimeVersion: string;
  releaseId: string;
  rolloutPercent: number;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled' | 'superseded' | 'expired';
  requestedBy: { kind: 'user' | 'ci'; id: string; name: string };
  createdAt: string;
  expiresAt: string;
  decidedBy: { id: string; name: string } | null;
  decidedAt: string | null;
  reason: string | null;
}
