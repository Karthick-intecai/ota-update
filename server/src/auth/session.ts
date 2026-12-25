import type { IncomingHttpHeaders } from 'node:http';
import { HttpException, HttpStatus } from '@nestjs/common';
import type { Auth } from './auth';

export type AuthSession = NonNullable<Awaited<ReturnType<Auth['api']['getSession']>>>;

/** An error with the Global Constraints body. Task 7's `ApiError` and filter replace it. */
export function apiError(
  status: HttpStatus,
  code: string,
  message: string,
  fields?: { path: string; message: string }[],
): HttpException {
  return new HttpException({ error: { code, message, ...(fields && { fields }) } }, status);
}

/**
 * The Better Auth session of a request's cookie, read from the database on every call (no cookie
 * cache, so a revoked session fails at once). No valid session is `401 unauthenticated`; a user
 * whose email is not verified is `403 email_unverified`. A stopgap until Task 7's AuthzGuard
 * resolves every credential; it reuses this check for sessions.
 */
export async function requireVerifiedSession(
  auth: Auth,
  headers: IncomingHttpHeaders,
): Promise<AuthSession> {
  const webHeaders = new Headers();
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) webHeaders.append(key, v);
  }
  const session = await auth.api.getSession({ headers: webHeaders });
  if (!session) throw apiError(HttpStatus.UNAUTHORIZED, 'unauthenticated', 'Sign in first.');
  if (!session.user.emailVerified) {
    throw apiError(
      HttpStatus.FORBIDDEN,
      'email_unverified',
      'Verify your email address first: follow the link in the email we sent you.',
    );
  }
  return session;
}
