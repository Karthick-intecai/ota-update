import { createHmac, timingSafeEqual } from 'node:crypto';
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware, getSessionFromCtx, isAPIError } from 'better-auth/api';
import { deleteSessionCookie, parseCookies } from 'better-auth/cookies';
import { generateRandomString, makeSignature } from 'better-auth/crypto';
import type { Db } from '../db/client';
import { recordSecurityEvent, type SecurityEvent } from '../security/security-events';
import { isFresh } from './fresh';
import { forgetTrustedDevices, TRUST_DEVICE_PREFIX } from './trusted-devices';

/** Better Auth's name for the cookie of a sign-in waiting for its second factor. */
const TWO_FACTOR_COOKIE = 'two_factor';
/** How long a pending sign-in waits for its code, as the twoFactor plugin's default: 10 min. */
const PENDING_SIGN_IN_SEC = 600;
/** The twoFactor plugin's trusted-device cookie, and its lifetime: 30 days (the default). */
const TRUST_DEVICE_COOKIE = 'trust_device';
export const TRUST_DEVICE_MAX_AGE_SEC = 30 * 24 * 60 * 60;

/**
 * Routes that change how the user signs in. With a session, each needs a recent sign-in
 * (spec 5.1): enabling two-factor (`enable`, then confirming the first code with `verify-*`),
 * reading its secret or new backup codes, disabling it, and changing the password.
 */
const NEEDS_FRESH_SESSION = new Set([
  '/two-factor/enable',
  '/two-factor/verify-totp',
  '/two-factor/verify-backup-code',
  '/two-factor/get-totp-uri',
  '/two-factor/generate-backup-codes',
  '/two-factor/disable',
  '/change-password',
]);

/** The two-factor verify routes, with the method each records. */
const SECOND_FACTOR: Record<string, string> = {
  '/two-factor/verify-totp': 'totp',
  '/two-factor/verify-backup-code': 'backup_code',
};

/** Google and GitHub sign-in: the redirect callback, and a client-submitted ID token. */
const SOCIAL_SIGN_IN = new Set(['/callback/:id', '/sign-in/social']);

const AFTER_PATHS = new Set([
  '/sign-in/email',
  ...SOCIAL_SIGN_IN,
  ...Object.keys(SECOND_FACTOR),
  '/two-factor/disable',
  '/two-factor/generate-backup-codes',
  '/change-password',
]);

type RequestSession = Awaited<ReturnType<typeof getSessionFromCtx>>;

/** The session each request came with, read by the before hook for the after hook. */
const requestSessions = new WeakMap<Request, RequestSession>();

/** The client's IP and user agent: `mountAuth` sets X-Forwarded-For to the resolved address. */
function clientOf(headers: Headers | undefined): Pick<SecurityEvent, 'ip' | 'userAgent'> {
  return {
    ip: headers?.get('x-forwarded-for') ?? undefined,
    userAgent: headers?.get('user-agent') ?? undefined,
  };
}

/**
 * Our rules on top of Better Auth's sign-in, as a plugin listed after `twoFactor` (so its after
 * hook sees a sign-in the twoFactor plugin has turned into a pending one):
 *
 * - **Recent sign-in** for the routes in `NEEDS_FRESH_SESSION`: a session older than 15 minutes
 *   is `403 REAUTH_REQUIRED`, answered by `mountAuth` as `reauth_required`.
 * - **Trusted devices** ("trust this device for 30 days", the plugin's `trust_device` cookie):
 *   forgotten when the password changes (here) or is reset (`onPasswordReset`).
 * - **Two-factor on every sign-in method**: the twoFactor plugin only asks on password sign-in;
 *   a Google or GitHub sign-in of a user with two-factor on is turned into the same pending
 *   sign-in (no session, the signed two-factor cookie), sent to the dashboard's `/two-factor`.
 * - **Security events** (spec 5.7): sign-in success and failure, two-factor enabled and disabled,
 *   password changed. Password reset is recorded by `onPasswordReset` in `createAuth`.
 */
