import type { IncomingHttpHeaders } from 'node:http';
import cors from '@fastify/cors';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Auth } from './auth';
import { normalizeEmail } from './email';

/** Headers the WHATWG `Request` computes itself from the (re-encoded) body. */
const DROPPED_REQUEST_HEADERS = new Set(['content-length', 'transfer-encoding', 'connection']);

/**
 * Better Auth's validation errors that we answer as `422 validation_failed` (Global Constraints),
 * with the request field each one is about.
 */
const VALIDATION_CODES = new Map<string, (body: Record<string, unknown>) => string>([
  ['PASSWORD_TOO_SHORT', passwordField],
  ['PASSWORD_TOO_LONG', passwordField],
]);

function passwordField(body: Record<string, unknown>): string {
  return 'newPassword' in body ? 'newPassword' : 'password';
}

/**
 * Mounts Better Auth on Fastify, as its Fastify guide does: one catch-all route on `/api/auth/*`
 * that turns the request into a WHATWG `Request` for `auth.handler` and copies the `Response`
 * back. On the way in, an `email` field is normalized (trimmed and lowercased) so every flow
 * treats `" User@Example.COM "` as `user@example.com`, and `X-Forwarded-For` is replaced by the
 * client address Fastify resolved. Also enables CORS with credentials for the trusted origins (the
 * dashboard) on every route.
 */
export function mountAuth(fastify: FastifyInstance, auth: Auth): void {
  const origins = auth.options.trustedOrigins as string[];
  void fastify.register(cors, {
    origin: origins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 600,
  });

  fastify.route({
    method: ['GET', 'POST'],
    url: '/api/auth/*',
    handler: (request, reply) => handle(auth, request, reply),
  });
}

/** Node request headers as WHATWG `Headers`, without the ones `Request` computes itself. */
export function toWebHeaders(raw: IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || DROPPED_REQUEST_HEADERS.has(key)) continue;
    for (const v of Array.isArray(value) ? value : [value]) headers.append(key, v);
  }
  return headers;
}

/** Returns the reply, which tells Fastify the async handler has sent it (and not to send again). */
async function handle(
  auth: Auth,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  const body = withNormalizedEmail(request.body);
  const headers = toWebHeaders(request.headers);
  // Better Auth reads the client IP from X-Forwarded-For. It gets the address Fastify resolved
  // (the socket, or the client behind an OTA_TRUST_PROXY proxy), never what the client claims.
  if (request.ip) headers.set('x-forwarded-for', request.ip);
  else headers.delete('x-forwarded-for');
  const response = await auth.handler(
    new Request(authRequestUrl(request), {
      method: request.method,
      headers,
      body: encodeBody(body, headers.get('content-type')),
    }),
  );

  const text = response.body ? await response.text() : null;
  const translated = translateError(response.status, text, body);
  if (translated) return reply.code(translated.status).send(translated.body);
  reply.status(response.status);
  response.headers.forEach((value, key) => {
    if (key !== 'set-cookie') void reply.header(key, value);
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) void reply.header('set-cookie', cookies);
  return reply.send(text);
}

/**
 * The URL Better Auth is given for a request. WHATWG URL parsing resolves dot segments
 * (`/api/auth/./sign-in/email`), so path checks in front of Better Auth must use this too.
 */
export function authRequestUrl(request: FastifyRequest): URL {
  try {
    return new URL(request.url, `http://${request.headers.host ?? 'localhost'}`);
  } catch {
    return new URL(request.url, 'http://localhost'); // a Host header that is not a host
  }
}

function withNormalizedEmail(body: unknown): unknown {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return body;
  const { email } = body as { email?: unknown };
  return typeof email === 'string' ? { ...body, email: normalizeEmail(email) } : body;
}

/** The parsed body in its original encoding: Fastify has already parsed JSON and form bodies. */
function encodeBody(body: unknown, contentType: string | null): string | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return body;
  if (contentType?.startsWith('application/x-www-form-urlencoded')) {
    return new URLSearchParams(body as Record<string, string>).toString();
  }
  return JSON.stringify(body);
}

/**
 * Better Auth's errors that have a code of ours (Global Constraints): the validation errors in
 * `VALIDATION_CODES` become `422 validation_failed` with the field, and the recent sign-in rule's
 * `403 REAUTH_REQUIRED` (`accountSecurity`) becomes `403 reauth_required`.
 */
function translateError(status: number, text: string | null, body: unknown) {
  if ((status !== 400 && status !== 403) || !text) return undefined;
  let parsed: { code?: unknown; message?: unknown };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    return undefined;
  }
  const message = typeof parsed.message === 'string' ? parsed.message : 'Invalid value';
  if (status === 403 && parsed.code === 'REAUTH_REQUIRED') {
    return { status: 403, body: { error: { code: 'reauth_required', message } } };
  }
  const field = typeof parsed.code === 'string' ? VALIDATION_CODES.get(parsed.code) : undefined;
  if (status !== 400 || !field) return undefined;
  const path = field((body ?? {}) as Record<string, unknown>);
  return {
    status: 422,
    body: { error: { code: 'validation_failed', message, fields: [{ path, message }] } },
  };
}
