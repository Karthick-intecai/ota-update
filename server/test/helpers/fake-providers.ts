import { createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { getGlobalDispatcher, MockAgent, setGlobalDispatcher } from 'undici';
import type { TestApp } from './app';
import { request } from './users';

export type Provider = 'google' | 'github';

export interface FakeUser {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
}

/** Client credentials for `startTestApp`, so both providers are configured. */
export const FAKE_PROVIDER_ENV = {
  GOOGLE_CLIENT_ID: 'fake-google-client-id',
  GOOGLE_CLIENT_SECRET: 'fake-google-client-secret',
  GITHUB_CLIENT_ID: 'fake-github-client-id',
  GITHUB_CLIENT_SECRET: 'fake-github-client-secret',
};

export interface FakeProviders {
  /** The identity the provider returns at the next code exchange. */
  setNextUser(p: Provider, u: FakeUser): void;
  /** The identity for this authorization `code`, ahead of `setNextUser` (parallel flows). */
  setUserForCode(code: string, u: FakeUser): void;
  /** Every access, refresh and ID token the fake has issued, so tests can look for them. */
  issuedTokens(): string[];
  /** A Google ID token for `u`, signed with the fake's key (or `wrongKey`), as Google issues them. */
  googleIdToken(u: FakeUser, opts?: { wrongKey?: boolean }): string;
  /** Puts the previous global dispatcher back. */
  close(): void;
}

/**
 * Fake Google and GitHub, answering the HTTPS calls better-auth 1.7.32 makes, intercepted with
 * undici's `MockAgent` installed as the global dispatcher (which Node's `fetch` uses). Requests
 * to `localhost` (the test app, Mailpit) still go out. The endpoints, from
 * `@better-auth/core/dist/social-providers/{google,github}.mjs`:
 *
 * - Google
 *   - `POST https://oauth2.googleapis.com/token`: code exchange. It returns an `id_token`, and
 *     `getUserInfo` only decodes it (the token came straight from Google over TLS).
 *   - `GET https://www.googleapis.com/oauth2/v3/certs`: JWKS. Called only when a client submits
 *     a Google ID token to `/api/auth/sign-in/social` (`idToken`), to verify its RS256 signature.
 *   - No user-info endpoint: the profile is the ID token's claims (`sub`, `email`,
 *     `email_verified`, `name`).
 * - GitHub
 *   - `POST https://github.com/login/oauth/access_token`: code exchange.
 *   - `GET https://api.github.com/user`: the profile (`id` is the account subject).
 *   - `GET https://api.github.com/user/emails`: the email list; with no public profile email the
 *     primary one is used, and `verified` of the chosen email is `emailVerified`.
 *
 * The code exchange answers with the identity set for its code by `setUserForCode`, else the one
 * set by `setNextUser` (any code is accepted; the state check in front of it is Better Auth's).
 * Every issued token is unique.
 */
export function fakeProviders(): FakeProviders {
  const previous = getGlobalDispatcher();
  const agent = new MockAgent();
  agent.disableNetConnect();
  agent.enableNetConnect(/^localhost(:\d+)?$/);

  const next = new Map<Provider, FakeUser>();
  const byCode = new Map<string, FakeUser>();
  const byAccessToken = new Map<string, FakeUser>();
  const issued: string[] = [];
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = 'fake-google-key';

  const token = (kind: string): string => {
    const value = `fake_${kind}_${randomBytes(16).toString('hex')}`;
    issued.push(value);
    return value;
  };

  const takeNext = (p: Provider, body: unknown): FakeUser => {
    const code = new URLSearchParams(typeof body === 'string' ? body : '').get('code') ?? '';
    const forCode = byCode.get(code);
    if (forCode) {
      byCode.delete(code);
      return forCode;
    }
    const u = next.get(p);
    if (!u) throw new Error(`fakeProviders: no setNextUser('${p}', …) before the code exchange`);
    next.delete(p);
    return u;
  };

  const googleIdToken = (u: FakeUser, opts: { wrongKey?: boolean } = {}): string => {
    const now = Math.floor(Date.now() / 1000);
    const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url');
    const signingInput = `${encode({ alg: 'RS256', kid, typ: 'JWT' })}.${encode({
      iss: 'https://accounts.google.com',
      aud: FAKE_PROVIDER_ENV.GOOGLE_CLIENT_ID,
      sub: u.sub,
      email: u.email,
      email_verified: u.emailVerified,
      name: u.name,
      iat: now,
      exp: now + 3600,
    })}`;
    const signer = createSign('RSA-SHA256');
    signer.update(signingInput);
    const signature = signer.sign((opts.wrongKey ? otherKey : key).privateKey, 'base64url');
    const jwt = `${signingInput}.${signature}`;
    issued.push(jwt);
    return jwt;
  };

  const json = (data: unknown, statusCode = 200) => ({
    statusCode,
    data: JSON.stringify(data),
    responseOptions: { headers: { 'content-type': 'application/json' } },
  });
  const bearer = (opts: { headers?: unknown }): FakeUser | undefined => {
    const headers = new Headers(opts.headers as HeadersInit | undefined);
    return byAccessToken.get(headers.get('authorization')?.replace(/^Bearer /i, '') ?? '');
  };

  const google = agent.get('https://oauth2.googleapis.com');
  google
    .intercept({ path: '/token', method: 'POST' })
    .reply((opts) => {
      const u = takeNext('google', opts.body);
      return json({
        access_token: token('google_access'),
        refresh_token: token('google_refresh'),
        id_token: googleIdToken(u),
        expires_in: 3599,
        token_type: 'Bearer',
        scope: 'openid email profile',
      });
    })
    .persist();

  agent
    .get('https://www.googleapis.com')
    .intercept({ path: '/oauth2/v3/certs', method: 'GET' })
    .reply(() =>
      json({
        keys: [{ ...key.publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' }],
      }),
    )
    .persist();

  agent
    .get('https://github.com')
    .intercept({ path: '/login/oauth/access_token', method: 'POST' })
    .reply((opts) => {
      const u = takeNext('github', opts.body);
      const accessToken = token('github_access');
      byAccessToken.set(accessToken, u);
      return json({
        access_token: accessToken,
        refresh_token: token('github_refresh'),
        token_type: 'bearer',
        scope: 'read:user,user:email',
      });
    })
    .persist();

  const githubApi = agent.get('https://api.github.com');
  githubApi
    .intercept({ path: '/user', method: 'GET' })
    .reply((opts) => {
      const u = bearer(opts);
      if (!u) return json({ message: 'Bad credentials' }, 401);
      const id = Number(u.sub);
      return json({
        id: Number.isSafeInteger(id) ? id : u.sub,
        login: u.name.toLowerCase().replace(/\W+/g, '-'),
        name: u.name,
        email: null,
        avatar_url: null,
      });
    })
    .persist();
  githubApi
    .intercept({ path: '/user/emails', method: 'GET' })
    .reply((opts) => {
      const u = bearer(opts);
      if (!u) return json({ message: 'Bad credentials' }, 401);
      return json([
        { email: u.email, primary: true, verified: u.emailVerified, visibility: 'private' },
      ]);
    })
    .persist();

  setGlobalDispatcher(agent);
  return {
    setNextUser: (p, u) => void next.set(p, u),
    setUserForCode: (code, u) => void byCode.set(code, u),
    issuedTokens: () => [...issued],
    googleIdToken,
    close() {
      setGlobalDispatcher(previous);
      void agent.close();
    },
  };
}

export interface OAuthStart {
  /** The provider authorization URL the server redirected to. */
  authorizationUrl: URL;
  /** The raw `state` in that URL. */
  state: string;
  /** The signed `state` cookie the server set, as a `Cookie` header value. */
  stateCookie: string;
  /** Where the provider would send the browser back: the callback with a code and the state. */
  callbackUrl: string;
}

/** Starts a redirect sign-in, as the sign-in page does, and plays the provider's redirect back. */
export async function startOAuthSignIn(t: TestApp, provider: Provider): Promise<OAuthStart> {
  const res = await request(t, '/api/auth/sign-in/social', {
    body: { provider, callbackURL: `${t.config.dashboardUrl}/` },
  });
  if (res.status !== 200) throw new Error(`sign-in/social ${provider}: ${res.status}`);
  const authorizationUrl = new URL(res.headers.get('location')!);
  const state = authorizationUrl.searchParams.get('state')!;
  const stateCookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0]!)
    .filter((c) => c.includes('state='))
    .join('; ');
  const callback = new URL(authorizationUrl.searchParams.get('redirect_uri')!);
  callback.searchParams.set('code', randomBytes(12).toString('hex'));
  callback.searchParams.set('state', state);
  return { authorizationUrl, state, stateCookie, callbackUrl: callback.toString() };
}

export interface OAuthResult {
  /** The session cookie (`''` when the sign-in failed). */
  cookie: string;
  /** The signed-in user (`''` when the sign-in failed). */
  userId: string;
  /** The callback's status (a redirect, on success and on failure). */
  status: number;
  /** Where the callback redirected: the callback URL, or an error URL with `?error=…`. */
  location: string;
}

/** Follows the provider's redirect back to the callback, with the `state` cookie. */
export async function completeOAuthSignIn(
  t: TestApp,
  start: Pick<OAuthStart, 'callbackUrl' | 'stateCookie'>,
  headers: Record<string, string> = {},
): Promise<OAuthResult> {
  const res = await fetch(start.callbackUrl, {
    headers: { ...headers, cookie: start.stateCookie },
    redirect: 'manual',
  });
  const location = res.headers.get('location') ?? '';
  const setCookie = res.headers.getSetCookie().find((c) => c.includes('session_token='));
  const cookie = setCookie?.split(';')[0] ?? '';
  if (!cookie) return { cookie, userId: '', status: res.status, location };
  const session = await request(t, '/api/auth/get-session', { cookie });
  const body = (await session.json()) as { user?: { id: string } } | null;
  return { cookie, userId: body?.user?.id ?? '', status: res.status, location };
}

/** The real `/api/auth/sign-in/social` → provider → callback flow, with the `state` cookie. */
export async function oauthSignIn(t: TestApp, provider: Provider): Promise<OAuthResult> {
  return completeOAuthSignIn(t, await startOAuthSignIn(t, provider));
}
