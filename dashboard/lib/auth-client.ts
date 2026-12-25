import { twoFactorClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';
import { API_URL } from './api';

/**
 * Better Auth on the OTA server. `credentials: 'include'` sends the session cookie and, during a
 * sign-in waiting for its second factor, the signed `two_factor` cookie the verify calls need.
 * A `twoFactorRedirect` answer is handled by the sign-in page, which goes to `/two-factor`.
 */
export const authClient = createAuthClient({
  baseURL: API_URL,
  basePath: '/api/auth',
  fetchOptions: { credentials: 'include' },
  plugins: [twoFactorClient()],
});

/** The one form the server stores and compares emails in: trimmed and lowercased. */
export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

/** Password length the server accepts (Global Constraints). */
export function passwordProblem(password: string): string | undefined {
  return password.length < 10 || password.length > 128 ? 'Use 10 to 128 characters.' : undefined;
}
