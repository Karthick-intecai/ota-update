import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { withTenant } from '../src/db/client';
import { createOrg } from '../src/db/definer';
import {
  account,
  auditEvents,
  securityEvents,
  session,
  user,
  verification,
} from '../src/db/schema';
import { startTestApp, type TestApp } from './helpers/app';
import { appDb, closeDbs, ownerDb, resetDb } from './helpers/db';
import {
  completeOAuthSignIn,
  FAKE_PROVIDER_ENV,
  fakeProviders,
  oauthSignIn,
  startOAuthSignIn,
  type FakeProviders,
  type FakeUser,
} from './helpers/fake-providers';
import { mailpit } from './helpers/mailpit';
import { request, sessionCookieFor, signIn, signUp, signUpVerified } from './helpers/users';

/** The pre-takeover guard's security event; sign-ins write their own events (Task 6). */
const REMOVED = 'account.unverified_password_removed';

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
    // A membership, so the security event is mirrored into an audit log (spec 5.7).
    const { orgId } = await createOrg(appDb(), squatted.id, 'Squat Co', 'squat-co');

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
      .where(and(eq(securityEvents.userId, squatted.id), eq(securityEvents.action, REMOVED)));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'account.unverified_password_removed',
      userAgent: 'victim-browser/1.0',
      details: { provider: 'google', removed: ['credential'] },
    });
    expect(['127.0.0.1', '::1', '::ffff:127.0.0.1']).toContain(events[0]!.ip);

    // …and mirrored into the audit log of the user's organization.
    // (The sign-ins themselves are recorded too, as `security.signin.succeeded`.)
    const audit = await withTenant(ownerDb(), orgId, (tx) =>
      tx
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, `security.${REMOVED}`)),
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: 'security.account.unverified_password_removed',
      actor: { type: 'user', userId: squatted.id },
      userAgent: 'victim-browser/1.0',
      ip: events[0]!.ip,
      changes: { provider: 'google', removed: ['credential'] },
    });
  });

  test('a verified GitHub sign-in over an unverified-Google user removes that Google account', async () => {
    // Someone signs in with a Google account that claims the victim's email, unverified. With no
    // user for that email, Better Auth creates one (unverified) holding that Google account.
    const attacker = {
      sub: 'g-attacker',
      email: 'victim@x.com',
      emailVerified: false,
      name: 'Attacker',
    };
    fake.setNextUser('google', attacker);
    const attackerSignIn = await oauthSignIn(t, 'google');
    expect(attackerSignIn.cookie).not.toBe('');
    const squatted = (await userByEmail('victim@x.com'))!;
    expect(squatted.emailVerified).toBe(false);
    expect((await accountsOf(squatted.id)).map((a) => a.providerId)).toEqual(['google']);

    // The victim then signs in with GitHub, which says the email is verified.
    fake.setNextUser('github', {
      sub: '5150',
      email: 'victim@x.com',
      emailVerified: true,
      name: 'Victim',
    });
    const victim = await oauthSignIn(t, 'github');
    expect(victim.userId).toBe(squatted.id);
    expect((await userByEmail('victim@x.com'))?.emailVerified).toBe(true);

    // The attacker's Google account is no longer linked, and their session is revoked.
    expect((await accountsOf(squatted.id)).map((a) => a.providerId)).toEqual(['github']);
    expect((await request(t, '/v1/me', { cookie: attackerSignIn.cookie })).status).toBe(401);
    expect((await request(t, '/v1/me', { cookie: victim.cookie })).status).toBe(200);

    // Signing in with that Google account again no longer reaches the victim's user.
    fake.setNextUser('google', attacker);
    const again = await oauthSignIn(t, 'google');
    expect(again.cookie).toBe('');
    expect(new URL(again.location).searchParams.get('error')).toBe('account_not_linked');
    expect((await accountsOf(squatted.id)).map((a) => a.providerId)).toEqual(['github']);

    const events = await ownerDb()
      .select()
      .from(securityEvents)
      .where(and(eq(securityEvents.userId, squatted.id), eq(securityEvents.action, REMOVED)));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: 'account.unverified_password_removed',
      details: { provider: 'github', removed: ['google'] },
    });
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
    expect(
      await ownerDb().select().from(securityEvents).where(eq(securityEvents.action, REMOVED)),
    ).toHaveLength(0);
  });
});

