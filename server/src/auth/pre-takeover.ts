import { eq } from 'drizzle-orm';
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
 * it, or sign in with a Google or GitHub account that claims that email without the provider
 * verifying it. When a provider that reports the email verified is then linked to that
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
  return withTx(db, async (tx) => {
    // Row lock: two sign-ins linking at the same moment remove the sign-ins and log it once.
    const [row] = await tx
      .select({ emailVerified: user.emailVerified })
      .from(user)
      .where(eq(user.id, link.userId))
      .for('update');
    if (!row || row.emailVerified) return [];
    const removed = await tx
      .delete(account)
      .where(eq(account.userId, link.userId))
      .returning({ providerId: account.providerId });
    if (removed.length === 0) return [];
    const providers = removed.map((r) => r.providerId).sort();
    await tx.delete(session).where(eq(session.userId, link.userId));
    await recordSecurityEvent(tx, {
      userId: link.userId,
      action: 'account.unverified_password_removed',
      ip: link.ip,
      userAgent: link.userAgent,
      details: { provider: link.provider, removed: providers },
    });
    return providers;
  });
}
