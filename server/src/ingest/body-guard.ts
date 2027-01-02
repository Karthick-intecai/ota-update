import { Transform, type Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { ApiError } from '../http/api-error';

export const INGEST_PATH = '/i/v1/envelope';
/** Compressed (as sent) request body limit (spec Global Constraints). */
export const MAX_RAW_BYTES = 1024 * 1024;
/** Inflated limit: a gzip bomb stops here instead of filling memory. */
export const MAX_INFLATED_BYTES = 10 * 1024 * 1024;

const tooLarge = () => new ApiError('payload_too_large', 413, 'Request body too large.');

/** Passes bytes through, erroring with 413 once more than `max` have gone by. */
function cap(max: number, onBytes?: (n: number) => void): Transform {
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, done) {
      seen += chunk.length;
      onBytes?.(seen);
      if (seen > max) done(tooLarge());
      else done(null, chunk);
    },
  });
}

/**
 * The crash ingest route reads its body through this: at most 1 MB as sent (content-length is
 * checked before reading), gunzipped when `content-encoding: gzip`, and at most 10 MB inflated.
 * Every other route keeps Fastify's normal parsing.
 */
export function installIngestBodyGuard(fastify: FastifyInstance): void {
  fastify.addHook('preParsing', async (request, _reply, payload) => {
    if (request.method !== 'POST' || request.url.split('?')[0] !== INGEST_PATH) return payload;
    const declared = Number(request.headers['content-length'] ?? 0);
    if (declared > MAX_RAW_BYTES) throw tooLarge();
    const out = { receivedEncodedLength: 0 };
    let stream: Readable = payload.pipe(
      cap(MAX_RAW_BYTES, (n) => {
        out.receivedEncodedLength = n;
      }),
    );
    payload.on('error', (err) => stream.destroy(err));
    payload.on('error', () => undefined);
    const encoding = String(request.headers['content-encoding'] ?? '').toLowerCase();
    if (encoding === 'gzip') {
      const gunzip = createGunzip();
      const raw = stream;
      raw.on('error', (err) => gunzip.destroy(err));
      stream = raw.pipe(gunzip).pipe(cap(MAX_INFLATED_BYTES));
      gunzip.on('error', (err) =>
        stream.destroy(
          err instanceof ApiError
            ? err
            : new ApiError('bad_request', 400, 'Body is not valid gzip.'),
        ),
      );
    } else if (encoding && encoding !== 'identity') {
      throw new ApiError('unsupported_media_type', 415, 'Unsupported content-encoding.');
    }
    // Fastify listens for the first error on the final stream; once it has replied it stops
    // listening, and a late error (a cap tripping again, a destroyed pipe) must not escape as an
    // unhandled 'error' event.
    stream.on('error', () => undefined);
    // Fastify compares content-length with this, not with the inflated length.
    return Object.defineProperty(stream, 'receivedEncodedLength', {
      get: () => out.receivedEncodedLength,
    });
  });
}
