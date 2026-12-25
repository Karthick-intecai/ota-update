import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import type { Config } from '../config';
import type { Db } from '../db/client';
import * as authSchema from '../db/schema/auth';
import type { Mailer } from '../mail/mailer';
import { resetPasswordEmail, verificationEmail } from './email';
import { hashPassword, verifyPassword } from './password';

const DAY_SEC = 24 * 60 * 60;

/**
 * Better Auth, for identity only (spec 5.1): email and password with verification and reset.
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
