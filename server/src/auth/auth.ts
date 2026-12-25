import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import type { Config } from '../config';
import type { Db } from '../db/client';
import * as authSchema from '../db/schema/auth';
import type { Mailer } from '../mail/mailer';
import { resetPasswordEmail, verificationEmail } from './email';
import { hashPassword, verifyPassword } from './password';
import { removeUnverifiedPassword } from './pre-takeover';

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
 * Google and GitHub when configured, linked to an existing user only on a verified email.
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
      sendResetPassword: async ({ user, url }) => {
        await mailer.send({ to: user.email, ...resetPasswordEmail(url) });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      expiresIn: DAY_SEC,
      sendVerificationEmail: async ({ user, url }) => {
        await mailer.send({ to: user.email, ...verificationEmail(url) });
      },
    },
    socialProviders: socialProviders(config),
    account: {
      accountLinking: {
        enabled: true,
        // No provider is trusted by name: a Google or GitHub sign-in links to the user with the
        // same email only when the provider reports that email verified.
        trustedProviders: [],
        // An unverified local user is linked too: the pre-takeover guard below removes its
        // password and sessions first, and Better Auth then marks the email verified.
        requireLocalEmailVerified: false,
        allowDifferentEmails: false,
      },
    },
    databaseHooks: {
      account: {
        create: {
          before: async (row, ctx) => {
            if (row.providerId !== 'credential') {
              const headers = ctx?.request?.headers;
              await removeUnverifiedPassword(db, {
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
    // Reset tokens (and any other verification identifier) are stored as SHA-256 hashes.
    verification: { storeIdentifier: 'hashed' },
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
