import { betterAuth, getCurrentAdapter } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { twoFactor } from 'better-auth/plugins/two-factor';
import {
  forgetTrustedDevices,
  hashTrustDeviceIdentifier,
  TRUST_DEVICE_PREFIX,
} from './trusted-devices';
import { eq } from 'drizzle-orm';
import type { Config } from '../config';
import type { Db } from '../db/client';
import { account } from '../db/schema';
import * as authSchema from '../db/schema/auth';
import type { Mailer } from '../mail/mailer';
import { recordSecurityEvent } from '../security/security-events';
import { accountSecurity, TRUST_DEVICE_MAX_AGE_SEC } from './account-security';
import { existingAccountEmail, resetPasswordEmail, verificationEmail } from './email';
import { hashPassword, verifyPassword } from './password';
import {
  mayHaveUnverifiedSignIns,
  refuseUnverifiedProviderSignUp,
  removeUnprovenProviderSignIns,
  removeUnverifiedSignIns,
} from './pre-takeover';

const DAY_SEC = 24 * 60 * 60;

/**
 * Merged over every `account` row Better Auth writes: provider access, refresh and ID tokens are
 * not kept (spec 5.1, `server/docs/auth-secrets.md`); only the identity is needed, at sign-in.
 */
const NO_OAUTH_TOKENS = { accessToken: null, refreshToken: null, idToken: null };

/** Google and GitHub, each only when its client ID and secret are set (spec 5.10). */
function socialProviders(config: Config) {
  return {
    ...(config.google && { google: { ...config.google } }),
    ...(config.github && { github: { ...config.github } }),
  };
}

/**
 * Better Auth, for identity only (spec 5.1): email and password with verification and reset, and
 * Google and GitHub when configured, linked to an existing user only on a verified email, and
 * optional two-factor (TOTP and backup codes) asked on every sign-in method once enabled.
 * Mounted at `/api/auth/*` by `mountAuth`. What it stores, and how, is recorded in
 * `server/docs/auth-secrets.md`.
 */
