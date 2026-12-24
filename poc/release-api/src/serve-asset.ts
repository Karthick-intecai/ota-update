import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Artifact } from './db.ts';
import type { Blobs } from './storage.ts';

/** Streams one artifact's blob, honouring `Range: bytes=N-` (206 / 416). Shared by both facades. */
export async function sendArtifact(
  req: FastifyRequest,
  reply: FastifyReply,
  blobs: Blobs,
  a: Artifact,
  contentType: string,
): Promise<FastifyReply> {
  const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
  const start = range ? Number(range[1]) : 0;
  if (start > 0 && start >= a.size) {
    return reply.code(416).header('content-range', `bytes */${a.size}`).send();
  }
  const { body, total } = await blobs.get(a.sha256, start > 0 ? { start } : undefined);
  reply.headers({
    'content-type': contentType,
    'content-length': body.length,
    'accept-ranges': 'bytes',
    'cache-control': 'no-store',
  });
  if (start > 0) reply.code(206).header('content-range', `bytes ${start}-${total - 1}/${total}`);
  return reply.send(body);
}
