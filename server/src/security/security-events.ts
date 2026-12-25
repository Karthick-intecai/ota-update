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
  | 'account.linked'
  | 'account.unverified_password_removed'
  | 'session.revoked';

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
 * organization the user belongs to, as action `security.<action>` (spec 5.7). Pass the caller's
 * transaction when the event belongs to a change made in it, so both commit or neither does.
 */
export async function recordSecurityEvent(db: Db | Tx, e: SecurityEvent): Promise<void> {
  const details = e.details ?? {};
  await db.insert(securityEvents).values({
    userId: e.userId,
    action: e.action,
    ip: e.ip ?? null,
    userAgent: e.userAgent ?? null,
    details,
  });
  await auditMirrorSecurityEvent(db, e.userId, `security.${e.action}`, {
    ...details,
    ...(e.ip !== undefined && { ip: e.ip }),
    ...(e.userAgent !== undefined && { userAgent: e.userAgent }),
  });
}
