import { createHmac } from 'node:crypto';
import { asc, eq, like, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { isFresh } from '../src/auth/fresh';
import { withTenant } from '../src/db/client';
import { createOrg } from '../src/db/definer';
import {
  auditEvents,
  rateLimitHits,
  securityEvents,
  session,
  twoFactor,
  user,
} from '../src/db/schema';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, ownerDb, resetDb } from './helpers/db';
import {
  FAKE_PROVIDER_ENV,
  fakeProviders,
  oauthSignIn,
  type FakeProviders,
} from './helpers/fake-providers';
import { mailpit } from './helpers/mailpit';
import { PASSWORD, request, sessionCookie, signIn, signUpVerified } from './helpers/users';

let t: TestApp;
let fake: FakeProviders;

beforeAll(async () => {
  fake = fakeProviders();
  t = await startTestApp(FAKE_PROVIDER_ENV);
});

afterAll(async () => {
  await t?.close();
  fake?.close();
  await closeDbs();
});

beforeEach(async () => {
  await resetDb();
  await mailpit.clear();
});

const VERIFY_TOTP = '/api/auth/two-factor/verify-totp';
const VERIFY_BACKUP_CODE = '/api/auth/two-factor/verify-backup-code';

// --- TOTP, computed the way an authenticator app does (RFC 6238: HMAC-SHA1, 30 s, 6 digits) ---

