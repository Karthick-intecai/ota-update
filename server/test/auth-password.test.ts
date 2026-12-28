import { count, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createOrg } from '../src/db/definer';
import { account, user, verification } from '../src/db/schema';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, ownerDb, resetDb } from './helpers/db';
import { mailpit } from './helpers/mailpit';
import {
  PASSWORD,
  request,
  sessionCookie,
  sessionCookieFor,
  signIn,
  signUp,
  signUpVerified,
  verifyEmail,
} from './helpers/users';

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

/** Every value stored in the verification table, as text. */
async function verificationText(): Promise<string> {
  const rows = await ownerDb().select().from(verification);
  return JSON.stringify(rows);
}

describe('sign-up and email verification', () => {
  test('sign-up sends a verification email; before verifying, /v1/me is 403 email_unverified', async () => {
    const res = await signUp(t, 'new@example.com');
    expect(res.status).toBe(200);
    const { user: created } = (await res.json()) as { user: { id: string } };

    const mail = await mailpit.latestTo('new@example.com');
    expect(mail.subject).toMatch(/verify/i);
    const link = mailpit.linkIn(mail.text, '/api/auth/verify-email');
    expect(new URL(link).origin).toBe(t.url);

    // Password sign-in is refused until the email is verified…
    expect((await signIn(t, 'new@example.com')).status).toBe(403);
    // …and a session of an unverified user (as an OAuth sign-in with an unverified email would
    // have) is refused by /v1/me.
    const cookie = await sessionCookieFor(t, created.id);
    const me = await request(t, '/v1/me', { cookie });
    expect(me.status).toBe(403);
    expect(await me.json()).toEqual({
      error: { code: 'email_unverified', message: expect.any(String) },
    });
  });

  test('following the link verifies the email, and /v1/me is 200', async () => {
    await signUp(t, 'new@example.com');
    const verified = await verifyEmail(t, 'new@example.com');
    expect(verified.status).toBeLessThan(400);

    const [row] = await ownerDb().select().from(user).where(eq(user.email, 'new@example.com'));
    expect(row?.emailVerified).toBe(true);

    const signInRes = await signIn(t, 'new@example.com');
    expect(signInRes.status).toBe(200);
    const me = await request(t, '/v1/me', { cookie: sessionCookie(signInRes) });
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({
      user: {
        id: row!.id,
        email: 'new@example.com',
        name: 'Test User',
        emailVerified: true,
        twoFactorEnabled: false,
        twoFactorPrompted: false,
        hasPassword: true,
      },
      orgs: [],
    });
  });

  test('/v1/me lists the organizations the user belongs to, with the role in each', async () => {
    const { cookie, userId } = await signUpVerified(t, 'member@example.com');
    await createOrg(appDb(), userId, 'Acme Inc', 'acme');
    await createOrg(appDb(), userId, 'Beta Corp', 'beta');

    const me = await request(t, '/v1/me', { cookie });
    expect(me.status).toBe(200);
    const body = (await me.json()) as { orgs: unknown };
    expect(body.orgs).toEqual([
      { slug: 'acme', name: 'Acme Inc', role: 'owner' },
      { slug: 'beta', name: 'Beta Corp', role: 'owner' },
    ]);
  });

  test('/v1/me without a session, or with a forged one, is 401 unauthenticated', async () => {
    for (const cookie of [undefined, 'better-auth.session_token=forged.value']) {
      const me = await request(t, '/v1/me', { cookie });
      expect(me.status).toBe(401);
      expect(await me.json()).toEqual({
        error: { code: 'unauthenticated', message: expect.any(String) },
      });
    }
  });

  test('email case and spacing are normalized: one user, sign-in with the plain form works', async () => {
    expect((await signUp(t, ' User@Example.COM ')).status).toBe(200);
    await verifyEmail(t, 'user@example.com');

    expect((await signIn(t, 'user@example.com')).status).toBe(200);
    expect((await signIn(t, '  USER@example.com')).status).toBe(200);
    // A second sign-up with another spelling creates nothing.
    await signUp(t, 'user@EXAMPLE.com ');

    const rows = await ownerDb().select({ email: user.email }).from(user);
    expect(rows).toEqual([{ email: 'user@example.com' }]);
  });
});

describe('passwords', () => {
  test('a 9-character password is 422 validation_failed; 129 characters too', async () => {
    for (const password of ['123456789', 'x'.repeat(129)]) {
      const res = await signUp(t, 'short@example.com', password);
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({
        error: {
          code: 'validation_failed',
          message: expect.any(String),
          fields: [{ path: 'password', message: expect.any(String) }],
        },
      });
    }
    const [{ value }] = (await ownerDb().select({ value: count() }).from(user)) as [
      { value: number },
    ];
    expect(value).toBe(0);
  });

  test('the password is stored as an argon2id hash with the required parameters, never plain', async () => {
    await signUp(t, 'hash@example.com');
    const [credential] = await ownerDb()
      .select({ password: account.password })
      .from(account)
      .where(eq(account.providerId, 'credential'));
    expect(credential?.password).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);

    const everything = await ownerDb().execute(
      sql`select row_to_json(u)::text as u, row_to_json(a)::text as a
            from "user" u join account a on a.user_id = u.id`,
    );
    expect(JSON.stringify(everything.rows)).not.toContain(PASSWORD);
  });
});

