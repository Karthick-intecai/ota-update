import { eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { withTx, type Db, type Tx } from '../db/client';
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

/** A `rate_limit_hits` row as of now, with expired windows and reservations already dropped. */
interface KeyState {
  key: string;
  failures: number;
  inFlight: number;
  windowStart: Date;
  lockedUntil: Date | null;
  lockouts: number;
  reservedAt: Date | null;
  /** The database clock, so every server instance measures time the same way. */
  now: Date;
}

/**
 * Password sign-in rate limit (spec 5.1), kept in `rate_limit_hits` so every server instance
 * shares it. Keys are `ip:<address>` and `email:<normalized email>`; each allows 5 failures per
 * minute, then locks for 1 minute, doubling with each further lockout up to 15 minutes. While
 * either key is locked, every attempt is refused, even one with the right password. A success
 * clears the email key; the IP key stays, as many people can share one address.
 *
 * Attempts are reserved before the password is checked, so parallel requests cannot get around
 * the limit: `check` reserves one attempt on both keys under a row lock, and refuses when a key
 * is locked or its failures plus attempts in flight already reach 5. Each reservation then ends
 * in exactly one of `fail` (it was a wrong password: confirmed as a failure) or `release` (any
 * other answer: given back). A reservation that never ends, say because the process died, stops
 * counting once the key has had no new reservation for a minute.
 */
export class SignInLimiter {
  constructor(private readonly db: Db) {}

  /** Reserves one attempt for `ip` and `email`, or refuses with the seconds to wait. */
  check(ip: string, email: string): Promise<{ allowed: boolean; retryAfterSec?: number }> {
    return withTx(this.db, async (tx) => {
      // Always lock in the same (sorted) order, so two checks cannot deadlock.
      const states: KeyState[] = [];
      for (const key of keys(ip, email).sort()) states.push(await lockKey(tx, key));

      const waits = states.map((s) => {
        if (s.lockedUntil && s.lockedUntil > s.now) return secondsUntil(s.lockedUntil, s.now);
        if (s.failures + s.inFlight >= MAX_FAILURES) {
          // Full of attempts still being checked: they will lock the key or free a place.
          return secondsUntil(new Date(s.windowStart.getTime() + WINDOW_MS), s.now);
        }
        return 0;
      });
      if (waits.some((w) => w > 0)) return { allowed: false, retryAfterSec: Math.max(...waits) };

      for (const s of states) {
        await save(tx, { ...s, inFlight: s.inFlight + 1, reservedAt: s.now });
      }
      return { allowed: true };
    });
  }

  /** Confirms a reserved attempt as a failure (a wrong email or password) on both keys. */
  async fail(ip: string, email: string): Promise<void> {
    for (const key of keys(ip, email)) await this.failKey(key);
  }

  /** Gives a reserved attempt back on both keys: it was answered with anything but a failure. */
  async release(ip: string, email: string): Promise<void> {
    await this.db
      .update(rateLimitHits)
      .set({ inFlight: sql`greatest(${rateLimitHits.inFlight} - 1, 0)` })
      .where(inArray(rateLimitHits.key, keys(ip, email)));
  }

  async succeed(email: string): Promise<void> {
    await this.db.delete(rateLimitHits).where(eq(rateLimitHits.key, emailKey(email)));
  }

  /** Counts one failure under a row lock, so concurrent failures are all counted. */
  private failKey(key: string): Promise<void> {
    return withTx(this.db, async (tx) => {
      const s = await lockKey(tx, key);
      const next = { ...s, failures: s.failures + 1, inFlight: Math.max(s.inFlight - 1, 0) };
      if (next.failures >= MAX_FAILURES) {
        const seconds = Math.min(FIRST_LOCKOUT_SEC * 2 ** s.lockouts, MAX_LOCKOUT_SEC);
        next.lockedUntil = new Date(s.now.getTime() + seconds * 1000);
        next.lockouts = s.lockouts + 1;
        next.failures = 0;
        next.windowStart = s.now;
      }
      await save(tx, next);
    });
  }
}

/**
 * Locks `key`'s row (creating it if needed) until the transaction ends, and returns it as of now:
 * a window older than a minute no longer counts its failures, the lockout length starts again at
 * 1 minute once the last lockout ended 15 minutes ago, and reservations stop counting a minute
 * after the newest one.
 */
async function lockKey(tx: Tx, key: string): Promise<KeyState> {
  await tx.insert(rateLimitHits).values({ key }).onConflictDoNothing();
  const [row] = await tx
    .select({
      key: rateLimitHits.key,
      failures: rateLimitHits.failures,
      inFlight: rateLimitHits.inFlight,
      windowStart: rateLimitHits.windowStart,
      lockedUntil: rateLimitHits.lockedUntil,
      lockouts: rateLimitHits.lockouts,
      reservedAt: rateLimitHits.reservedAt,
      now: sql`now()`.mapWith(rateLimitHits.windowStart),
    })
    .from(rateLimitHits)
    .where(eq(rateLimitHits.key, key))
    .for('update');
  const s = row!;
  const now = s.now.getTime();
  const windowExpired = s.windowStart.getTime() <= now - WINDOW_MS;
  const levelExpired =
    windowExpired &&
    (s.lockedUntil === null || s.lockedUntil.getTime() <= now - LOCKOUT_LEVEL_RESET_MS);
  const reservationsExpired = s.reservedAt === null || s.reservedAt.getTime() <= now - WINDOW_MS;
  return {
    ...s,
    failures: windowExpired ? 0 : s.failures,
    windowStart: windowExpired ? s.now : s.windowStart,
    lockouts: levelExpired ? 0 : s.lockouts,
    inFlight: reservationsExpired ? 0 : s.inFlight,
  };
}

async function save(tx: Tx, s: KeyState): Promise<void> {
  await tx
    .update(rateLimitHits)
    .set({
      failures: s.failures,
      inFlight: s.inFlight,
      windowStart: s.windowStart,
      lockedUntil: s.lockedUntil,
      lockouts: s.lockouts,
      reservedAt: s.reservedAt,
    })
    .where(eq(rateLimitHits.key, s.key));
}

/** Whole seconds from `now` until `until`, at least 1. */
function secondsUntil(until: Date, now: Date): number {
  return Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000));
}

