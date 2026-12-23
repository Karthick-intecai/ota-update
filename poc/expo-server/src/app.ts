import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { buildManifest, contentTypeFor } from './manifest.ts';
import { getOrCreatePatch } from './patch.ts';
import { encodeMultipart, type MultipartPart } from './multipart.ts';
import { signBody, signatureHeader } from './signing.ts';
import { loadLatestUpdate, loadUpdate, readState } from './store.ts';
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

    const state = await readState(opts.updatesDir);
    const wantsSignature = req.headers['expo-expect-signature'] !== undefined;
    if (wantsSignature && !opts.privateKeyPem) {
      return reply
        .code(500)
        .send({ error: 'code signing requested but no private key configured' });
    }
    // Signs a JSON part when the client asked for signatures. With the tamperSignature
    // switch on, the signature is well-formed but computed over different bytes.
    const jsonPart = (name: string, value: unknown, signed = true): MultipartPart => {
      const body = JSON.stringify(value);
      if (!signed || !wantsSignature || !opts.privateKeyPem)
        return { name, contentType: JSON_TYPE, body };
      const signedBytes = state.tamperSignature ? `${body} ` : body;
      const sig = signatureHeader(signBody(signedBytes, opts.privateKeyPem));
      return { name, contentType: JSON_TYPE, body, headers: { 'expo-signature': sig } };
    };

    if (state.rollBackToEmbedded) {
      const directive = {
        type: 'rollBackToEmbedded',
        parameters: { commitTime: new Date().toISOString() },
      };
      return sendParts(reply, [jsonPart('directive', directive)]);
    }

    const latest = await loadLatestUpdate(opts.updatesDir, runtimeVersion, platform);
    const currentId = header(req.headers['expo-current-update-id'])?.toLowerCase();
    if (!latest || latest.id.toLowerCase() === currentId) {
      return sendParts(reply, [jsonPart('directive', { type: 'noUpdateAvailable' })]);
    }
    const manifest = await buildManifest(latest, platform, opts.baseUrl);
    return sendParts(reply, [
      jsonPart('manifest', manifest),
      jsonPart('extensions', { assetRequestHeaders: {} }, false),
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
    const fullSize = (await stat(file)).size;

    // bsdiff extension (expo-updates FileDownloader): launch asset only, and only from a
    // different update the client is currently running.
    const wantsPatch = String(req.headers['a-im'] ?? '')
      .split(',')
      .some((v) => v.trim().toLowerCase() === 'bsdiff');
    const currentId = header(req.headers['expo-current-update-id']);
    if (
      isLaunch &&
      wantsPatch &&
      currentId &&
      currentId.toLowerCase() !== update.id.toLowerCase()
    ) {
      const base = await loadUpdate(opts.updatesDir, update.runtimeVersion, currentId, platform);
      if (base) {
        const patchFile = await getOrCreatePatch(
          path.join(base.dir, base.launchAsset),
          file,
          path.join(update.dir, 'patches', `${platform}-${base.id}.bsdiff`),
        );
        const patchSize = (await stat(patchFile)).size;
        req.log.info(
          {
            asset: q.asset,
            platform,
            baseUpdateId: base.id,
            patchBytes: patchSize,
            fullBytes: fullSize,
          },
          'patch',
        );
        return reply
          .code(226)
          .header('im', 'bsdiff')
          .header('expo-base-update-id', base.id)
          .header('content-type', 'application/octet-stream')
          .header('content-length', patchSize)
          .send(createReadStream(patchFile));
      }
    }

    req.log.info({ asset: q.asset, bytes: fullSize, aim: req.headers['a-im'] ?? null }, 'asset');
    return reply
      .code(200)
      .header('content-type', contentTypeFor(ext))
      .header('content-length', fullSize)
      .send(createReadStream(file));
  });

  return app;
}