describe('password reset', () => {
  test('same answer for known and unknown emails; the link resets once and revokes sessions', async () => {
    const { cookie: oldCookie } = await signUpVerified(t, 'reset@example.com');
    const redirectTo = `${t.config.dashboardUrl}/reset-password`;

    const known = await request(t, '/api/auth/request-password-reset', {
      body: { email: 'reset@example.com', redirectTo },
    });
    const unknown = await request(t, '/api/auth/request-password-reset', {
      body: { email: 'nobody@example.com', redirectTo },
    });
    expect(unknown.status).toBe(known.status);
    expect(await unknown.text()).toBe(await known.text());
    expect(known.status).toBe(200);
    expect(await mailpit.countTo('nobody@example.com')).toBe(0);

    const mail = await mailpit.latestTo('reset@example.com');
    expect(mail.subject).toMatch(/reset/i);
    const link = mailpit.linkIn(mail.text, '/api/auth/reset-password/');

    // The emailed link redirects to the dashboard's reset page with the token.
    const landing = await fetch(link, { redirect: 'manual' });
    expect(landing.status).toBe(302);
    const location = new URL(landing.headers.get('location')!);
    expect(`${location.origin}${location.pathname}`).toBe(redirectTo);
    const token = location.searchParams.get('token')!;
    expect(token).toBeTruthy();

    const reset = await request(t, '/api/auth/reset-password', {
      body: { token, newPassword: 'a-brand-new-password' },
    });
    expect(reset.status).toBe(200);

    // Every earlier session is revoked; only the new password works.
    expect((await request(t, '/v1/me', { cookie: oldCookie })).status).toBe(401);
    expect((await signIn(t, 'reset@example.com')).status).toBe(401);
    expect((await signIn(t, 'reset@example.com', 'a-brand-new-password')).status).toBe(200);

    // Single use: the row is gone and the same link no longer works.
    expect(await ownerDb().select().from(verification)).toEqual([]);
    const again = await request(t, '/api/auth/reset-password', {
      body: { token, newPassword: 'yet-another-password' },
    });
    expect(again.status).toBe(400);
    expect((await signIn(t, 'reset@example.com', 'a-brand-new-password')).status).toBe(200);
  });

  test('a reset password under 10 characters is 422', async () => {
    await signUpVerified(t, 'reset@example.com');
    await request(t, '/api/auth/request-password-reset', { body: { email: 'reset@example.com' } });
    const link = mailpit.linkIn(
      (await mailpit.latestTo('reset@example.com')).text,
      '/api/auth/reset-password/',
    );
    const token = new URL(link).pathname.split('/').pop()!;
    const res = await request(t, '/api/auth/reset-password', {
      body: { token, newPassword: 'short' },
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      error: { code: 'validation_failed', fields: [{ path: 'newPassword' }] },
    });
  });
});

describe('stored verification values (server/docs/auth-secrets.md)', () => {
  test('no verification row holds the raw token of an emailed link', async () => {
    await signUp(t, 'secret@example.com');
    const verifyLink = mailpit.linkIn(
      (await mailpit.latestTo('secret@example.com')).text,
      '/api/auth/verify-email',
    );
    const verifyToken = new URL(verifyLink).searchParams.get('token')!;
    expect(verifyToken.length).toBeGreaterThan(20);
    expect(await verificationText()).not.toContain(verifyToken);

    await verifyEmail(t, 'secret@example.com');
    await mailpit.clear();
    await request(t, '/api/auth/request-password-reset', { body: { email: 'secret@example.com' } });
    const resetLink = mailpit.linkIn(
      (await mailpit.latestTo('secret@example.com')).text,
      '/api/auth/reset-password/',
    );
    const resetToken = new URL(resetLink).pathname.split('/').pop()!;
    expect(resetToken.length).toBeGreaterThan(20);

    const stored = await verificationText();
    expect(stored).toContain('"identifier"'); // the reset row exists…
    expect(stored).not.toContain(resetToken); // …keyed by a hash of the token
  });
});

describe('CORS', () => {
  test('the dashboard origin may call with credentials; other origins get no CORS headers', async () => {
    const preflight = (origin: string) =>
      request(t, '/api/auth/sign-in/email', {
        method: 'OPTIONS',
        headers: {
          origin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type',
        },
      });

    const allowed = await preflight(t.config.dashboardUrl);
    expect(allowed.status).toBeLessThan(300);
    expect(allowed.headers.get('access-control-allow-origin')).toBe(t.config.dashboardUrl);
    expect(allowed.headers.get('access-control-allow-credentials')).toBe('true');

    const me = await request(t, '/v1/me', { headers: { origin: t.config.dashboardUrl } });
    expect(me.headers.get('access-control-allow-origin')).toBe(t.config.dashboardUrl);

    const foreign = await preflight('https://evil.example');
    expect(foreign.headers.get('access-control-allow-origin')).toBeNull();
  });
});
