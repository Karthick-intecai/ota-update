import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { withTx, type Db } from '../db/client';
import { rateLimitHits } from '../db/schema';
import { normalizeEmail } from './email';
import { authRequestUrl } from './mount';

const MAX_FAILURES = 5;
const WINDOW_MS = 60_000;
const FIRST_LOCKOUT_SEC = 60;
const MAX_LOCKOUT_SEC = 15 * 60;
/** A key whose last lockout ended this long ago starts again at the first lockout length. */
const LOCKOUT_LEVEL_RESET_MS = 15 * 60_000;

export const SIGN_IN_PATH = '/api/auth/sign-in/email';

/**
 * Password sign-in rate limit (spec 5.1), kept in `rate_limit_hits` so every server instance
 * shares it. Keys are `ip:<address>` and `email:<normalized email>`; each allows 5 failures per
 * minute, then locks for 1 minute, doubling with each further lockout up to 15 minutes. While
 * either key is locked, every attempt is refused, even one with the right password. A success
 * clears the email key; the IP key stays, as many people can share one address.
 */
export class SignInLimiter {
  constructor(private readonly db: Db) {}

  async check(ip: string, email: string): Promise<{ allowed: boolean; retryAfterSec?: number }> {
    const locks = await this.db
      .select({
        retryAfterSec: sql<number>`ceil(extract(epoch from ${rateLimitHits.lockedUntil} - now()))::int`,
      })
      .from(rateLimitHits)
      .where(
        and(inArray(rateLimitHits.key, keys(ip, email)), gt(rateLimitHits.lockedUntil, sql`now()`)),
      );
    if (locks.length === 0) return { allowed: true };
    return { allowed: false, retryAfterSec: Math.max(...locks.map((l) => l.retryAfterSec)) };
  }

  async fail(ip: string, email: string): Promise<void> {
    for (const key of keys(ip, email)) await this.failKey(key);
  }

  async succeed(email: string): Promise<void> {
    await this.db.delete(rateLimitHits).where(eq(rateLimitHits.key, emailKey(email)));
  }

  /** Counts one failure under a row lock, so concurrent failures are all counted. */
  private failKey(key: string): Promise<void> {
    return withTx(this.db, async (tx) => {
      await tx.insert(rateLimitHits).values({ key }).onConflictDoNothing();
      const [row] = await tx
        .select({
          failures: rateLimitHits.failures,
          windowStart: rateLimitHits.windowStart,
          lockedUntil: rateLimitHits.lockedUntil,
          lockouts: rateLimitHits.lockouts,
          // The database clock, so every server instance measures time the same way.
          now: sql`now()`.mapWith(rateLimitHits.windowStart),
        })
        .from(rateLimitHits)
        .where(eq(rateLimitHits.key, key))
        .for('update');
      const now = row!.now.getTime();
      const windowExpired = row!.windowStart.getTime() <= now - WINDOW_MS;
      const levelExpired =
        windowExpired &&
        (row!.lockedUntil === null || row!.lockedUntil.getTime() <= now - LOCKOUT_LEVEL_RESET_MS);

      let failures = windowExpired ? 1 : row!.failures + 1;
      let lockouts = levelExpired ? 0 : row!.lockouts;
      let windowStart = windowExpired ? row!.now : row!.windowStart;
      let lockedUntil = row!.lockedUntil;
      if (failures >= MAX_FAILURES) {
        const seconds = Math.min(FIRST_LOCKOUT_SEC * 2 ** lockouts, MAX_LOCKOUT_SEC);
        lockedUntil = new Date(now + seconds * 1000);
        lockouts += 1;
        failures = 0;
        windowStart = row!.now;
      }
      await tx
        .update(rateLimitHits)
        .set({ failures, lockouts, windowStart, lockedUntil })
        .where(eq(rateLimitHits.key, key));
    });
  }
}

function emailKey(email: string): string {
  return `email:${normalizeEmail(email)}`;
}

function keys(ip: string, email: string): string[] {
  return [`ip:${ip}`, emailKey(email)];
}

/** The IP and email of a password sign-in request, or `undefined` for any other request. */
function signInAttempt(request: FastifyRequest): { ip: string; email: string } | undefined {
  if (request.method !== 'POST') return undefined;
  // The path Better Auth will route, so no spelling of it (`/api/auth/./sign-in/email`) slips by.
  if (authRequestUrl(request).pathname !== SIGN_IN_PATH) return undefined;
  const email = (request.body as { email?: unknown } | undefined)?.email;
  return typeof email === 'string' ? { ip: request.ip, email } : undefined;
}

/**
 * Applies `limiter` to `POST /api/auth/sign-in/email`: a `preHandler` refuses a locked IP or email
 * with `429` and `Retry-After`; before the answer is sent, a `200` clears the email key and a `401`
 * (wrong email or password) counts a failure. Other answers, such as `403` for an unverified
 * email, count neither way.
 */
export function applySignInLimiter(fastify: FastifyInstance, limiter: SignInLimiter): void {
  fastify.addHook('preHandler', async (request, reply) => {
    const attempt = signInAttempt(request);
    if (!attempt) return;
    const { allowed, retryAfterSec } = await limiter.check(attempt.ip, attempt.email);
    if (allowed) return;
    return reply
      .code(429)
      .header('retry-after', String(retryAfterSec))
      .send({
        error: {
          code: 'rate_limited',
          message: 'Too many failed sign-in attempts. Try again later.',
        },
      });
  });

  fastify.addHook('onSend', async (request, reply, payload) => {
    const attempt = signInAttempt(request);
    if (attempt && reply.statusCode === 200) await limiter.succeed(attempt.email);
    if (attempt && reply.statusCode === 401) await limiter.fail(attempt.ip, attempt.email);
    return payload;
  });
}
