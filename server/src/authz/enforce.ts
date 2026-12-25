import { ApiError, forbidden } from '../http/api-error';
import type { RequestContext } from '../http/request-context';
import { decide, type Decision, type Permission } from './permissions';

/** Throws the API error for a `decide` answer other than `allow`. */
export function enforce(decision: Decision): void {
  if (decision === 'forbidden') throw forbidden();
  if (decision === 'reauth_required') {
    throw new ApiError(
      'reauth_required',
      403,
      'Sign in again to do this: it needs a sign-in within the last 15 minutes.',
    );
  }
}

/**
 * Checks a second permission inside a handler, for routes whose need depends on the request (for
 * example a role change that touches an admin also needs `member.manage_admins`).
 */
export function assertAllowed(ctx: RequestContext, permission: Permission): void {
  enforce(decide({ principal: ctx.principal, role: ctx.org?.role, permission }));
}
