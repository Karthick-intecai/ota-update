import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { account, securityEvents, session, user, verification } from '../src/db/schema';
import { startTestApp, type TestApp } from './helpers/app';
import { closeDbs, ownerDb, resetDb } from './helpers/db';
import {
  completeOAuthSignIn,
  FAKE_PROVIDER_ENV,
  fakeProviders,
  oauthSignIn,
  startOAuthSignIn,
  type FakeProviders,
} from './helpers/fake-providers';
import { mailpit } from './helpers/mailpit';
import { request, sessionCookieFor, signIn, signUp, signUpVerified } from './helpers/users';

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

async function accountsOf(userId: string) {
  return ownerDb().select().from(account).where(eq(account.userId, userId));
}

async function userByEmail(email: string) {
  const [row] = await ownerDb().select().from(user).where(eq(user.email, email));
  return row;
}

describe('sign-in with Google and GitHub', () => {
  test('Google with a verified new email creates a verified user; /v1/me is 200', async () => {
    fake.setNextUser('google', {
      sub: 'g-new',
      email: 'new@x.com',
      emailVerified: true,
      name: 'New User',
    });
    const result = await oauthSignIn(t, 'google');

    expect(result.status).toBe(302);
    expect(result.location).toBe(`${t.config.dashboardUrl}/`);
    const created = await userByEmail('new@x.com');
    expect(created?.emailVerified).toBe(true);
    expect(result.userId).toBe(created!.id);
    const accounts = await accountsOf(created!.id);
    expect(accounts.map((a) => [a.providerId, a.accountId])).toEqual([['google', 'g-new']]);

    const me = await request(t, '/v1/me', { cookie: result.cookie });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      user: { id: created!.id, email: 'new@x.com', name: 'New User', emailVerified: true },
    });
  });

  test('GitHub with the verified email of a verified password user links: one user, two accounts', async () => {
    const existing = await signUpVerified(t, 'dev@x.com');
    fake.setNextUser('github', {
      sub: '4242',
      email: 'dev@x.com',
      emailVerified: true,
      name: 'Dev',
    });
    const result = await oauthSignIn(t, 'github');

    expect(result.location).toBe(`${t.config.dashboardUrl}/`);
    expect(result.userId).toBe(existing.userId);
    expect(await ownerDb().select().from(user)).toHaveLength(1);
    const accounts = await accountsOf(existing.userId);
    expect(accounts.map((a) => a.providerId).sort()).toEqual(['credential', 'github']);
    expect(accounts.find((a) => a.providerId === 'github')?.accountId).toBe('4242');
    expect((await request(t, '/v1/me', { cookie: result.cookie })).status).toBe(200);
    // The password still works: linking a verified provider to a verified user removes nothing.
    expect((await signIn(t, 'dev@x.com')).status).toBe(200);
  });

  test('Google with an unverified email matching an existing user does not link and fails', async () => {
    const existing = await signUpVerified(t, 'dev@x.com');
    fake.setNextUser('google', {
      sub: 'g-attacker',
      email: 'dev@x.com',
      emailVerified: false,
      name: 'Attacker',
    });
    const result = await oauthSignIn(t, 'google');

    expect(result.status).toBe(302);
    const location = new URL(result.location);
    expect(location.searchParams.get('error')).toBe('account_not_linked');
    expect(result.cookie).toBe('');
    const accounts = await accountsOf(existing.userId);
    expect(accounts.map((a) => a.providerId)).toEqual(['credential']);
    expect(await ownerDb().select().from(user)).toHaveLength(1);
  });

  test('a GitHub sign-in again with the same account signs in the linked user', async () => {
    const identity = { sub: '7', email: 'again@x.com', emailVerified: true, name: 'Again' };
    fake.setNextUser('github', identity);
    const first = await oauthSignIn(t, 'github');
    fake.setNextUser('github', identity);
    const second = await oauthSignIn(t, 'github');

    expect(second.userId).toBe(first.userId);
    expect(await accountsOf(first.userId)).toHaveLength(1);
  });
});

describe('pre-takeover guard (spec 5.1)', () => {
  test('a verified Google sign-in over an unverified password sign-up removes the password', async () => {
    // Someone signs up with the victim's email and never verifies it…
    const signUpRes = await signUp(t, 'victim@x.com');
    expect(signUpRes.status).toBe(200);
    const { user: squatted } = (await signUpRes.json()) as { user: { id: string } };
    const earlierSessions = [
      await sessionCookieFor(t, squatted.id),
      await sessionCookieFor(t, squatted.id),
    ];

    // …then the victim signs in with Google, which says the email is verified.
    fake.setNextUser('google', {
      sub: 'g-victim',
      email: 'victim@x.com',
      emailVerified: true,
      name: 'Victim',
    });
    const start = await startOAuthSignIn(t, 'google');
    const result = await completeOAuthSignIn(t, start, {
      'user-agent': 'victim-browser/1.0',
      'x-forwarded-for': '203.0.113.9',
    });

    // Linked and verified.
    expect(result.location).toBe(`${t.config.dashboardUrl}/`);
    expect(result.userId).toBe(squatted.id);
    expect((await userByEmail('victim@x.com'))?.emailVerified).toBe(true);
    const accounts = await accountsOf(squatted.id);
    expect(accounts.map((a) => a.providerId)).toEqual(['google']);
    expect((await request(t, '/v1/me', { cookie: result.cookie })).status).toBe(200);

    // The squatter's password is gone.
    expect((await signIn(t, 'victim@x.com')).status).toBe(401);

    // Every earlier session is revoked; only the new one is left.
    for (const cookie of earlierSessions) {
      expect((await request(t, '/v1/me', { cookie })).status).toBe(401);
    }
    expect(
      await ownerDb().select().from(session).where(eq(session.userId, squatted.id)),
    ).toHaveLength(1);

    // A security event records it, with the client's address (not a spoofed X-Forwarded-For).
    const events = await ownerDb()
      .select()
      .from(securityEvents)
      .where(eq(securityEvents.userId, squatted.id));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'account.unverified_password_removed',
      userAgent: 'victim-browser/1.0',
      details: { provider: 'google' },
    });
    expect(['127.0.0.1', '::1', '::ffff:127.0.0.1']).toContain(events[0]!.ip);
  });

  test('a verified GitHub sign-in over a verified password user removes nothing', async () => {
    const existing = await signUpVerified(t, 'owner@x.com');
    fake.setNextUser('github', {
      sub: '99',
      email: 'owner@x.com',
      emailVerified: true,
      name: 'Owner',
    });
    await oauthSignIn(t, 'github');

    expect((await request(t, '/v1/me', { cookie: existing.cookie })).status).toBe(200);
    expect(await ownerDb().select().from(securityEvents)).toHaveLength(0);
  });
});

