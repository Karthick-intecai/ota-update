import type { EnvName } from '../authz/principal';
import { parseChannel } from '../expo/expo-headers';
import type { Platform } from '../projects/catalog.service';

/** What the React Native engine's manifest request asks for (spec Phase 2.5 §6.1). */
export interface NativeRequest {
  platform: Platform;
  runtimeVersion: string;
  /** A stable per-install id from the engine: the rollout bucket's input. */
  deviceId: string;
  /** The release the device runs, lower-cased; absent on the embedded bundle. */
  currentReleaseId?: string;
  environment: EnvName;
  channel: string;
}

const one = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : undefined;

/** Parses and checks the query string; `{ error }` names the first bad field. */
export function parseNativeQuery(q: Record<string, unknown>): NativeRequest | { error: string } {
  const platform = one(q.platform);
  if (platform !== 'android' && platform !== 'ios') {
    return { error: 'platform must be android or ios.' };
  }
  const runtimeVersion = one(q.runtimeVersion);
  if (!runtimeVersion || runtimeVersion.length > 255) {
    return { error: 'runtimeVersion is required (at most 255 characters).' };
  }
  const deviceId = one(q.deviceId);
  if (!deviceId || deviceId.length > 128) {
    return { error: 'deviceId is required (at most 128 characters).' };
  }
  const target = parseChannel(one(q.channel));
  if (!target) return { error: 'channel must be <environment> or <environment>/<channel>.' };
  const current = one(q.currentUpdateId);
  return {
    platform,
    runtimeVersion,
    deviceId,
    ...(current && { currentReleaseId: current.toLowerCase() }),
    ...target,
  };
}
