import { and, eq, ne } from 'drizzle-orm';
import { withTx, type Db } from '../db/client';
import { account, session, user } from '../db/schema';
import { recordSecurityEvent } from '../security/security-events';

/** The part of Better Auth's database adapter the guard's pre-check reads through. */
export interface GuardAdapter {
  findOne<T>(q: { model: string; where: { field: string; value: string }[] }): Promise<T | null>;
  count(q: { model: string; where: { field: string; value: string }[] }): Promise<number>;
}

/**
 * Whether linking a provider to `userId` can have anything for the guard to remove: the user is
 * unverified and already has a sign-in. Read through Better Auth's current adapter (from
 * `getCurrentAdapter`), so inside a Better Auth transaction it runs on that transaction's
 * connection. That matters on a first sign-up: the user and its account are created in one
 * transaction holding a pooled connection, and the user is new (no other account), so this says
 * no without asking the pool for a second connection, which could exhaust it under load.
 */
export async function mayHaveUnverifiedSignIns(
  adapter: GuardAdapter,
  userId: string,
): Promise<boolean> {
  const row = await adapter.findOne<{ emailVerified: boolean }>({
    model: 'user',
    where: [{ field: 'id', value: userId }],
  });
  if (!row || row.emailVerified) return false;
  return (
    (await adapter.count({ model: 'account', where: [{ field: 'userId', value: userId }] })) > 0
  );
}

/**
 * The pre-takeover guard (spec 5.1, anti-goal "linking through an email the provider did not
 * verify"). Someone may sign up with a password using another person's email and never verify
 * it, or (before `refuseUnverifiedProviderSignUp`) have signed in with a Google or GitHub account
 * that claims that email without the provider verifying it. When a provider that reports the email verified is then linked to that
 * unverified user, every sign-in the user had (the password and any provider account) is deleted,
 * every session is revoked, and the security event `account.unverified_password_removed` is
 * recorded with the removed providers (`details.removed`), mirrored into the user's organizations,
 * all in one transaction. Better Auth then writes the new account, marks the email verified and
 * creates the new session. Returns the removed providers (empty when nothing was removed).
 *
 * Better Auth links a provider to an existing user only when the provider says the email is
 * verified (no trusted providers, see `createAuth`), so being called for a link is the proof. Does
 * nothing when the user is verified, has no sign-in yet, or is not visible (a user created in the
 * same, still open, sign-up transaction).
 */
export async function removeUnverifiedSignIns(
  db: Db,
  link: { userId: string; provider: string; ip?: string; userAgent?: string },
): Promise<string[]> {
  return removeSignInsOfUnverifiedUser(db, link.userId, {
    keepPassword: false,
    ip: link.ip,
    userAgent: link.userAgent,
    details: { provider: link.provider },
  });
}

/** How the owner of an unverified user's email proved it, without a provider. */
export type EmailProof = 'password.reset' | 'email.verified';

/**
 * Defense in depth for the pre-takeover guard (final review, finding 1). An unverified Google or
 * GitHub sign-in no longer creates a user (`refuseUnverifiedProviderSignUp`), but a user made that
 * way earlier holds an account of whoever signed in, not necessarily of the email's owner. When
 * the owner proves the email by a password reset or the verification link, while the user is
 * still unverified, every provider account of the user is deleted, every session is revoked and
 * `account.unverified_password_removed` is recorded with `details.proof` and `details.removed`,
 * in one transaction; the password stays (a reset has just set it). Called by
 * `emailAndPassword.onPasswordReset` and `emailVerification.beforeEmailVerification`. Returns the
 * removed providers (empty when nothing was removed, for instance for a verified user).
 */
export async function removeUnprovenProviderSignIns(
  db: Db,
  proof: { userId: string; proof: EmailProof; ip?: string; userAgent?: string },
): Promise<string[]> {
  return removeSignInsOfUnverifiedUser(db, proof.userId, {
    keepPassword: true,
    ip: proof.ip,
    userAgent: proof.userAgent,
    details: { proof: proof.proof },
  });
}

/**
 * Deletes the sign-ins of `userId` (all, or all but the password) and its sessions, and records
 * the event, all in one transaction, if the user is unverified and had any of those sign-ins.
 */
function removeSignInsOfUnverifiedUser(
  db: Db,
  userId: string,
  opts: {
    keepPassword: boolean;
    ip?: string;
    userAgent?: string;
    details: Record<string, unknown>;
  },
): Promise<string[]> {
  return withTx(db, async (tx) => {
    // Row lock: two sign-ins linking at the same moment remove the sign-ins and log it once.
    const [row] = await tx
      .select({ emailVerified: user.emailVerified })
      .from(user)
      .where(eq(user.id, userId))
      .for('update');
    if (!row || row.emailVerified) return [];
    const removed = await tx
      .delete(account)
      .where(
        and(
          eq(account.userId, userId),
          opts.keepPassword ? ne(account.providerId, 'credential') : undefined,
        ),
      )
      .returning({ providerId: account.providerId });
    if (removed.length === 0) return [];
    const providers = removed.map((r) => r.providerId).sort();
    await tx.delete(session).where(eq(session.userId, userId));
    await recordSecurityEvent(tx, {
      userId,
      action: 'account.unverified_password_removed',
      ip: opts.ip,
      userAgent: opts.userAgent,
      details: { ...opts.details, removed: providers },
    });
    return providers;
  });
}

/**
 * Refuses a new user from a Google or GitHub sign-in (redirect or ID token) whose email the
 * provider did not verify (final review, finding 1): such a user would hold an account of whoever
 * signed in under someone else's email, and become theirs once the email's owner verifies it or
 * resets its password. Better Auth's `user.validateUserInfo` gate; the sign-in fails with
 * `email_not_verified` (a redirect with `?error=email_not_verified`, or 403 for an ID token).
 * Password sign-ups are unverified by design and pass.
 */
export function refuseUnverifiedProviderSignUp(data: {
  user: { emailVerified?: unknown };
  source: { action: string; method: string };
}): { error: string; errorDescription: string } | undefined {
  const { user: info, source } = data;
  if (source.action !== 'create-user' || source.method !== 'oauth') return undefined;
  if (info.emailVerified === true) return undefined;
  return {
    error: 'email_not_verified',
    errorDescription:
      'Your Google or GitHub account has not verified this email address. Verify it there, or sign up with email and password.',
  };
}
