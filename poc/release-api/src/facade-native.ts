import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { PLATFORMS, type Platform } from '@ota/poc-adapter-api';
import type { FastifyInstance } from 'fastify';
import type { Release } from './db.ts';
import { SAFE_APP_ID, type Deps } from './deps.ts';
import { sendArtifact } from './serve-asset.ts';

/** POC 2's wire format, re-declared here: this facade must not import the POC 2 server. */
interface ManifestFile {
  path: string;
  sha256: string;
  size: number;
}
interface NativeManifest {
  id: string;
  createdAt: string;
  runtimeVersion: string;
  platform: Platform;
  launchAsset: ManifestFile;
  assets: ManifestFile[];
}
interface Envelope {
  kind: 'update' | 'directive';
  payload: string;
  signature: string;
  keyId: string;
}

const file = (a: { path: string; sha256: string; size: number }): ManifestFile => ({
  path: a.path,
  sha256: a.sha256,
  size: a.size,
});

export function nativeManifest(r: Release): NativeManifest {
  const launch = r.artifacts.find((a) => a.role === 'launch');
  if (!launch) throw new Error(`release ${r.id} has no launch artifact`);
  return {
    id: r.id,
    createdAt: r.createdAt.toISOString(),
    runtimeVersion: r.runtimeId,
    platform: r.platform,
    launchAsset: file(launch),
    assets: r.artifacts.filter((a) => a.role === 'asset').map(file),
  };
}

/**
 * native-v1: what POC 2's engine speaks. Routes end in /api/... because the unchanged engine
 * appends /api/manifest, /api/assets and /api/poc/fault to its configured server URL.
 */
export function registerNative(app: FastifyInstance, { db, blobs, config }: Deps): void {
  let key: KeyObject | null = null;
  const signingKey = (): KeyObject => {
    if (!config.nativePrivateKeyPem) throw new Error('native-v1 signing key not configured');
    key ??= createPrivateKey(config.nativePrivateKeyPem);
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('native-v1 signing key must be Ed25519');
    return key;
  };
  const envelope = (kind: Envelope['kind'], value: unknown): Envelope => {
    const bytes = Buffer.from(JSON.stringify(value));
    return { kind, payload: bytes.toString('base64'), signature: sign(null, bytes, signingKey()).toString('base64'), keyId: 'main' };
  };

  app.get<{ Params: { app: string }; Querystring: Record<string, string | undefined> }>(
    '/native/v1/:app/api/manifest',
    async (req, reply) => {
      const { platform, runtimeVersion, currentUpdateId } = req.query;
      if (!SAFE_APP_ID.test(req.params.app)) return reply.code(400).send({ error: 'bad app id' });
      if (!platform || !(PLATFORMS as readonly string[]).includes(platform) || !runtimeVersion) {
        return reply.code(400).send({ error: 'platform (android|ios) and runtimeVersion are required' });
      }
      const d = await db.deployment(req.params.app, platform as Platform, runtimeVersion);
      if (d.kind === 'rolledBack') {
        return envelope('directive', { type: 'rollBackToEmbedded', createdAt: d.at.toISOString() });
      }
      if (d.kind === 'none' || d.release.id === currentUpdateId) return reply.code(204).send();
      req.log.info({ app: req.params.app, id: d.release.id, platform }, 'native manifest');
      return envelope('update', nativeManifest(d.release));
    },
  );

  app.get<{ Params: { app: string }; Querystring: Record<string, string | undefined> }>(
    '/native/v1/:app/api/assets',
    async (req, reply) => {
      const { runtimeVersion, updateId, platform, path } = req.query;
      if (!SAFE_APP_ID.test(req.params.app) || !runtimeVersion || !updateId || !path || !platform) {
        return reply.code(400).send({ error: 'runtimeVersion, updateId, platform and path are required' });
      }
      const rel = await db.release(req.params.app, updateId);
      const a =
        rel && rel.platform === platform && rel.runtimeId === runtimeVersion
          ? rel.artifacts.find((x) => x.path === path)
          : undefined;
      if (!a) return reply.code(404).send({ error: 'not found' });
      return sendArtifact(req, reply, blobs, a, 'application/octet-stream');
    },
  );

  app.get('/native/v1/:app/api/poc/fault', async () => ({ point: null }));
}