describe('Google ID-token sign-in (verified against the JWKS)', () => {
  const identity = { sub: 'g-onetap', email: 'onetap@x.com', emailVerified: true, name: 'One Tap' };

  test('a token signed with the key in Google’s JWKS signs in', async () => {
    const res = await request(t, '/api/auth/sign-in/social', {
      body: { provider: 'google', idToken: { token: fake.googleIdToken(identity) } },
    });
    expect(res.status).toBe(200);
    expect((await userByEmail('onetap@x.com'))?.emailVerified).toBe(true);
  });

  test('a token signed with another key is refused', async () => {
    const res = await request(t, '/api/auth/sign-in/social', {
      body: {
        provider: 'google',
        idToken: { token: fake.googleIdToken(identity, { wrongKey: true }) },
      },
    });
    expect(res.status).toBe(401);
    expect(await userByEmail('onetap@x.com')).toBeUndefined();
  });
});

describe('configured providers', () => {
  test('GET /v1/auth/providers (public) lists the configured sign-in methods', async () => {
    const res = await request(t, '/v1/auth/providers');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ google: true, github: true, emailPassword: true });
  });

  test('with GOOGLE_CLIENT_ID unset, Google is off: providers says so and sign-in is refused', async () => {
    const noGoogle = await startTestApp({ ...FAKE_PROVIDER_ENV, GOOGLE_CLIENT_ID: '' });
    try {
      const providers = await request(noGoogle, '/v1/auth/providers');
      expect(await providers.json()).toEqual({ google: false, github: true, emailPassword: true });

      const res = await request(noGoogle, '/api/auth/sign-in/social', {
        body: { provider: 'google', callbackURL: `${noGoogle.config.dashboardUrl}/` },
      });
      // Ruling R7: not a redirect to Google, and an error (the exact code is Better Auth's).
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.headers.get('location')).toBeNull();
      expect(await res.text()).not.toContain('accounts.google.com');
    } finally {
      await noGoogle.close();
    }
  });
});

describe('stored OAuth secrets (server/docs/auth-secrets.md)', () => {
  test('no account row keeps a provider access, refresh or ID token', async () => {
    await signUpVerified(t, 'both@x.com');
    const google = { sub: 'g-both', email: 'both@x.com', emailVerified: true, name: 'Both' };
    const github = { sub: '1001', email: 'both@x.com', emailVerified: true, name: 'Both' };
    // Link Google (account created), sign in with it again (account updated), link GitHub, and
    // sign in with an ID token (client-supplied tokens on an existing account).
    fake.setNextUser('google', google);
    await oauthSignIn(t, 'google');
    fake.setNextUser('google', google);
    await oauthSignIn(t, 'google');
    fake.setNextUser('github', github);
    await oauthSignIn(t, 'github');
    const idTokenRes = await request(t, '/api/auth/sign-in/social', {
      body: {
        provider: 'google',
        idToken: { token: fake.googleIdToken(google), accessToken: 'fake_client_access_token' },
      },
    });
    expect(idTokenRes.status).toBe(200);

    const rows = await ownerDb().select().from(account);
    expect(rows.map((r) => r.providerId).sort()).toEqual(['credential', 'github', 'google']);
    for (const row of rows) {
      expect(row).toMatchObject({ accessToken: null, refreshToken: null, idToken: null });
    }
    const stored = JSON.stringify(rows);
    const issued = [...fake.issuedTokens(), 'fake_client_access_token'];
    expect(issued.length).toBeGreaterThanOrEqual(8);
    for (const value of issued) expect(stored).not.toContain(value);
  });

  test('the OAuth state is stored hashed, deleted at the callback, and cannot be replayed', async () => {
    fake.setNextUser('google', { sub: 'g-s', email: 's@x.com', emailVerified: true, name: 'S' });
    const start = await startOAuthSignIn(t, 'google');

    const during = await ownerDb().select().from(verification);
    expect(during).toHaveLength(1);
    expect(during[0]!.identifier).not.toContain(start.state);
    // The value holds the PKCE verifier and a copy of the state: the accepted exception.

    const result = await completeOAuthSignIn(t, start);
    expect(result.cookie).not.toBe('');
    expect(await ownerDb().select().from(verification)).toHaveLength(0);

    fake.setNextUser('google', { sub: 'g-s', email: 's@x.com', emailVerified: true, name: 'S' });
    const replay = await completeOAuthSignIn(t, start);
    expect(replay.cookie).toBe('');
    expect(new URL(replay.location).searchParams.get('error')).toBe('state_mismatch');
    expect(
      await ownerDb().select().from(session).where(eq(session.userId, result.userId)),
    ).toHaveLength(1);
  });
});