function base32Decode(text: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of text.replace(/=+$/, '').toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function totp(base32Secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = createHmac('sha1', base32Decode(base32Secret)).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0xf;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** A 6-digit code that is not valid now (the server accepts the previous, current and next). */
function wrongCode(base32Secret: string): string {
  const valid = [-30_000, 0, 30_000].map((d) => totp(base32Secret, Date.now() + d));
  return ['000000', '111111', '222222', '333333'].find((c) => !valid.includes(c))!;
}

// --- Flows ---

/** The `Cookie` value of a cookie a response sets, by the end of its name, or `''`. */
function setCookie(res: Response, suffix: string): string {
  const found = res.headers.getSetCookie().find((c) => c.split('=')[0]!.endsWith(suffix));
  return found && !/max-age=0/i.test(found) ? found.split(';')[0]! : '';
}

interface Enabled {
  /** The base32 secret from the TOTP URI, as an authenticator app reads it. */
  secret: string;
  backupCodes: string[];
  /** Enabling replaces the session: the new session cookie. */
  cookie: string;
}

/** Turns on two-factor: enable (TOTP URI and backup codes), then confirm with a first code. */
async function enableTwoFactor(cookie: string): Promise<Enabled> {
  const res = await request(t, '/api/auth/two-factor/enable', {
    body: { password: PASSWORD },
    cookie,
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { totpURI: string; backupCodes: string[] };
  const secret = new URL(body.totpURI).searchParams.get('secret')!;
  const confirm = await request(t, VERIFY_TOTP, { body: { code: totp(secret) }, cookie });
  expect(confirm.status).toBe(200);
  return { secret, backupCodes: body.backupCodes, cookie: sessionCookie(confirm) };
}

/** A verified user with two-factor on. */
async function twoFactorUser(email: string): Promise<Enabled & { userId: string }> {
  const { cookie, userId } = await signUpVerified(t, email);
  return { ...(await enableTwoFactor(cookie)), userId };
}

/** The password step of a sign-in with two-factor on: the pending sign-in's cookie. */
async function passwordStep(email: string): Promise<string> {
  const res = await signIn(t, email);
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ twoFactorRedirect: true, twoFactorMethods: ['totp'] });
  expect(setCookie(res, 'session_token')).toBe('');
  const cookie = setCookie(res, 'two_factor');
  expect(cookie).not.toBe('');
  return cookie;
}

/** Makes every session of the user `minutes` older, instead of waiting (Ruling R8). */
async function ageSessions(userId: string, minutes: number): Promise<void> {
  await ownerDb()
    .update(session)
    .set({ createdAt: sql`${session.createdAt} - make_interval(mins => ${minutes})` })
    .where(eq(session.userId, userId));
}

async function eventsOf(userId: string) {
  return ownerDb()
    .select()
    .from(securityEvents)
    .where(eq(securityEvents.userId, userId))
    .orderBy(asc(securityEvents.createdAt));
}

async function emailKey(email: string) {
  const [row] = await ownerDb()
    .select()
    .from(rateLimitHits)
    .where(eq(rateLimitHits.key, `email:${email}`));
  return row;
}

describe('isFresh', () => {
  test('a session is fresh for 15 minutes (900 s) after it was created', () => {
    const now = new Date('2026-12-25T12:00:00Z');
    const ago = (sec: number) => ({ createdAt: new Date(now.getTime() - sec * 1000) });
    expect(isFresh(ago(0), now)).toBe(true);
    expect(isFresh(ago(899), now)).toBe(true);
    expect(isFresh(ago(900), now)).toBe(false);
    expect(isFresh(ago(16 * 60), now)).toBe(false);
  });
});

describe('enabling two-factor', () => {
  test('with a fresh session, enabling returns a TOTP URI and 10 backup codes', async () => {
    const { cookie } = await signUpVerified(t, 'totp@example.com');
    const res = await request(t, '/api/auth/two-factor/enable', {
      body: { password: PASSWORD },
      cookie,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { totpURI: string; backupCodes: string[] };
    const uri = new URL(body.totpURI);
    expect(uri.protocol).toBe('otpauth:');
    expect(uri.host).toBe('totp');
    expect(uri.searchParams.get('issuer')).toBe('OTA');
    expect(uri.searchParams.get('secret')).toMatch(/^[A-Z2-7]{16,}$/);
    expect(body.backupCodes).toHaveLength(10);
    expect(new Set(body.backupCodes).size).toBe(10);
  });

  test('with a 16-minute-old session, enabling, disabling and changing the password are 403 reauth_required', async () => {
    const { cookie, userId } = await signUpVerified(t, 'stale@example.com');
    await ageSessions(userId, 16);

    const calls: [string, Record<string, unknown>][] = [
      ['/api/auth/two-factor/enable', { password: PASSWORD }],
      ['/api/auth/two-factor/disable', { password: PASSWORD }],
      ['/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'another-password' }],
    ];
    for (const [path, body] of calls) {
      const res = await request(t, path, { body, cookie });
      expect(res.status, path).toBe(403);
      expect(await res.json()).toEqual({
        error: { code: 'reauth_required', message: expect.any(String) },
      });
    }
    // Nothing changed: no two-factor row, and the password is the old one.
    expect(await ownerDb().select().from(twoFactor)).toEqual([]);
    expect((await signIn(t, 'stale@example.com')).status).toBe(200);
  });

  test('a fresh sign-in after that is allowed again', async () => {
    const { userId } = await signUpVerified(t, 'again@example.com');
    await ageSessions(userId, 16);
    const fresh = sessionCookie(await signIn(t, 'again@example.com'));
    const res = await request(t, '/api/auth/two-factor/enable', {
      body: { password: PASSWORD },
      cookie: fresh,
    });
    expect(res.status).toBe(200);
  });

  test('confirming the first code with a 16-minute-old session is 403 reauth_required', async () => {
    const { cookie, userId } = await signUpVerified(t, 'slow@example.com');
    const res = await request(t, '/api/auth/two-factor/enable', {
      body: { password: PASSWORD },
      cookie,
    });
    const secret = new URL(((await res.json()) as { totpURI: string }).totpURI).searchParams.get(
      'secret',
    )!;
    await ageSessions(userId, 16);

    const confirm = await request(t, VERIFY_TOTP, { body: { code: totp(secret) }, cookie });
    expect(confirm.status).toBe(403);
    expect(await confirm.json()).toMatchObject({ error: { code: 'reauth_required' } });
    const me = await request(t, '/v1/me', { cookie });
    expect(await me.json()).toMatchObject({ user: { twoFactorEnabled: false } });
  });
});

describe('signing in with two-factor on', () => {
  test('password sign-in asks for a code; a wrong code is rejected; a correct TOTP signs in', async () => {
    const { secret } = await twoFactorUser('2fa@example.com');

    const pending = await passwordStep('2fa@example.com');
    const wrong = await request(t, VERIFY_TOTP, {
      body: { code: wrongCode(secret) },
      cookie: pending,
    });
    expect(wrong.status).toBe(401);
    expect(setCookie(wrong, 'session_token')).toBe('');

    const right = await request(t, VERIFY_TOTP, { body: { code: totp(secret) }, cookie: pending });
    expect(right.status).toBe(200);
    const me = await request(t, '/v1/me', { cookie: sessionCookie(right) });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ user: { twoFactorEnabled: true } });
  });

  test('a backup code works once', async () => {
    const { backupCodes } = await twoFactorUser('backup@example.com');
    const code = backupCodes[3]!;

    const first = await request(t, VERIFY_BACKUP_CODE, {
      body: { code },
      cookie: await passwordStep('backup@example.com'),
    });
    expect(first.status).toBe(200);
    expect((await request(t, '/v1/me', { cookie: sessionCookie(first) })).status).toBe(200);

    const second = await request(t, VERIFY_BACKUP_CODE, {
      body: { code },
      cookie: await passwordStep('backup@example.com'),
    });
    expect(second.status).toBe(401);
    expect(setCookie(second, 'session_token')).toBe('');
  });

  describe('trusted devices', () => {
    /** A code sign-in with "trust this device": its session cookie and the trust cookie. */
    async function trustedSignIn(email: string, secret: string) {
      const res = await request(t, VERIFY_TOTP, {
        body: { code: totp(secret), trustDevice: true },
        cookie: await passwordStep(email),
      });
      expect(res.status).toBe(200);
      const trust = setCookie(res, 'trust_device');
      expect(trust).not.toBe('');
      return { trust, session: sessionCookie(res) };
    }

    /** A password sign-in sending `cookie`. */
    const signInWith = (email: string, cookie: string, password = PASSWORD) =>
      request(t, '/api/auth/sign-in/email', { body: { email, password }, cookie });

    test('trust this device: the next password sign-in in that browser skips the code', async () => {
      const { secret } = await twoFactorUser('trust@example.com');
      const { trust } = await trustedSignIn('trust@example.com', secret);

      const res = await signInWith('trust@example.com', trust);
      expect(res.status).toBe(200);
      expect(JSON.stringify(await res.json())).not.toContain('twoFactorRedirect');
      expect(setCookie(res, 'session_token')).not.toBe('');
      // The password is still needed: a wrong one with the trust cookie is refused.
      expect((await signInWith('trust@example.com', trust, 'wrong-password-1')).status).toBe(401);
    });

    test('without the trust cookie the code is asked again', async () => {
      const { secret } = await twoFactorUser('trust2@example.com');
      await trustedSignIn('trust2@example.com', secret);
      await passwordStep('trust2@example.com');
    });

    test('a password reset forgets trusted devices', async () => {
      const { secret } = await twoFactorUser('trust-reset@example.com');
      const { trust } = await trustedSignIn('trust-reset@example.com', secret);
      const redirectTo = `${t.config.dashboardUrl}/reset-password`;
      await request(t, '/api/auth/request-password-reset', {
        body: { email: 'trust-reset@example.com', redirectTo },
      });
      const mail = await mailpit.latestTo('trust-reset@example.com');
      const landing = await fetch(mailpit.linkIn(mail.text, '/api/auth/reset-password/'), {
        redirect: 'manual',
      });
      const token = new URL(landing.headers.get('location')!).searchParams.get('token')!;
      const reset = await request(t, '/api/auth/reset-password', {
        body: { token, newPassword: 'a-brand-new-password' },
      });
      expect(reset.status).toBe(200);

      const res = await signInWith('trust-reset@example.com', trust, 'a-brand-new-password');
      expect(await res.json()).toMatchObject({ twoFactorRedirect: true });
    });

    test('changing the password forgets trusted devices', async () => {
      const { secret } = await twoFactorUser('trust-change@example.com');
      const { trust, session: cookie } = await trustedSignIn('trust-change@example.com', secret);
      const change = await request(t, '/api/auth/change-password', {
        body: { currentPassword: PASSWORD, newPassword: 'a-changed-password' },
        cookie,
      });
      expect(change.status).toBe(200);

      const res = await signInWith('trust-change@example.com', trust, 'a-changed-password');
      expect(await res.json()).toMatchObject({ twoFactorRedirect: true });
    });

    test('turning two-factor off forgets trusted devices in every browser', async () => {
      const { secret } = await twoFactorUser('trust-off@example.com');
      const { trust } = await trustedSignIn('trust-off@example.com', secret);
      // Turned off from another browser (its own fresh code sign-in, no trust cookie).
      const other = await request(t, VERIFY_TOTP, {
        body: { code: totp(secret) },
        cookie: await passwordStep('trust-off@example.com'),
      });
      const off = await request(t, '/api/auth/two-factor/disable', {
        body: { password: PASSWORD },
        cookie: sessionCookie(other),
      });
      expect(off.status).toBe(200);
      // On again, with a new secret: the first browser must be asked for the code.
      const again = await request(t, '/api/auth/sign-in/email', {
        body: { email: 'trust-off@example.com', password: PASSWORD },
      });
      await enableTwoFactor(sessionCookie(again));

      const res = await signInWith('trust-off@example.com', trust);
      expect(await res.json()).toMatchObject({ twoFactorRedirect: true });
    });

    test('POST /v1/me/trusted-devices/forget forgets them and records the event', async () => {
      const { secret, userId } = await twoFactorUser('trust-forget@example.com');
      const { trust, session: cookie } = await trustedSignIn('trust-forget@example.com', secret);
      const forget = await request(t, '/v1/me/trusted-devices/forget', {
        method: 'POST',
        cookie,
      });
      expect(forget.status).toBe(200);
      expect(await forget.json()).toEqual({ forgotten: 1 });

      const res = await signInWith('trust-forget@example.com', trust);
      expect(await res.json()).toMatchObject({ twoFactorRedirect: true });
      const actions = (await eventsOf(userId)).map((e) => e.action);
      expect(actions).toContain('two_factor.trusted_devices_forgotten');
    });

    test('a Google sign-in from a trusted browser skips the code', async () => {
      const { secret, userId } = await twoFactorUser('trust-google@example.com');
      const { trust } = await trustedSignIn('trust-google@example.com', secret);
      fake.setNextUser('google', {
        sub: 'g-trust',
        email: 'trust-google@example.com',
        emailVerified: true,
        name: 'Trusted',
      });
      const res = await fetchOAuthCallback(trust);
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).not.toBe(`${t.config.dashboardUrl}/two-factor`);
      expect(setCookie(res, 'two_factor')).toBe('');
      const me = await request(t, '/v1/me', { cookie: sessionCookie(res) });
      expect(await me.json()).toMatchObject({ user: { id: userId } });
      // Renewed: a fresh trust cookie replaces the one sent.
      const renewed = setCookie(res, 'trust_device');
      expect(renewed).not.toBe('');
      expect(renewed).not.toBe(trust);
      const last = (await eventsOf(userId)).at(-1);
      expect([last?.action, last?.details]).toEqual(['signin.succeeded', { method: 'google' }]);
    });

    test("another user's trust cookie does not skip the code on a Google sign-in", async () => {
      const a = await twoFactorUser('trust-a@example.com');
      const { trust } = await trustedSignIn('trust-a@example.com', a.secret);
      await twoFactorUser('trust-b@example.com');
      fake.setNextUser('google', {
        sub: 'g-b',
        email: 'trust-b@example.com',
        emailVerified: true,
        name: 'B',
      });
      const res = await fetchOAuthCallback(trust);
      expect(res.headers.get('location')).toBe(`${t.config.dashboardUrl}/two-factor`);
      expect(setCookie(res, 'session_token')).toBe('');
    });

    test('generating new backup codes records the event, with no codes in it', async () => {
      const { userId, cookie } = await twoFactorUser('codes-event@example.com');
      const res = await request(t, '/api/auth/two-factor/generate-backup-codes', {
        body: { password: PASSWORD },
        cookie,
      });
      expect(res.status).toBe(200);
      const codes = ((await res.json()) as { backupCodes: string[] }).backupCodes;
      expect(codes).toHaveLength(10);
      const event = (await eventsOf(userId)).find(
        (e) => e.action === 'two_factor.backup_codes_regenerated',
      );
      expect(event?.details).toEqual({});
      expect(JSON.stringify(event)).not.toContain(codes[0]!);
    });
  });

  test('a Google sign-in asks for the code too, then the code signs in', async () => {
    const { secret, userId } = await twoFactorUser('social@example.com');
    fake.setNextUser('google', {
      sub: 'g-social',
      email: 'social@example.com',
      emailVerified: true,
      name: 'Social',
    });
    const res = await fetchOAuthCallback();

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`${t.config.dashboardUrl}/two-factor`);
    expect(setCookie(res, 'session_token')).toBe('');
    const pending = setCookie(res, 'two_factor');
    expect(pending).not.toBe('');
    // The session the callback created was removed with the cookie.
    const sessions = await ownerDb().select().from(session).where(eq(session.userId, userId));
    expect(sessions).toHaveLength(1); // only the session that enabled two-factor

    const right = await request(t, VERIFY_TOTP, { body: { code: totp(secret) }, cookie: pending });
    expect(right.status).toBe(200);
    const me = await request(t, '/v1/me', { cookie: sessionCookie(right) });
    expect(await me.json()).toMatchObject({ user: { id: userId } });
  });

  test('a Google ID-token sign-in asks for the code too', async () => {
    await twoFactorUser('onetap@example.com');
    const res = await request(t, '/api/auth/sign-in/social', {
      body: {
        provider: 'google',
        idToken: {
          token: fake.googleIdToken({
            sub: 'g-onetap',
            email: 'onetap@example.com',
            emailVerified: true,
            name: 'One Tap',
          }),
        },
      },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ twoFactorRedirect: true, twoFactorMethods: ['totp'] });
    expect(setCookie(res, 'session_token')).toBe('');
    expect(setCookie(res, 'two_factor')).not.toBe('');
  });

  test('a Google sign-in of a user without two-factor is unchanged', async () => {
    fake.setNextUser('google', {
      sub: 'g-plain',
      email: 'plain@example.com',
      emailVerified: true,
      name: 'Plain',
    });
    const result = await oauthSignIn(t, 'google');
    expect(result.status).toBe(302);
    expect(result.location).toBe(`${t.config.dashboardUrl}/`);
    expect(result.cookie).not.toBe('');
  });
});

/** Runs the Google redirect flow and returns the raw callback response. */
async function fetchOAuthCallback(extraCookie?: string): Promise<Response> {
  const start = await request(t, '/api/auth/sign-in/social', {
    body: { provider: 'google', callbackURL: `${t.config.dashboardUrl}/` },
  });
  const authorizationUrl = new URL(start.headers.get('location')!);
  const stateCookie = start.headers
    .getSetCookie()
    .map((c) => c.split(';')[0]!)
    .filter((c) => c.includes('state='))
    .join('; ');
  const callback = new URL(authorizationUrl.searchParams.get('redirect_uri')!);
  callback.searchParams.set('code', `code-${Math.random().toString(36).slice(2)}`);
  callback.searchParams.set('state', authorizationUrl.searchParams.get('state')!);
  const cookie = extraCookie ? `${stateCookie}; ${extraCookie}` : stateCookie;
  return fetch(callback, { headers: { cookie }, redirect: 'manual' });
}

describe('stored two-factor secrets (server/docs/auth-secrets.md)', () => {
  test('the two_factor row holds neither the TOTP secret nor any backup code in plain form', async () => {
    const { secret, backupCodes, userId } = await twoFactorUser('secret@example.com');
    const [row] = await ownerDb().select().from(twoFactor).where(eq(twoFactor.userId, userId));
    expect(row).toBeDefined();
    const raw = base32Decode(secret).toString('utf8');
    expect(row!.secret).not.toContain(secret);
    expect(row!.secret).not.toContain(raw);
    expect(row!.secret.toUpperCase()).not.toContain(secret);
    for (const code of backupCodes) {
      expect(row!.backupCodes).not.toContain(code);
      expect(row!.backupCodes).not.toContain(code.replace('-', ''));
    }
  });
});

describe('rate limit and two-factor', () => {
  test('a sign-in counts as a success only once complete: 4 wrong, right (code asked), 1 wrong, then 429', async () => {
    await twoFactorUser('count@example.com');
    for (let i = 0; i < 4; i++) {
      expect((await signIn(t, 'count@example.com', 'wrong-password')).status).toBe(401);
    }
    await passwordStep('count@example.com');
    expect((await signIn(t, 'count@example.com', 'wrong-password')).status).toBe(401);

    const res = await signIn(t, 'count@example.com');
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({
      error: { code: 'rate_limited', message: expect.any(String) },
    });
  });

  test.each([
    ['verify-totp', VERIFY_TOTP],
    ['verify-backup-code', VERIFY_BACKUP_CODE],
  ])('the email key is cleared only by a completed sign-in (%s)', async (_name, path) => {
    const { secret, backupCodes } = await twoFactorUser('clear@example.com');
    for (let i = 0; i < 3; i++) await signIn(t, 'clear@example.com', 'wrong-password');
    const pending = await passwordStep('clear@example.com');
    expect(await emailKey('clear@example.com')).toMatchObject({ failures: 3, inFlight: 0 });

    const code = path === VERIFY_TOTP ? totp(secret) : backupCodes[0]!;
    const res = await request(t, path, { body: { code }, cookie: pending });
    expect(res.status).toBe(200);
    expect(await emailKey('clear@example.com')).toBeUndefined();
  });

  test.each([
    ['verify-totp', VERIFY_TOTP],
    ['verify-backup-code', VERIFY_BACKUP_CODE],
  ])(
    '%s: 5 wrong codes, then the 6th (even correct) is 429 with retry-after >= 60',
    async (_name, path) => {
      const { secret, backupCodes } = await twoFactorUser('guess@example.com');
      const pending = await passwordStep('guess@example.com');
      const wrong = path === VERIFY_TOTP ? wrongCode(secret) : 'aaaaa-bbbbb';
      for (let i = 0; i < 5; i++) {
        expect((await request(t, path, { body: { code: wrong }, cookie: pending })).status).toBe(
          401,
        );
      }

      const right = path === VERIFY_TOTP ? totp(secret) : backupCodes[0]!;
      const res = await request(t, path, { body: { code: right }, cookie: pending });
      expect(res.status).toBe(429);
      expect(Number(res.headers.get('retry-after'))).toBeGreaterThanOrEqual(60);
      expect(await res.json()).toEqual({
        error: { code: 'rate_limited', message: expect.any(String) },
      });
      // The wrong codes counted against the IP key and the pending user's email key.
      const keys = await ownerDb().select().from(rateLimitHits);
      const email = keys.find((k) => k.key === 'email:guess@example.com');
      const ip = keys.find((k) => k.key.startsWith('ip:'));
      expect(email?.lockedUntil).not.toBeNull();
      expect(ip?.lockedUntil).not.toBeNull();
    },
  );

  test('a verify request without a pending sign-in is not limited by any email key', async () => {
    const res = await request(t, VERIFY_TOTP, { body: { code: '123456' } });
    expect(res.status).toBe(401);
    expect(
      await ownerDb().select().from(rateLimitHits).where(like(rateLimitHits.key, 'email:%')),
    ).toEqual([]);
  });
});

describe('security events', () => {
  test('sign-in success and failure each write a security event, mirrored into each org of the user', async () => {
    const { userId } = await signUpVerified(t, 'events@example.com');
    const { orgId: acme } = await createOrg(appDb(), userId, 'Acme', 'acme');
    const { orgId: beta } = await createOrg(appDb(), userId, 'Beta', 'beta');
    await ownerDb().execute(sql`truncate security_events, audit_events`);

    expect((await signIn(t, 'events@example.com', 'wrong-password')).status).toBe(401);
    expect(
      (
        await request(t, '/api/auth/sign-in/email', {
          body: { email: 'events@example.com', password: PASSWORD },
          headers: { 'user-agent': 'events-test/1.0' },
        })
      ).status,
    ).toBe(200);

    const events = await eventsOf(userId);
    expect(events.map((e) => [e.action, e.details])).toEqual([
      ['signin.failed', { method: 'password' }],
      ['signin.succeeded', { method: 'password' }],
    ]);
    expect(events[0]!.ip).toEqual(expect.any(String));
    expect(events[1]!.userAgent).toBe('events-test/1.0');

    for (const orgId of [acme, beta]) {
      const audit = await withTenant(ownerDb(), orgId, (tx) =>
        tx.select().from(auditEvents).orderBy(asc(auditEvents.createdAt)),
      );
      expect(audit.map((a) => [a.action, a.targetType, a.targetId])).toEqual([
        ['security.signin.failed', 'user', userId],
        ['security.signin.succeeded', 'user', userId],
      ]);
      expect(audit[1]!.actor).toEqual({ type: 'user', userId });
      expect(audit[1]!.userAgent).toBe('events-test/1.0');
    }
  });

  test('a wrong password for an unknown email writes no event', async () => {
    expect((await signIn(t, 'nobody@example.com', 'wrong-password')).status).toBe(401);
    expect(await ownerDb().select().from(securityEvents)).toEqual([]);
  });

  test('two-factor: enabled, a wrong and a right code, a backup code and disabling are recorded', async () => {
    const { secret, backupCodes, userId } = await twoFactorUser('2fa-events@example.com');
    let pending = await passwordStep('2fa-events@example.com');
    await request(t, VERIFY_TOTP, { body: { code: wrongCode(secret) }, cookie: pending });
    await request(t, VERIFY_TOTP, { body: { code: totp(secret) }, cookie: pending });
    pending = await passwordStep('2fa-events@example.com');
    const viaBackup = await request(t, VERIFY_BACKUP_CODE, {
      body: { code: backupCodes[0]! },
      cookie: pending,
    });
    const disable = await request(t, '/api/auth/two-factor/disable', {
      body: { password: PASSWORD },
      cookie: sessionCookie(viaBackup),
    });
    expect(disable.status).toBe(200);

    const events = await eventsOf(userId);
    expect(events.map((e) => [e.action, e.details])).toEqual([
      ['signin.succeeded', { method: 'password' }],
      ['two_factor.enabled', {}],
      ['signin.failed', { method: 'totp' }],
      ['signin.succeeded', { method: 'totp' }],
      ['signin.succeeded', { method: 'backup_code' }],
      ['two_factor.disabled', {}],
    ]);
  });

  test('a GitHub sign-in is recorded with its provider', async () => {
    fake.setNextUser('github', {
      sub: '99',
      email: 'gh@example.com',
      emailVerified: true,
      name: 'GH',
    });
    const result = await oauthSignIn(t, 'github');
    const events = await eventsOf(result.userId);
    expect(events.map((e) => [e.action, e.details])).toEqual([
      ['signin.succeeded', { method: 'github' }],
    ]);
  });

  test('changing and resetting the password are recorded', async () => {
    const { cookie, userId } = await signUpVerified(t, 'pw@example.com');
    const change = await request(t, '/api/auth/change-password', {
      body: { currentPassword: PASSWORD, newPassword: 'a-changed-password' },
      cookie,
    });
    expect(change.status).toBe(200);

    await request(t, '/api/auth/request-password-reset', {
      body: { email: 'pw@example.com', redirectTo: `${t.config.dashboardUrl}/reset-password` },
    });
    const link = mailpit.linkIn(
      (await mailpit.latestTo('pw@example.com')).text,
      '/api/auth/reset-password/',
    );
    const token = new URL(link).pathname.split('/').pop()!;
    const reset = await request(t, '/api/auth/reset-password', {
      body: { token, newPassword: 'a-reset-password' },
    });
    expect(reset.status).toBe(200);

    const actions = (await eventsOf(userId)).map((e) => e.action);
    expect(actions).toEqual(['signin.succeeded', 'password.changed', 'password.reset']);
  });
});

describe('GET /v1/me/security-events', () => {
  /** `count` events for the user, the n-th one n seconds old, with `details.n = n`. */
  async function seedEvents(userId: string, count: number): Promise<void> {
    await ownerDb().execute(sql`
      insert into security_events (user_id, action, details, created_at)
      select ${userId}, 'signin.succeeded', jsonb_build_object('n', n), now() - make_interval(secs => n)
        from generate_series(1, ${count}) as n`);
  }

  test('newest first, 50 per page by default, and the cursor walks every event once', async () => {
    const { cookie, userId } = await signUpVerified(t, 'pages@example.com');
    await ownerDb().execute(sql`truncate security_events`);
    await seedEvents(userId, 120);
    const other = await signUpVerified(t, 'other@example.com');
    await seedEvents(other.userId, 3);

    const seen: number[] = [];
    let cursor: string | null = null;
    const sizes: number[] = [];
    do {
      const query: string = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
      const res = await request(t, `/v1/me/security-events${query}`, { cookie });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        items: { id: string; action: string; details: { n: number }; createdAt: string }[];
        nextCursor: string | null;
      };
      sizes.push(body.items.length);
      seen.push(...body.items.map((i) => i.details.n));
      cursor = body.nextCursor;
    } while (cursor);

    expect(sizes).toEqual([50, 50, 20]);
    expect(seen).toEqual(Array.from({ length: 120 }, (_, i) => i + 1));
  });

  test('limit sets the page size, up to 200; outside 1..200 it is 422 validation_failed', async () => {
    const { cookie, userId } = await signUpVerified(t, 'limit@example.com');
    await seedEvents(userId, 5);
    const page = await request(t, '/v1/me/security-events?limit=2', { cookie });
    const body = (await page.json()) as { items: unknown[]; nextCursor: string | null };
    expect(body.items).toHaveLength(2);
    expect(body.nextCursor).not.toBeNull();

    for (const bad of ['0', '201', 'abc']) {
      const res = await request(t, `/v1/me/security-events?limit=${bad}`, { cookie });
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({
        error: {
          code: 'validation_failed',
          message: expect.any(String),
          fields: [{ path: 'limit', message: expect.any(String) }],
        },
      });
    }
    const badCursor = await request(t, '/v1/me/security-events?cursor=not-a-cursor', { cookie });
    expect(badCursor.status).toBe(422);
  });

  test('items carry the action, IP, user agent, details and time; no session is 401', async () => {
    const { cookie } = await signUpVerified(t, 'item@example.com');
    const res = await request(t, '/v1/me/security-events', { cookie });
    const body = (await res.json()) as { items: unknown[] };
    expect(body.items).toEqual([
      {
        id: expect.any(String),
        action: 'signin.succeeded',
        ip: expect.any(String),
        userAgent: expect.any(String),
        details: { method: 'password' },
        createdAt: expect.any(String),
      },
    ]);

    const anonymous = await request(t, '/v1/me/security-events');
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toEqual({
      error: { code: 'unauthenticated', message: expect.any(String) },
    });
  });
});

