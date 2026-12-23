import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { buildManifest, contentTypeFor } from './manifest.ts';
import { encodeMultipart, type MultipartPart } from './multipart.ts';
import { loadLatestUpdate, loadUpdate } from './store.ts';
import { PLATFORMS, type Platform } from './types.ts';

export interface AppOptions {
  updatesDir: string;
  baseUrl: string;
  privateKeyPem?: string;
  logger?: boolean;
}

const JSON_TYPE = 'application/json; charset=utf-8';

function header(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function asPlatform(value: string | undefined): Platform | null {
  return PLATFORMS.includes(value as Platform) ? (value as Platform) : null;
}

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

export function buildApp(opts: AppOptions): FastifyInstance {
  const app = Fastify({ logger: opts.logger ?? false });

  app.get('/api/manifest', async (req, reply) => {
    const platform = asPlatform(header(req.headers['expo-platform']));
    if (!platform) return reply.code(400).send({ error: 'expo-platform must be ios or android' });
    const runtimeVersion = header(req.headers['expo-runtime-version']);
    if (!runtimeVersion) return reply.code(400).send({ error: 'expo-runtime-version is required' });

    const latest = await loadLatestUpdate(opts.updatesDir, runtimeVersion, platform);
    const currentId = header(req.headers['expo-current-update-id'])?.toLowerCase();
    if (!latest || latest.id.toLowerCase() === currentId) {
      return sendParts(reply, [
        {
          name: 'directive',
          contentType: JSON_TYPE,
          body: JSON.stringify({ type: 'noUpdateAvailable' }),
        },
      ]);
    }
    const manifest = await buildManifest(latest, platform, opts.baseUrl);
    return sendParts(reply, [
      { name: 'manifest', contentType: JSON_TYPE, body: JSON.stringify(manifest) },
      {
        name: 'extensions',
        contentType: JSON_TYPE,
        body: JSON.stringify({ assetRequestHeaders: {} }),
      },
    ]);
  });

  app.get('/api/assets', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const platform = asPlatform(q.platform);
    const notFound = () => reply.code(404).send({ error: 'asset not found' });
    if (!platform || !q.runtimeVersion || !q.updateId || !q.asset) return notFound();

    const update = await loadUpdate(opts.updatesDir, q.runtimeVersion, q.updateId, platform);
    if (!update) return notFound();
    // Only files the update lists are servable; this also blocks path traversal.
    const listed = [update.launchAsset, ...update.assets.map((a) => a.path)];
    if (!listed.includes(q.asset)) return notFound();
    const file = path.resolve(update.dir, q.asset);
    if (!file.startsWith(update.dir + path.sep)) return notFound();

    const isLaunch = q.asset === update.launchAsset;
    const ext = isLaunch ? 'js' : (update.assets.find((a) => a.path === q.asset)?.ext ?? '');
    const size = (await stat(file)).size;
    req.log.info({ asset: q.asset, bytes: size, aim: req.headers['a-im'] ?? null }, 'asset');
    return reply
      .code(200)
      .header('content-type', contentTypeFor(ext))
      .header('content-length', size)
      .send(createReadStream(file));
  });

  return app;
}
