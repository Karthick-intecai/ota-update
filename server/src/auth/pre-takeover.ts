import { and, eq } from 'drizzle-orm';
import { withTx, type Db } from '../db/client';
import { account, securityEvents, session, user } from '../db/schema';

/**
 * The pre-takeover guard (spec 5.1). Someone may sign up with a password using another person's
 * email and never verify it. When a provider that reports that email verified is then linked to
 * the user, the unverified password is deleted, every session of the user is revoked, and a
 * `security_events` row `account.unverified_password_removed` is written, all in one transaction.
 * Better Auth then marks the email verified and creates the new session.
 *
 * Better Auth links a provider to an existing user only when the provider says the email is
 * verified (no trusted providers, see `createAuth`), so being called for a link is the proof. Does
 * nothing (and returns false) when the user is verified, has no password, or is not visible yet
 * (a user created in the same, still open, sign-up transaction has no password).
 */
export async function removeUnverifiedPassword(
  db: Db,
  link: { userId: string; provider: string; ip?: string; userAgent?: string },
): Promise<boolean> {
  return withTx(db, async (tx) => {
    // Row lock: two sign-ins linking at the same moment remove the password and log it once.
    const [row] = await tx
      .select({ emailVerified: user.emailVerified })
      .from(user)
      .where(eq(user.id, link.userId))
      .for('update');
    if (!row || row.emailVerified) return false;
    const removed = await tx
      .delete(account)
      .where(and(eq(account.userId, link.userId), eq(account.providerId, 'credential')))
      .returning({ id: account.id });
    if (removed.length === 0) return false;
    await tx.delete(session).where(eq(session.userId, link.userId));
    await tx.insert(securityEvents).values({
      userId: link.userId,
      action: 'account.unverified_password_removed',
      ip: link.ip ?? null,
      userAgent: link.userAgent ?? null,
      details: { provider: link.provider },
    });
    return true;
  });
}
