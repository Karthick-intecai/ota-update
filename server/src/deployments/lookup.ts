import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { EnvName } from '../authz/principal';
import type { Tx } from '../db/client';
import { appKeys, channels, environments, releases } from '../db/schema';
import type { Platform } from '../projects/catalog.service';
import type { ReleaseRow } from '../releases/releases.service';
import { findDeployment } from './deploy-ops';

export interface LookupQuery {
  /** The app's internal id. */
  appId: string;
  environment: EnvName;
  channel: string;
  platform: Platform;
  runtimeVersion: string;
  deviceId: string;
  currentReleaseId?: string;
}

/** The signing key's id and, when a recovery holder certified it, what phones check it with. */
export interface SigningKeyInfo {
  keyId: string;
  /** React Native: the signed `otaKeyCertificate` (base64) and its signature. */
  keyCertificate?: { payload: string; signature: string };
  /** Expo: the certificate chain PEMs (leaf first). */
  certificateChain?: string;
}

export type LookupResult =
  | { kind: 'none' }
  | ({ kind: 'release'; release: ReleaseRow } & SigningKeyInfo)
  | ({ kind: 'rollback'; releaseId: string; bytes: Buffer; signature: string } & SigningKeyInfo);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NONE: LookupResult = { kind: 'none' };

/** The device's rollout bucket for a release, 0–99 (spec §6.4). */
export function rolloutBucket(deviceId: string, releaseId: string): number {
  const hex = createHash('sha256').update(`${deviceId}:${releaseId}`).digest('hex');
  return parseInt(hex.slice(0, 8), 16) % 100;
}

/**
 * What a device should get from a channel (spec §6.4). Runs in the app's org-scoped transaction.
 * Never offers a release older than, or the same as, the device's current one; a
 * `currentReleaseId` that isn't a committed release of this app, platform and runtime is ignored.
 */
export async function lookup(tx: Tx, q: LookupQuery): Promise<LookupResult> {
  const [channel] = await tx
    .select({ id: channels.id })
    .from(channels)
    .innerJoin(environments, eq(environments.id, channels.environmentId))
    .where(
      and(
        eq(environments.appId, q.appId),
        eq(environments.name, q.environment),
        eq(channels.name, q.channel),
      ),
    );
  if (!channel) return NONE;
  const dep = await findDeployment(tx, channel.id, q.platform, q.runtimeVersion);
  if (!dep) return NONE;

  const release = async (id: string | null): Promise<ReleaseRow | null> => {
    if (!id || !UUID.test(id)) return null;
    const [row] = await tx
      .select()
      .from(releases)
      .where(
        and(
          eq(releases.id, id),
          eq(releases.appId, q.appId),
          eq(releases.platform, q.platform),
          eq(releases.runtimeVersion, q.runtimeVersion),
          eq(releases.status, 'committed'),
        ),
      );
    return row ?? null;
  };
  const keyOf = async (r: ReleaseRow): Promise<SigningKeyInfo> => {
    const [k] = await tx
      .select({
        keyId: appKeys.keyId,
        keyCertificate: appKeys.keyCertificate,
        keyCertificateSignature: appKeys.keyCertificateSignature,
        certificateChain: appKeys.certificateChainPem,
      })
      .from(appKeys)
      .where(eq(appKeys.id, r.keyId!));
    return {
      keyId: k!.keyId,
      ...(k!.keyCertificate !== null &&
        k!.keyCertificateSignature !== null && {
          keyCertificate: {
            payload: Buffer.from(k!.keyCertificate, 'utf8').toString('base64'),
            signature: k!.keyCertificateSignature,
          },
        }),
      ...(k!.certificateChain !== null && { certificateChain: k!.certificateChain }),
    };
  };

  const current = await release(dep.currentReleaseId);
  if (!current) return NONE;

  if (dep.rolledBackAt) {
    return {
      kind: 'rollback',
      releaseId: current.id,
      bytes: current.rollback!,
      signature: current.rollbackSignature!,
      ...(await keyOf(current)),
    };
  }

  const onDevice = await release(q.currentReleaseId ?? null);
  let chosen: ReleaseRow | null;
  if (dep.paused) {
    chosen = onDevice?.id === current.id ? null : await release(dep.previousReleaseId);
  } else {
    chosen =
      rolloutBucket(q.deviceId, current.id) < dep.rolloutPercent
        ? current
        : await release(dep.previousReleaseId);
  }
  if (!chosen) return NONE;
  if (onDevice && chosen.sequence <= onDevice.sequence) return NONE;
  return { kind: 'release', release: chosen, ...(await keyOf(chosen)) };
}