function emailKey(email: string): string {
  return `email:${normalizeEmail(email)}`;
}

function keys(ip: string, email: string): string[] {
  return [`ip:${ip}`, emailKey(email)];
}

/** The two-factor verify routes, limited like password sign-in. */
export const TWO_FACTOR_VERIFY_PATHS = new Set([
  '/api/auth/two-factor/verify-totp',
  '/api/auth/two-factor/verify-backup-code',
]);

export interface SignInLimiterOptions {
  /**
   * The email of the user whose sign-in is waiting for its second factor, read from the request's
   * signed two-factor cookie, or `undefined` when there is no such pending sign-in.
   */
  pendingSignInEmail?: (request: FastifyRequest) => Promise<string | undefined>;
}

interface Attempt {
  ip: string;
  email: string;
}

/**
 * The IP and email a sign-in step is limited by, or `undefined` for any other request: a
 * password sign-in by its `email`, a two-factor code by the email of the pending sign-in.
 */
async function attemptOf(
  request: FastifyRequest,
  options: SignInLimiterOptions,
): Promise<Attempt | undefined> {
  if (request.method !== 'POST') return undefined;
  // The path Better Auth will route, so no spelling of it (`/api/auth/./sign-in/email`) slips by.
  const path = authRequestUrl(request).pathname;
  if (path === SIGN_IN_PATH) {
    const email = (request.body as { email?: unknown } | undefined)?.email;
    return typeof email === 'string' ? { ip: request.ip, email } : undefined;
  }
  if (TWO_FACTOR_VERIFY_PATHS.has(path) && options.pendingSignInEmail) {
    const email = await options.pendingSignInEmail(request);
    return email ? { ip: request.ip, email } : undefined;
  }
  return undefined;
}

/**
 * True for Better Auth's answer to a right password when the user has two-factor on: `200` with
 * `twoFactorRedirect`, and no session yet. The sign-in is not complete, so it is no success.
 */
function asksForSecondFactor(payload: unknown): boolean {
  const text = Buffer.isBuffer(payload) ? payload.toString('utf8') : payload;
  if (typeof text !== 'string' || !text.includes('twoFactorRedirect')) return false;
  try {
    return (JSON.parse(text) as { twoFactorRedirect?: unknown }).twoFactorRedirect === true;
  } catch {
    return false;
  }
}

/**
 * Applies `limiter` to `POST /api/auth/sign-in/email` and, given `pendingSignInEmail`, to the
 * two-factor verify routes (keyed on the IP and the email of the pending sign-in). A `preHandler`
 * reserves an attempt, or refuses a locked or full IP or email with `429` and `Retry-After`.
 * Before the answer is sent, the reservation ends: a `401` (wrong email, password or code) is
 * confirmed as a failure; anything else gives it back, and a completed `200` also clears the
 * email key. A `200` that still asks for the second factor, or a `403` for an unverified email,
 * counts neither way.
 */
export function applySignInLimiter(
  fastify: FastifyInstance,
  limiter: SignInLimiter,
  options: SignInLimiterOptions = {},
): void {
  /** Requests holding a reservation, so each one ends exactly once (and a 429 holds none). */
  const reserved = new WeakMap<FastifyRequest, Attempt>();

  fastify.addHook('preHandler', async (request, reply) => {
    const attempt = await attemptOf(request, options);
    if (!attempt) return;
    const { allowed, retryAfterSec } = await limiter.check(attempt.ip, attempt.email);
    if (allowed) {
      reserved.set(request, attempt);
      return;
    }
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
    const attempt = reserved.get(request);
    if (!attempt) return payload;
    reserved.delete(request);
    if (reply.statusCode === 401) {
      await limiter.fail(attempt.ip, attempt.email);
    } else {
      await limiter.release(attempt.ip, attempt.email);
      if (reply.statusCode === 200 && !asksForSecondFactor(payload)) {
        await limiter.succeed(attempt.email);
      }
    }
    return payload;
  });
}
