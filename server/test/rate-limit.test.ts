import { request as httpRequest } from 'node:http';
import { like, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { SignInLimiter } from '../src/auth/rate-limit';
import { rateLimitHits } from '../src/db/schema';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, ownerDb, resetDb } from './helpers/db';
import { mailpit } from './helpers/mailpit';
import { signIn, signUpVerified } from './helpers/users';

let t: TestApp;

beforeAll(async () => {
  t = await startTestApp();
});

afterAll(async () => {
  await t?.close();
  await closeDbs();
});

beforeEach(async () => {
  await resetDb();
  await mailpit.clear();
});

/** Ages lockouts instead of waiting: every lock ends a second ago. */
async function endLockouts(): Promise<void> {
  await ownerDb().execute(
    sql`update rate_limit_hits set locked_until = now() - interval '1 second'
         where locked_until is not null`,
  );
}

describe('POST /api/auth/sign-in/email', () => {
  test('5 wrong passwords, then the 6th attempt (even correct) is 429 with retry-after >= 60', async () => {
    await signUpVerified(t, 'locked@example.com');
    for (let i = 0; i < 5; i++) {
      expect((await signIn(t, 'locked@example.com', 'wrong-password')).status).toBe(401);
    }

    const res = await signIn(t, 'locked@example.com');
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThanOrEqual(60);
    expect(await res.json()).toEqual({
      error: { code: 'rate_limited', message: expect.any(String) },
    });
  });

  test('after the lockout, a correct sign-in succeeds and clears the email key', async () => {
    await signUpVerified(t, 'locked@example.com');
    for (let i = 0; i < 5; i++) await signIn(t, 'locked@example.com', 'wrong-password');
    expect((await signIn(t, 'locked@example.com')).status).toBe(429);

    await endLockouts();
    expect((await signIn(t, 'locked@example.com')).status).toBe(200);

    const keys = await ownerDb().select({ key: rateLimitHits.key }).from(rateLimitHits);
    expect(keys.map((k) => k.key).filter((k) => k.startsWith('email:'))).toEqual([]);
    // The IP key is shared by everyone behind that address, so a success leaves it alone.
    expect(keys.some((k) => k.key.startsWith('ip:'))).toBe(true);
  });

  test('the email key ignores case and spacing', async () => {
    await signUpVerified(t, 'locked@example.com');
    for (const spelling of ['LOCKED@example.com', ' locked@EXAMPLE.com ', 'Locked@Example.com']) {
      await signIn(t, spelling, 'wrong-password');
    }
    const [row] = await ownerDb()
      .select()
      .from(rateLimitHits)
      .where(like(rateLimitHits.key, 'email:%'));
    expect(row).toMatchObject({ key: 'email:locked@example.com', failures: 3 });
  });
});

/**
 * A sign-in sent with `path` exactly as written: fetch would resolve `./` before sending, a raw
 * client need not.
 */
function rawSignIn(path: string, email: string, password: string): Promise<number> {
  const body = JSON.stringify({ email, password });
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      new URL(t.url),
      { method: 'POST', path, headers: { 'content-type': 'application/json' } },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode!));
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

describe('POST /api/auth/sign-in/email, spelled differently', () => {
  test('a path with dot segments, which Better Auth resolves, is limited too', async () => {
    await signUpVerified(t, 'locked@example.com');
    const path = '/api/auth/./sign-in/../sign-in/email';
    for (let i = 0; i < 5; i++) {
      expect(await rawSignIn(path, 'locked@example.com', 'wrong-password')).toBe(401);
    }
    expect(await rawSignIn(path, 'locked@example.com', 'correct-horse-battery')).toBe(429);
  });
});

describe('SignInLimiter', () => {
  const limiter = () => new SignInLimiter(appDb());

  async function failTimes(n: number, ip: string, email: string): Promise<void> {
    for (let i = 0; i < n; i++) await limiter().fail(ip, email);
  }

  test('5 failures per email lock that email from every IP', async () => {
    for (let i = 0; i < 5; i++) await limiter().fail(`10.0.0.${i}`, 'a@example.com');
    expect(await limiter().check('10.9.9.9', 'a@example.com')).toEqual({
      allowed: false,
      retryAfterSec: 60,
    });
    expect(await limiter().check('10.9.9.9', 'b@example.com')).toEqual({ allowed: true });
  });

  test('5 failures per IP lock that IP for every email', async () => {
    for (let i = 0; i < 5; i++) await limiter().fail('10.0.0.1', `user${i}@example.com`);
    expect((await limiter().check('10.0.0.1', 'fresh@example.com')).allowed).toBe(false);
    expect(await limiter().check('10.0.0.2', 'fresh@example.com')).toEqual({ allowed: true });
  });

  test('4 failures are allowed; failures older than a minute do not count', async () => {
    await failTimes(4, '10.0.0.1', 'a@example.com');
    expect(await limiter().check('10.0.0.1', 'a@example.com')).toEqual({ allowed: true });

    await ownerDb().execute(
      sql`update rate_limit_hits set window_start = now() - interval '61 seconds'`,
    );
    await failTimes(1, '10.0.0.1', 'a@example.com');
    expect(await limiter().check('10.0.0.1', 'a@example.com')).toEqual({ allowed: true });
  });

  test('each further lockout doubles, up to 15 minutes', async () => {
    const seen: number[] = [];
    for (let lockout = 0; lockout < 6; lockout++) {
      await failTimes(5, '10.0.0.1', 'a@example.com');
      const result = await limiter().check('10.0.0.1', 'a@example.com');
      expect(result.allowed).toBe(false);
      seen.push(result.retryAfterSec!);
      await endLockouts();
    }
    expect(seen).toEqual([60, 120, 240, 480, 900, 900]);
  });

  test('a success clears the email key only', async () => {
    await failTimes(5, '10.0.0.1', 'a@example.com');
    await limiter().succeed(' A@example.com');
    const keys = await ownerDb().select({ key: rateLimitHits.key }).from(rateLimitHits);
    expect(keys).toEqual([{ key: 'ip:10.0.0.1' }]);
    expect((await limiter().check('10.0.0.2', 'a@example.com')).allowed).toBe(true);
  });
});
