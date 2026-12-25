import { PLATFORMS, checkArtifactSet, type Platform, type ReleaseRequest } from '@ota/poc-adapter-api';
import type { FastifyInstance } from 'fastify';
import { InvalidRelease } from './db.ts';
import { SAFE_APP_ID, SHA256_HEX, type Deps } from './deps.ts';
import { HashMismatch } from './storage.ts';

const MAX_BLOB = 256 * 1024 * 1024;

/** The CLI-facing API: upload blobs by hash, create releases, roll back. Bearer-token protected. */
export function registerAdmin(app: FastifyInstance, { db, blobs, config }: Deps): void {
  app.register(async (admin) => {
    admin.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_BLOB }, (_req, body, done) =>
      done(null, body),
    );

    admin.addHook('onRequest', async (req, reply) => {
      if (req.headers.authorization !== `Bearer ${config.adminToken}`) {
        return reply.code(401).send({ error: 'unauthorized' });
      }
    });

    admin.head<{ Params: { sha256: string } }>('/admin/blobs/:sha256', async (req, reply) => {
      if (!SHA256_HEX.test(req.params.sha256)) return reply.code(400).send();
      return reply.code((await blobs.has(req.params.sha256)) ? 200 : 404).send();
    });

    admin.put<{ Params: { sha256: string }; Body: Buffer }>('/admin/blobs/:sha256', async (req, reply) => {
      const { sha256 } = req.params;
      if (!SHA256_HEX.test(sha256)) return reply.code(400).send({ error: 'sha256 must be 64 lowercase hex' });
      if (!Buffer.isBuffer(req.body)) {
        return reply.code(400).send({ error: 'body must be application/octet-stream' });
      }
      try {
        await blobs.put(sha256, req.body);
      } catch (err) {
        if (err instanceof HashMismatch) return reply.code(400).send({ error: err.message });
        throw err;
      }
      return reply.code(204).send();
    });

    admin.post<{ Params: { app: string }; Body: ReleaseRequest }>('/admin/apps/:app/releases', async (req, reply) => {
      if (!SAFE_APP_ID.test(req.params.app)) return reply.code(400).send({ error: 'bad app id' });
      const body = req.body;
      if (!body || typeof body !== 'object') return reply.code(400).send({ error: 'body must be a release request' });
      const problems = checkArtifactSet(body);
      if (problems.length) return reply.code(400).send({ error: problems.join('; '), problems });
      for (const f of body.files) {
        const size = await blobs.size(f.sha256);
        if (size === null) return reply.code(400).send({ error: `missing blob ${f.sha256} for ${f.path}` });
        if (size !== f.size) {
          return reply.code(400).send({ error: `${f.path}: size ${f.size} but blob ${f.sha256} is ${size} bytes` });
        }
      }
      try {
        const rel = await db.publish(req.params.app, body);
        return reply.code(201).send({ id: rel.id });
      } catch (err) {
        if (err instanceof InvalidRelease) return reply.code(400).send({ error: err.message });
        throw err;
      }
    });

    admin.post<{ Params: { app: string }; Body: { platform?: string; runtimeId?: string } }>(
      '/admin/apps/:app/rollback',
      async (req, reply) => {
        if (!SAFE_APP_ID.test(req.params.app)) return reply.code(400).send({ error: 'bad app id' });
        const { platform, runtimeId } = req.body ?? {};
        if (!(PLATFORMS as readonly string[]).includes(platform ?? '')) {
          return reply.code(400).send({ error: `platform must be one of ${PLATFORMS.join('|')}` });
        }
        if (typeof runtimeId !== 'string' || runtimeId.length === 0) {
          return reply.code(400).send({ error: 'runtimeId is required' });
        }
        const at = await db.rollback(req.params.app, platform as Platform, runtimeId);
        return reply.send({ rolledBackAt: at.toISOString() });
      },
    );
  });
}
