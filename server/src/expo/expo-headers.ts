import { ENV_NAMES, type EnvName } from '../authz/principal';
import type { Platform } from '../projects/catalog.service';

/** What an Expo Updates v1 manifest request asks for (spec Phase 2.3 §6.2). */
export interface ExpoRequest {
  platform: Platform;
  runtimeVersion: string;
  /** `EAS-Client-ID`: a stable per-install id, the rollout bucket's input. */
  deviceId: string;
  /** `expo-current-update-id`, lower-cased (iOS sends upper-case UUIDs). */
  currentReleaseId?: string;
  environment: EnvName;
  channel: string;
}

type Headers = Record<string, string | string[] | undefined>;

const one = (h: Headers, name: string): string | undefined => {
  const v = h[name];
  return Array.isArray(v) ? v[0] : v;
};

const CHANNEL = /^[a-z0-9][a-z0-9._-]{0,62}$/;

/** `<env>` or `<env>/<channel>` (default `production/default`); null when malformed. */
export function parseChannel(
  value: string | undefined,
): { environment: EnvName; channel: string } | null {
  const [env, channel, ...extra] = (value ?? 'production').split('/');
  const environment = ENV_NAMES.find((e) => e === env);
  const name = channel ?? 'default';
  if (!environment || extra.length > 0 || !CHANNEL.test(name)) return null;
  return { environment, channel: name };
}

/** Parses and checks the request headers; `{ error }` names the first bad one. */
export function parseExpoRequest(h: Headers): ExpoRequest | { error: string } {
  const platform = one(h, 'expo-platform');
  if (platform !== 'android' && platform !== 'ios') {
    return { error: 'expo-platform must be android or ios.' };
  }
  const runtimeVersion = one(h, 'expo-runtime-version');
  if (!runtimeVersion || runtimeVersion.length > 255) {
    return { error: 'expo-runtime-version is required (at most 255 characters).' };
  }
  if (one(h, 'expo-protocol-version') !== '1') {
    return { error: 'Only expo-protocol-version 1 is supported.' };
  }
  const deviceId = one(h, 'eas-client-id');
  if (!deviceId || deviceId.length > 128) {
    return { error: 'EAS-Client-ID is required (at most 128 characters).' };
  }
  const target = parseChannel(one(h, 'expo-channel-name'));
  if (!target) {
    return { error: 'expo-channel-name must be <environment> or <environment>/<channel>.' };
  }
  const { environment, channel: name } = target;
  const current = one(h, 'expo-current-update-id');
  return {
    platform,
    runtimeVersion,
    deviceId,
    ...(current && { currentReleaseId: current.toLowerCase() }),
    environment,
    channel: name,
  };
}
