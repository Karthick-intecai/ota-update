import type { Db, Tx } from '../db/client';
import { auditMirrorSecurityEvent } from '../db/definer';
import { securityEvents } from '../db/schema';

/** The per-user security events (spec 5.7). */
export type SecurityAction =
  | 'signin.succeeded'
  | 'signin.failed'
  | 'password.reset'
  | 'password.changed'
  | 'two_factor.enabled'
  | 'two_factor.disabled'
  | 'two_factor.backup_codes_regenerated'
  | 'two_factor.trusted_devices_forgotten'
  | 'account.linked'
  | 'account.unverified_password_removed'
  | 'session.revoked'
  | 'pat.created'
  | 'pat.revoked';

export interface SecurityEvent {
  userId: string;
  action: SecurityAction;
  ip?: string;
  userAgent?: string;
  /** Never secrets. */
  details?: Record<string, unknown>;
}

/**
 * Writes a `security_events` row for the user and mirrors it into the audit log of each
 * organization the user belongs to, as action `security.<action>` (spec 5.7), both in one
 * transaction (a savepoint when `db` is already a transaction). Pass the caller's transaction
 * when the event belongs to a change made in it, so the change and its events commit together.
 */
export async function recordSecurityEvent(db: Db | Tx, e: SecurityEvent): Promise<void> {
  const details = e.details ?? {};
  await db.transaction(async (tx) => {
    await tx.insert(securityEvents).values({
      userId: e.userId,
      action: e.action,
      ip: e.ip ?? null,
      userAgent: e.userAgent ?? null,
      details,
    });
    await auditMirrorSecurityEvent(tx, e.userId, `security.${e.action}`, {
      ...details,
      ...(e.ip !== undefined && { ip: e.ip }),
      ...(e.userAgent !== undefined && { userAgent: e.userAgent }),
    });
  });
}