describe('/v1/me/sessions', () => {
  test('lists the user’s sessions, marking the current one, without tokens', async () => {
    const { cookie, userId } = await signUpVerified(t, 'list@example.com');
    await signIn(t, 'list@example.com');
    await signUpVerified(t, 'someone@example.com');

    const res = await request(t, '/v1/me/sessions', { cookie });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: Record<string, unknown>[] };
    const rows = await ownerDb().select().from(session).where(eq(session.userId, userId));
    expect(body.items).toHaveLength(2);
    expect(body.items.map((s) => s.id).sort()).toEqual(rows.map((r) => r.id).sort());
    expect(body.items.filter((s) => s.current)).toHaveLength(1);
    for (const item of body.items) {
      expect(Object.keys(item).sort()).toEqual(
        ['createdAt', 'current', 'expiresAt', 'id', 'ipAddress', 'updatedAt', 'userAgent'].sort(),
      );
    }
    expect(JSON.stringify(body)).not.toContain(rows[0]!.token);
    expect(JSON.stringify(body)).not.toContain(rows[1]!.token);
  });

  test('revoking a session: 204, its cookie then gets 401, the other session still works', async () => {
    const { cookie: keep, userId } = await signUpVerified(t, 'revoke@example.com');
    const revokedCookie = sessionCookie(await signIn(t, 'revoke@example.com'));
    const current = (await (
      await request(t, '/v1/me/sessions', { cookie: revokedCookie })
    ).json()) as { items: { id: string; current: boolean }[] };
    const target = current.items.find((s) => s.current)!.id;

    const res = await request(t, `/v1/me/sessions/${target}`, { method: 'DELETE', cookie: keep });
    expect(res.status).toBe(204);
    expect((await request(t, '/v1/me', { cookie: revokedCookie })).status).toBe(401);
    expect((await request(t, '/v1/me', { cookie: keep })).status).toBe(200);

    const events = await eventsOf(userId);
    expect(events.at(-1)).toMatchObject({
      action: 'session.revoked',
      details: { sessionId: target },
    });
  });

  test('another user’s session, or an unknown one, is 404 and is not revoked', async () => {
    const { cookie } = await signUpVerified(t, 'mine@example.com');
    const theirs = await signUpVerified(t, 'theirs@example.com');
    const [their] = await ownerDb().select().from(session).where(eq(session.userId, theirs.userId));

    for (const id of [their!.id, 'no-such-session']) {
      const res = await request(t, `/v1/me/sessions/${id}`, { method: 'DELETE', cookie });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({
        error: { code: 'not_found', message: expect.any(String) },
      });
    }
    expect((await request(t, '/v1/me', { cookie: theirs.cookie })).status).toBe(200);
    const revoked = await ownerDb()
      .select()
      .from(securityEvents)
      .where(eq(securityEvents.action, 'session.revoked'));
    expect(revoked).toEqual([]);
  });

  test('without a session it is 401', async () => {
    expect((await request(t, '/v1/me/sessions')).status).toBe(401);
    expect((await request(t, '/v1/me/sessions/x', { method: 'DELETE' })).status).toBe(401);
  });
});

