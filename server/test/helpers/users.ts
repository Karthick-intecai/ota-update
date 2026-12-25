import { makeSignature } from 'better-auth/crypto';
import type { Auth } from '../../src/auth/auth';
import { AUTH } from '../../src/tokens';
import type { TestApp } from './app';
import { mailpit } from './mailpit';

export const PASSWORD = 'correct-horse-battery';

/** A request to the test app. Redirects are never followed, so tests see them. */
export function request(
  t: TestApp,
  path: string,
  init: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...init.headers };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  return fetch(new URL(path, t.url), {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    redirect: 'manual',
  });
}

export function signUp(t: TestApp, email: string, password = PASSWORD): Promise<Response> {
  return request(t, '/api/auth/sign-up/email', { body: { email, password, name: 'Test User' } });
}

export function signIn(t: TestApp, email: string, password = PASSWORD): Promise<Response> {
  return request(t, '/api/auth/sign-in/email', { body: { email, password } });
}

/** The session cookie a response sets, as a `Cookie` header value. Throws when there is none. */
export function sessionCookie(res: Response): string {
  const setCookie = res.headers.getSetCookie().find((c) => c.includes('session_token='));
  if (!setCookie) throw new Error(`No session cookie in the ${res.status} response`);
  return setCookie.split(';')[0]!;
}

/** Follows the verification link in the newest mail to `email`. */
export async function verifyEmail(t: TestApp, email: string): Promise<Response> {
  const mail = await mailpit.latestTo(email);
  return fetch(mailpit.linkIn(mail.text, '/api/auth/verify-email'), { redirect: 'manual' });
}

/** Signs up, follows the emailed verification link and signs in. */
export async function signUpVerified(
  t: TestApp,
  email: string,
  password = PASSWORD,
): Promise<{ cookie: string; userId: string }> {
  const signUpRes = await signUp(t, email, password);
  if (signUpRes.status !== 200) throw new Error(`sign-up: ${signUpRes.status}`);
  const verifyRes = await verifyEmail(t, email);
  if (verifyRes.status >= 400) throw new Error(`verify-email: ${verifyRes.status}`);
  const signInRes = await signIn(t, email, password);
  if (signInRes.status !== 200) throw new Error(`sign-in: ${signInRes.status}`);
  const body = (await signInRes.json()) as { user: { id: string } };
  return { cookie: sessionCookie(signInRes), userId: body.user.id };
}

/**
 * A session cookie for `userId`, minted through Better Auth's own session store and cookie
 * signature, the way its test-utils plugin does. For states no sign-in reaches, such as a session
 * of a user whose email is not verified (password sign-in refuses those).
 */
export async function sessionCookieFor(t: TestApp, userId: string): Promise<string> {
  const ctx = await t.app.get<Auth>(AUTH).$context;
  const session = await ctx.internalAdapter.createSession(userId);
  const signed = `${session.token}.${await makeSignature(session.token, ctx.secret)}`;
  return `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(signed)}`;
}
