import { withTenant, type Db, type Tx } from '../db/client';
import type { RequestContext } from '../http/request-context';

/**
 * Runs `fn` in one transaction scoped to the request's organization (`SET LOCAL ota.org_id`), for
 * `:org` routes, where `AuthzGuard` has already checked the caller's membership or token scope.
 */
export function tenantTx<T>(db: Db, ctx: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!ctx.org) throw new Error('tenantTx needs an :org route');
  return withTenant(db, ctx.org.id, fn);
}