describe('two-factor without a password, and the once-per-account prompt', () => {
  test('a Google-only user can enable two-factor without a password', async () => {
    fake.setNextUser('google', {
      sub: 'g-only',
      email: 'google-only@example.com',
      emailVerified: true,
      name: 'Google Only',
    });
    const { cookie } = await oauthSignIn(t, 'google');
    expect(cookie).not.toBe('');
    const res = await request(t, '/api/auth/two-factor/enable', { body: {}, cookie });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { totpURI: string }).totpURI).toMatch(/^otpauth:\/\/totp\//);
  });

  test('/v1/me shows hasPassword: true for a password account, false for a Google-only one', async () => {
    const { cookie } = await signUpVerified(t, 'has-password@example.com');
    expect(await (await request(t, '/v1/me', { cookie })).json()).toMatchObject({
      user: { hasPassword: true },
    });
    fake.setNextUser('google', {
      sub: 'g-only-2',
      email: 'google-only-2@example.com',
      emailVerified: true,
      name: 'Google Only',
    });
    const google = await oauthSignIn(t, 'google');
    expect(await (await request(t, '/v1/me', { cookie: google.cookie })).json()).toMatchObject({
      user: { hasPassword: false },
    });
  });

  test('a password account cannot enable two-factor without its password', async () => {
    const { cookie } = await signUpVerified(t, 'needs-password@example.com');
    const res = await request(t, '/api/auth/two-factor/enable', { body: {}, cookie });
    expect(res.status).toBe(400);
  });

  test('/v1/me shows twoFactorPrompted false, then true after POST /v1/me/two-factor-prompt; a second POST keeps the first time', async () => {
    const { cookie, userId } = await signUpVerified(t, 'prompt@example.com');
    const before = await request(t, '/v1/me', { cookie });
    expect(await before.json()).toMatchObject({ user: { twoFactorPrompted: false } });

    const first = await request(t, '/v1/me/two-factor-prompt', { method: 'POST', cookie });
    expect(first.status).toBe(204);
    const after = await request(t, '/v1/me', { cookie });
    expect(await after.json()).toMatchObject({ user: { twoFactorPrompted: true } });

    const [row1] = await ownerDb().select().from(user).where(eq(user.id, userId));
    await request(t, '/v1/me/two-factor-prompt', { method: 'POST', cookie });
    const [row2] = await ownerDb().select().from(user).where(eq(user.id, userId));
    expect(row1!.twoFactorPromptedAt).not.toBeNull();
    expect(row2!.twoFactorPromptedAt).toEqual(row1!.twoFactorPromptedAt);
  });
});