export function createAuth(config: Config, db: Db, mailer: Mailer) {
  return betterAuth({
    appName: 'OTA',
    baseURL: config.publicUrl,
    basePath: '/api/auth',
    secret: config.secretKey.toString('hex'),
    trustedOrigins: [config.dashboardUrl],
    database: drizzleAdapter(db, { provider: 'pg', schema: authSchema, transaction: true }),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      password: { hash: hashPassword, verify: verifyPassword },
      resetPasswordTokenExpiresIn: 60 * 60,
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: async ({ user }, request) => {
        const client = {
          ip: request?.headers.get('x-forwarded-for') ?? undefined,
          userAgent: request?.headers.get('user-agent') ?? undefined,
        };
        await recordSecurityEvent(db, { userId: user.id, action: 'password.reset', ...client });
        await forgetTrustedDevices(db, user.id);
        // The reset link proved the email: a provider account of a still unverified user is not
        // necessarily its owner's, so it goes (finding 1, see `removeUnprovenProviderSignIns`).
        await removeUnprovenProviderSignIns(db, {
          userId: user.id,
          proof: 'password.reset',
          ...client,
        });
      },
      sendResetPassword: async ({ user, url }) => {
        await mailer.send({ to: user.email, ...resetPasswordEmail(url) });
      },
      // A password sign-up for an email that already has a user gets the same answer as a new
      // sign-up and merges nothing (Better Auth, with requireEmailVerification). When that user
      // signs in only with Google or GitHub, it is emailed how to sign in and how to choose a
      // password with Forgot password (spec 5.1).
      // Runs after the sign-up transaction has ended.
      onExistingUserSignUp: async ({ user }) => {
        const rows = await db
          .select({ providerId: account.providerId })
          .from(account)
          .where(eq(account.userId, user.id));
        const providers = rows.map((r) => r.providerId);
        if (providers.length === 0 || providers.includes('credential')) return;
        await mailer.send({
          to: user.email,
          ...existingAccountEmail(providers, config.dashboardUrl),
        });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      expiresIn: DAY_SEC,
      sendVerificationEmail: async ({ user, url }) => {
        await mailer.send({ to: user.email, ...verificationEmail(url) });
      },
      // Runs only for an unverified user, before Better Auth marks it verified: the link proved
      // the email, so provider accounts that did not go (finding 1).
      beforeEmailVerification: async (user, request) => {
        await removeUnprovenProviderSignIns(db, {
          userId: user.id,
          proof: 'email.verified',
          ip: request?.headers.get('x-forwarded-for') ?? undefined,
          userAgent: request?.headers.get('user-agent') ?? undefined,
        });
      },
    },
    // A Google or GitHub sign-in creates a user only for an email the provider verified.
    user: { validateUserInfo: refuseUnverifiedProviderSignUp },
    socialProviders: socialProviders(config),
    plugins: [
      // TOTP with 10 single-use backup codes. The secret and the backup codes are stored
      // encrypted with a key derived from `secret` (OTA_SECRET_KEY), see auth-secrets.md.
      twoFactor({
        issuer: 'OTA',
        trustDeviceMaxAge: TRUST_DEVICE_MAX_AGE_SEC,
        // Google/GitHub-only users have no password to type: enabling, disabling and new backup
        // codes are guarded by the recent sign-in rule instead (accountSecurity).
        allowPasswordless: true,
      }),
      // Listed after twoFactor: recent sign-in, two-factor on every sign-in method, events.
      accountSecurity({ db, dashboardUrl: config.dashboardUrl }),
    ],
    account: {
      accountLinking: {
        enabled: true,
        // No provider is trusted by name: a Google or GitHub sign-in links to the user with the
        // same email only when the provider reports that email verified.
        trustedProviders: [],
        // An unverified local user is linked too: the pre-takeover guard below first removes every
        // sign-in it had (a password, or a provider account from before unverified provider
        // sign-ups were refused) and its sessions, and Better Auth then marks the email verified.
        requireLocalEmailVerified: false,
        allowDifferentEmails: false,
      },
    },
    databaseHooks: {
      account: {
        create: {
          before: async (row, ctx) => {
            // The pre-check reads through Better Auth's current adapter, so a first sign-up (user
            // and account created in one Better Auth transaction) uses only that transaction's
            // pooled connection; see `mayHaveUnverifiedSignIns`.
            const adapter = ctx ? await getCurrentAdapter(ctx.context.adapter) : undefined;
            if (
              row.providerId !== 'credential' &&
              (!adapter || (await mayHaveUnverifiedSignIns(adapter, row.userId)))
            ) {
              const headers = ctx?.request?.headers;
              await removeUnverifiedSignIns(db, {
                userId: row.userId,
                provider: row.providerId,
                // `mountAuth` sets X-Forwarded-For to the client address Fastify resolved.
                ip: headers?.get('x-forwarded-for') ?? undefined,
                userAgent: headers?.get('user-agent') ?? undefined,
              });
            }
            return { data: NO_OAUTH_TOKENS };
          },
        },
        update: { before: async () => ({ data: NO_OAUTH_TOKENS }) },
      },
    },
    session: {
      expiresIn: 7 * DAY_SEC,
      updateAge: DAY_SEC,
      freshAge: 15 * 60,
    },
    // Reset tokens (and any other verification identifier) are stored as SHA-256 hashes. A trusted
    // device keeps its `trust-device-` prefix in front of the hash, so `forgetTrustedDevices` can
    // find a user's devices.
    verification: {
      storeIdentifier: {
        default: 'hashed',
        overrides: { [TRUST_DEVICE_PREFIX]: { hash: hashTrustDeviceIdentifier } },
      },
    },
    // Password sign-in is limited by SignInLimiter (shared across instances, in Postgres); the
    // library's in-memory limiter still covers its other routes in production.
    rateLimit: { customRules: { '/sign-in/email': false } },
    advanced: {
      useSecureCookies: config.secureCookies,
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax', secure: config.secureCookies },
    },
    telemetry: { enabled: false },
    logger: { level: process.env.NODE_ENV === 'test' ? 'error' : 'warn' },
  });
}

export type Auth = ReturnType<typeof createAuth>;
