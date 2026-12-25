import { sign } from 'node:crypto';
import { PLATFORMS, extensionOf, type Platform } from '@ota/poc-adapter-api';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Artifact, Release } from './db.ts';
import { SAFE_APP_ID, type Deps } from './deps.ts';
import { encodeMultipart, type MultipartPart } from './multipart.ts';
import { sendArtifact } from './serve-asset.ts';

const JSON_TYPE = 'application/json; charset=utf-8';

const header = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

function sendParts(reply: FastifyReply, parts: MultipartPart[]) {
  const { body, boundary } = encodeMultipart(parts);
  return reply
    .code(200)
    .header('expo-protocol-version', '1')
    .header('expo-sfv-version', '0')
    .header('cache-control', 'private, max-age=0')
    .header('content-type', `multipart/mixed; boundary=${boundary}`)
    .send(body);
}

/** The Expo manifest for a release. The only metadata key this facade reads is `expoClient`. */
export function expoManifest(r: Release, appId: string, baseUrl: string) {
  const url = (a: Artifact) =>
    `${baseUrl}/expo/v1/${appId}/assets?${new URLSearchParams({
      runtimeVersion: r.runtimeId,
      updateId: r.id,
      platform: r.platform,
      asset: a.path,
    }).toString()}`;
  const describe = (a: Artifact, launch: boolean) => {
    const ext = extensionOf(a.path);
    return {
      hash: Buffer.from(a.sha256, 'hex').toString('base64url'),
      key: a.sha256,
      contentType: launch ? 'application/javascript' : a.contentType,
      ...(!launch && ext ? { fileExtension: `.${ext}` } : {}),
      url: url(a),
    };
  };
  const launch = r.artifacts.find((a) => a.role === 'launch');
  if (!launch) throw new Error(`release ${r.id} has no launch artifact`);
  return {
    id: r.id,
    createdAt: r.createdAt.toISOString(),
    runtimeVersion: r.runtimeId,
    launchAsset: describe(launch, true),
    assets: r.artifacts.filter((a) => a.role === 'asset').map((a) => describe(a, false)),
    metadata: {},
    extra: { expoClient: (r.metadata.expoClient as Record<string, unknown> | undefined) ?? {} },
  };
}

/** expo-updates-v1: what the stock expo-updates client speaks (as POC 1's server, full updates only). */
export function registerExpo(app: FastifyInstance, { db, blobs, config }: Deps): void {
  app.get<{ Params: { app: string } }>('/expo/v1/:app/manifest', async (req, reply) => {
    if (!SAFE_APP_ID.test(req.params.app)) return reply.code(400).send({ error: 'bad app id' });
    const platform = header(req.headers['expo-platform']);
    if (!platform || !(PLATFORMS as readonly string[]).includes(platform)) {
      return reply.code(400).send({ error: 'expo-platform must be ios or android' });
    }
    const runtimeVersion = header(req.headers['expo-runtime-version']);
    if (!runtimeVersion) return reply.code(400).send({ error: 'expo-runtime-version is required' });

    const wantsSignature = req.headers['expo-expect-signature'] !== undefined;
    const key = config.expoPrivateKeyPem;
    if (wantsSignature && !key) {
      return reply.code(500).send({ error: 'code signing requested but no private key configured' });
    }
    const jsonPart = (name: string, value: unknown, signed = true): MultipartPart => {
      const body = JSON.stringify(value);
      if (!signed || !wantsSignature || !key) return { name, contentType: JSON_TYPE, body };
      const sig = sign('sha256', Buffer.from(body, 'utf8'), key).toString('base64');
      return { name, contentType: JSON_TYPE, body, headers: { 'expo-signature': `sig="${sig}", keyid="main"` } };
    };

    const d = await db.deployment(req.params.app, platform as Platform, runtimeVersion);
    if (d.kind === 'rolledBack') {
      const directive = { type: 'rollBackToEmbedded', parameters: { commitTime: d.at.toISOString() } };
      return sendParts(reply, [jsonPart('directive', directive)]);
    }
    const currentId = header(req.headers['expo-current-update-id'])?.toLowerCase();
    if (d.kind === 'none' || d.release.id.toLowerCase() === currentId) {
      return sendParts(reply, [jsonPart('directive', { type: 'noUpdateAvailable' })]);
    }
    req.log.info({ app: req.params.app, id: d.release.id, platform }, 'expo manifest');
    return sendParts(reply, [
      jsonPart('manifest', expoManifest(d.release, req.params.app, config.publicBaseUrl)),
      jsonPart('extensions', { assetRequestHeaders: {} }, false),
    ]);
  });

  app.get<{ Params: { app: string }; Querystring: Record<string, string | undefined> }>(
    '/expo/v1/:app/assets',
    async (req, reply) => {
      const { runtimeVersion, updateId, platform, asset } = req.query;
      const notFound = () => reply.code(404).send({ error: 'asset not found' });
      if (!SAFE_APP_ID.test(req.params.app) || !runtimeVersion || !updateId || !platform || !asset) return notFound();
      const rel = await db.release(req.params.app, updateId);
      if (!rel || rel.platform !== platform || rel.runtimeId !== runtimeVersion) return notFound();
      const a = rel.artifacts.find((x) => x.path === asset);
      if (!a) return notFound();
      req.log.info({ app: req.params.app, asset, bytes: a.size }, 'expo asset');
      return sendArtifact(req, reply, blobs, a, a.role === 'launch' ? 'application/javascript' : a.contentType);
    },
  );
}
