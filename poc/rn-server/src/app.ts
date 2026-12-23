import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { signBytes, loadPrivateKey } from './sign.ts';
import { loadLatestUpdate, readState } from './store.ts';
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

  return app;
}
