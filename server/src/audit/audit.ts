import type { Principal } from '../authz/principal';
import type { Tx } from '../db/client';
import { auditEvents } from '../db/schema';
import type { RequestContext } from '../http/request-context';

/** The `actor` column: the user and session, or the token with its kind and prefix (spec 5.7). */
function auditActor(principal: Principal): Record<string, string> {
  switch (principal.kind) {
    case 'session':
      return { type: 'user', userId: principal.userId, sessionId: principal.sessionId };
    case 'pat':
      return {
        type: 'personal_token',
        userId: principal.userId,
        tokenId: principal.tokenId,
        prefix: principal.prefix,
      };
    case 'ci':
      return { type: 'ci_token', tokenId: principal.tokenId, prefix: principal.prefix };
  }
}

/**
 * Writes the audit row for a change, in the change's own tenant transaction (`tenantTx`), so a
 * change without its audit row can't commit. `changes` holds before/after of the changed fields
 * only, and never secrets.
 */
export async function audit(
  tx: Tx,
  ctx: RequestContext,
  action: string,
  target: { type: string; id: string },
  changes?: Record<string, { from?: unknown; to?: unknown }>,
): Promise<void> {
  if (!ctx.org) throw new Error('audit needs an :org route');
  await tx.insert(auditEvents).values({
    orgId: ctx.org.id,
    actor: auditActor(ctx.principal),
    action,
    targetType: target.type,
    targetId: target.id,
    changes: changes ?? null,
    ip: ctx.ip,
    userAgent: ctx.userAgent,
    requestId: ctx.requestId,
  });
}
