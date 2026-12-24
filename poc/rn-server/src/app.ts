import { readFile } from 'node:fs/promises';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { signBytes, loadPrivateKey } from './sign.ts';
import { loadLatestUpdate, loadUpdate, readState } from './store.ts';
import { PLATFORMS, type Envelope, type Platform } from './types.ts';

export interface AppOptions {
  updatesDir: string;
  privateKeyPem: string;
  logger?: FastifyServerOptions['logger'];
}

interface ManifestQuery {
  platform?: string;
  runtimeVersion?: string;
  currentUpdateId?: string;
}

export function buildApp(opts: AppOptions): FastifyInstance {
  const app = Fastify({ logger: opts.logger ?? false });
  const key = loadPrivateKey(opts.privateKeyPem);

  function envelope(kind: Envelope['kind'], bytes: Buffer, tamper: boolean): Envelope {
    const signature = signBytes(tamper ? Buffer.concat([bytes, Buffer.from(' ')]) : bytes, key);
    return { kind, payload: bytes.toString('base64'), signature, keyId: 'main' };
  }

  app.get<{ Querystring: ManifestQuery }>('/api/manifest', async (req, reply) => {
    const { platform, runtimeVersion, currentUpdateId } = req.query;
    if (!platform || !PLATFORMS.includes(platform as Platform) || !runtimeVersion)
      return reply.code(400).send({ error: 'platform (android|ios) and runtimeVersion are required' });
    const state = await readState(opts.updatesDir);
    if (state.rollBackToEmbedded) {
      const bytes = Buffer.from(
        JSON.stringify({ type: 'rollBackToEmbedded', createdAt: new Date().toISOString() }),
      );
      return envelope('directive', bytes, state.tamperSignature === true);
    }
    const latest = await loadLatestUpdate(opts.updatesDir, runtimeVersion, platform as Platform);
    if (!latest || latest.manifest.id === currentUpdateId) return reply.code(204).send();
    req.log.info({ msg: 'manifest', id: latest.manifest.id, platform }, 'manifest');
    return envelope('update', latest.manifestBytes, state.tamperSignature === true);
  });

  app.get('/api/poc/fault', async () => {
    const state = await readState(opts.updatesDir);
    return { point: state.faultPoint ?? null };
  });

  app.get<{ Querystring: AssetQuery }>('/api/assets', async (req, reply) => {
    const { runtimeVersion, updateId, platform, path: rel } = req.query;
    if (!runtimeVersion || !updateId || !rel || !PLATFORMS.includes(platform as Platform))
      return reply.code(400).send({ error: 'runtimeVersion, updateId, platform and path are required' });
    const update = await loadUpdate(opts.updatesDir, runtimeVersion, updateId, platform as Platform);
    if (!update) return reply.code(404).send({ error: 'unknown update' });
    // Only files the manifest lists are served; the resolve check is a second guard.
    const listed = [update.manifest.launchAsset, ...update.manifest.assets].some((f) => f.path === rel);
    const file = path.resolve(update.dir, rel);
    if (!listed || !file.startsWith(update.dir + path.sep)) return reply.code(404).send({ error: 'not found' });

    const state = await readState(opts.updatesDir);
    let body = await readFile(file);
    if (state.tamperFileHash) {
      body = Buffer.from(body);
      body[0] = (body[0] ?? 0) ^ 0xff;
    }
    const total = body.length;
    const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
    const start = range && !state.ignoreRange ? Number(range[1]) : 0;
    if (start > 0 && start >= total) {
      return reply.code(416).header('content-range', `bytes */${total}`).send();
    }
    const slice = body.subarray(start);
    req.log.info({ msg: 'asset', updateId, platform, path: rel, start, bytes: slice.length }, 'asset');

    const headers: Record<string, string | number> = {
      'content-type': 'application/octet-stream',
      'content-length': slice.length,
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
    };
    if (start > 0) headers['content-range'] = `bytes ${start}-${total - 1}/${total}`;
    const status = start > 0 ? 206 : 200;

    const throttle = state.throttleBytesPerSec ?? 0;
    if (!state.truncateDownloads && throttle <= 0) return reply.code(status).headers(headers).send(slice);

    // Slow or cut-off delivery for fault injection: write the raw response in chunks.
    reply.hijack();
    const res = reply.raw;
    res.writeHead(status, headers);
    const limit = state.truncateDownloads ? Math.floor(slice.length / 2) : slice.length;
    const chunk = throttle > 0 ? Math.max(1, Math.floor(throttle / 10)) : limit;
    for (let off = 0; off < limit && !res.destroyed; off += chunk) {
      res.write(slice.subarray(off, Math.min(off + chunk, limit)));
      if (throttle > 0) await new Promise((r) => setTimeout(r, 100));
    }
    if (state.truncateDownloads) res.destroy();
    else res.end();
  });

  return app;
}

interface AssetQuery {
  runtimeVersion?: string;
  updateId?: string;
  platform?: string;
  path?: string;
}