describe('password sign-up over a Google or GitHub user (spec 5.1)', () => {
  test('answers like a new sign-up, merges nothing, and emails how to sign in', async () => {
    fake.setNextUser('google', { sub: 'g-a', email: 'a@x.com', emailVerified: true, name: 'A' });
    const google = await oauthSignIn(t, 'google');
    expect(google.userId).not.toBe('');
    await mailpit.clear();

    const fresh = await signUp(t, 'fresh@x.com');
    const duplicate = await signUp(t, ' A@X.com ');

    // The same answer as a new sign-up, so the email's owner is not revealed…
    expect(duplicate.status).toBe(fresh.status);
    expect(duplicate.status).toBe(200);
    const freshBody = (await fresh.json()) as { token: unknown; user: Record<string, unknown> };
    const dupBody = (await duplicate.json()) as { token: unknown; user: Record<string, unknown> };
    expect(Object.keys(dupBody).sort()).toEqual(Object.keys(freshBody).sort());
    expect(Object.keys(dupBody.user).sort()).toEqual(Object.keys(freshBody.user).sort());
    expect(dupBody.token).toBeNull();
    expect(dupBody.user.id).not.toBe(google.userId);

    // …nothing is merged: still one user with only its Google account, and no password works…
    expect(await ownerDb().select().from(user).where(eq(user.email, 'a@x.com'))).toHaveLength(1);
    expect((await accountsOf(google.userId)).map((a) => a.providerId)).toEqual(['google']);
    expect((await signIn(t, 'a@x.com')).status).toBe(401);
    expect((await request(t, '/v1/me', { cookie: google.cookie })).status).toBe(200);

    // …and the owner is told how to add a password.
    const mail = await mailpit.latestTo('a@x.com');
    expect(mail.subject).toBe('You already have an OTA account');
    expect(mail.text).toContain('sign in with Google, then add a password from settings');
    expect(mail.text).not.toContain('GitHub');
    expect(await mailpit.countTo('a@x.com')).toBe(1);
  });

  test('over a password user, no sign-in-method email is sent', async () => {
    await signUpVerified(t, 'pw@x.com');
    await mailpit.clear();

    const duplicate = await signUp(t, 'pw@x.com');
    expect(duplicate.status).toBe(200);
    // Give a queued email the time to arrive before checking that none did.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await mailpit.countTo('pw@x.com')).toBe(0);
  });
});

describe('connection pool', () => {
  test('first-time sign-ins in parallel never wait on a second pooled connection', async () => {
    // Each new-user callback runs in one Better Auth transaction. If the account hook opened a
    // second transaction on the same pool, N parallel callbacks holding N connections would each
    // wait for another one: with a pool of 2 they would time out instead of signing in.
    const small = await startTestApp(FAKE_PROVIDER_ENV, {
      pool: { max: 2, connectionTimeoutMillis: 3000 },
    });
    try {
      const identities: FakeUser[] = Array.from({ length: 12 }, (_, i) => ({
        sub: `g-par-${i}`,
        email: `par${i}@x.com`,
        emailVerified: true,
        name: `Parallel ${i}`,
      }));
      const starts = [];
      for (const identity of identities) {
        const start = await startOAuthSignIn(small, 'google');
        fake.setUserForCode(new URL(start.callbackUrl).searchParams.get('code')!, identity);
        starts.push(start);
      }
      const results = await Promise.all(starts.map((s) => completeOAuthSignIn(small, s)));

      for (const result of results) {
        expect(result.location).toBe(`${small.config.dashboardUrl}/`);
        expect(result.userId).not.toBe('');
      }
      expect(await ownerDb().select().from(user)).toHaveLength(12);
    } finally {
      await small.close();
    }
  }, 30_000);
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