export function accountSecurity(options: { db: Db; dashboardUrl: string }) {
  const { db, dashboardUrl } = options;

  return {
    id: 'ota-account-security',
    hooks: {
      before: [
        {
          matcher: (ctx) => NEEDS_FRESH_SESSION.has(ctx.path ?? ''),
          handler: createAuthMiddleware(async (ctx) => {
            const current = await getSessionFromCtx(ctx);
            if (ctx.request) requestSessions.set(ctx.request, current);
            if (current && !isFresh({ createdAt: new Date(current.session.createdAt) })) {
              throw APIError.from('FORBIDDEN', {
                code: 'REAUTH_REQUIRED',
                message:
                  'Sign in again to continue: this needs a sign-in from the last 15 minutes.',
              });
            }
            return undefined;
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => AFTER_PATHS.has(ctx.path ?? ''),
          handler: createAuthMiddleware(async (ctx) => {
            const returned = ctx.context.returned;
            const status = isAPIError(returned) ? returned.statusCode : 200;
            const signedIn = ctx.context.newSession;
            const client = clientOf(ctx.request?.headers ?? ctx.headers);
            const record = (userId: string, action: SecurityEvent['action'], details = {}) =>
              recordSecurityEvent(db, { userId, action, details, ...client });

            if (ctx.path === '/sign-in/email') {
              if (signedIn) {
                await record(signedIn.user.id, 'signin.succeeded', { method: 'password' });
              } else if (status === 401 && typeof ctx.body?.email === 'string') {
                const found = await ctx.context.internalAdapter.findUserByEmail(ctx.body.email);
                if (found) await record(found.user.id, 'signin.failed', { method: 'password' });
              }
              return;
            }

            if (SOCIAL_SIGN_IN.has(ctx.path)) {
              if (!signedIn) return;
              if (
                signedIn.user.twoFactorEnabled &&
                (await isTrustedDevice(ctx, signedIn.user.id))
              ) {
                // A browser the user trusted skips the code here too, as on password sign-in.
                await renewTrustedDevice(ctx, signedIn.user.id);
              } else if (signedIn.user.twoFactorEnabled) {
                deleteSessionCookie(ctx, true);
                await ctx.context.internalAdapter.deleteSession(signedIn.session.token);
                ctx.context.setNewSession(null);
                await startPendingSignIn(ctx, signedIn.user.id);
                if (ctx.path === '/callback/:id') throw ctx.redirect(`${dashboardUrl}/two-factor`);
                return ctx.json({ twoFactorRedirect: true, twoFactorMethods: ['totp'] });
              }
              const method = ctx.params?.id ?? ctx.body?.provider;
              await record(signedIn.user.id, 'signin.succeeded', { method });
              return;
            }

            const before = ctx.request ? requestSessions.get(ctx.request) : undefined;
            const method = SECOND_FACTOR[ctx.path];
            if (method && !before) {
              // A pending sign-in: its code either completes it or counts as a failure.
              if (signedIn) {
                await record(signedIn.user.id, 'signin.succeeded', { method });
              } else if (status === 401) {
                const userId = await pendingUserFromCtx(ctx);
                if (userId) await record(userId, 'signin.failed', { method });
              }
              return;
            }
            if (!before || status !== 200) return;
            if (method) {
              // Signed in: the first code confirms two-factor and turns it on.
              if (!before.user.twoFactorEnabled && signedIn?.user.twoFactorEnabled) {
                await record(before.user.id, 'two_factor.enabled');
              }
            } else if (ctx.path === '/two-factor/disable') {
              // The plugin forgets only this browser's trust; turning 2FA off ends it everywhere.
              await forgetTrustedDevices(db, before.user.id);
              await record(before.user.id, 'two_factor.disabled');
            } else if (ctx.path === '/two-factor/generate-backup-codes') {
              await record(before.user.id, 'two_factor.backup_codes_regenerated');
            } else if (ctx.path === '/change-password') {
              await forgetTrustedDevices(db, before.user.id);
              await record(before.user.id, 'password.changed');
            }
            return;
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}

type AuthMiddlewareCtx = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/**
 * Starts a sign-in waiting for its second factor for `userId`, the way the twoFactor plugin does
 * for a password sign-in: a `2fa-…` verification value naming the user, its attempt counter, and
 * the signed two-factor cookie that `/two-factor/verify-*` reads.
 */
async function startPendingSignIn(ctx: AuthMiddlewareCtx, userId: string): Promise<void> {
  const cookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE, { maxAge: PENDING_SIGN_IN_SEC });
  const identifier = `2fa-${generateRandomString(20)}`;
  const expiresAt = new Date(Date.now() + PENDING_SIGN_IN_SEC * 1000);
  await ctx.context.internalAdapter.createVerificationValue({
    value: userId,
    identifier,
    expiresAt,
  });
  await ctx.context.internalAdapter.createVerificationValue({
    value: '0',
    identifier: `2fa-attempts-${identifier}`,
    expiresAt,
  });
  await ctx.setSignedCookie(cookie.name, identifier, ctx.context.secret, cookie.attributes);
}

/** The twoFactor plugin's trusted-device cookie, with its 30-day lifetime. */
function trustDeviceCookie(ctx: AuthMiddlewareCtx) {
  return ctx.context.createAuthCookie(TRUST_DEVICE_COOKIE, { maxAge: TRUST_DEVICE_MAX_AGE_SEC });
}

/** The trust token for `userId` and an identifier: HMAC-SHA256 with the auth secret, base64url. */
function trustToken(secret: string, userId: string, identifier: string): string {
  return createHmac('sha256', secret).update(`${userId}!${identifier}`).digest('base64url');
}

/**
 * True when the request's signed `trust_device` cookie names a live trusted device of `userId`,
 * checked as the twoFactor plugin checks it on password sign-in: `token!identifier`, the token
 * the HMAC of the user and the identifier, and an unexpired verification row for that user.
 */
async function isTrustedDevice(ctx: AuthMiddlewareCtx, userId: string): Promise<boolean> {
  const value = await ctx.getSignedCookie(trustDeviceCookie(ctx).name, ctx.context.secret);
  if (!value) return false;
  const [token, identifier] = value.split('!');
  if (!token || !identifier) return false;
  const expected = Buffer.from(trustToken(ctx.context.secret, userId, identifier));
  const given = Buffer.from(token);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  const row = await ctx.context.internalAdapter.findVerificationValue(identifier);
  return !!row && row.value === userId && row.expiresAt > new Date();
}

/** Replaces the trusted device with a new one, for another 30 days, as the plugin does. */
async function renewTrustedDevice(ctx: AuthMiddlewareCtx, userId: string): Promise<void> {
  const cookie = trustDeviceCookie(ctx);
  const value = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
  const old = value ? value.split('!')[1] : undefined;
  if (old) await ctx.context.internalAdapter.deleteVerificationByIdentifier(old);
  const identifier = `${TRUST_DEVICE_PREFIX}${generateRandomString(32)}`;
  await ctx.context.internalAdapter.createVerificationValue({
    value: userId,
    identifier,
    expiresAt: new Date(Date.now() + TRUST_DEVICE_MAX_AGE_SEC * 1000),
  });
  const token = trustToken(ctx.context.secret, userId, identifier);
  await ctx.setSignedCookie(
    cookie.name,
    `${token}!${identifier}`,
    ctx.context.secret,
    cookie.attributes,
  );
}

/** The user of the pending sign-in named by the request's signed two-factor cookie. */
async function pendingUserFromCtx(ctx: AuthMiddlewareCtx): Promise<string | undefined> {
  const name = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE).name;
  const identifier = await ctx.getSignedCookie(name, ctx.context.secret);
  if (!identifier) return undefined;
  const found = await ctx.context.internalAdapter.findVerificationValue(identifier);
  return found && found.expiresAt > new Date() ? found.value : undefined;
}

/** The part of Better Auth's context `pendingSignInEmail` reads. */
interface AuthContextLike {
  secret: string;
  createAuthCookie(name: string): { name: string };
  internalAdapter: {
    findVerificationValue(id: string): Promise<{ value: string; expiresAt: Date } | null>;
    findUserById(id: string): Promise<{ email: string } | null>;
  };
}

/**
 * The email of the user whose sign-in is waiting for its second factor, from a request's `Cookie`
 * header: the two-factor cookie must carry a valid signature (HMAC with the server secret) and
 * name an unexpired pending sign-in. `undefined` otherwise. Used by the sign-in rate limit.
 */
export async function pendingSignInEmail(
  context: AuthContextLike,
  cookieHeader: string | undefined,
): Promise<string | undefined> {
  if (!cookieHeader) return undefined;
  const signed = parseCookies(cookieHeader).get(context.createAuthCookie(TWO_FACTOR_COOKIE).name);
  const dot = signed?.lastIndexOf('.') ?? -1;
  if (!signed || dot <= 0) return undefined;
  const identifier = signed.slice(0, dot);
  const signature = Buffer.from(signed.slice(dot + 1));
  const expected = Buffer.from(await makeSignature(identifier, context.secret));
  if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) {
    return undefined;
  }
  const pending = await context.internalAdapter.findVerificationValue(identifier);
  if (!pending || !(pending.expiresAt > new Date())) return undefined;
  return (await context.internalAdapter.findUserById(pending.value))?.email;
}
