import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { Principal, Role } from '../authz/principal';

/**
 * What `AuthzGuard` learned about a request: who it acts as, the organization of an `:org` route
 * (with the caller's role; none for a CI token), and request facts for the audit log.
 */
export interface RequestContext {
  principal: Principal;
  org?: { id: string; slug: string; role?: Role };
  requestId: string;
  ip: string;
  userAgent: string | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by `AuthzGuard` on every `@Requires` route; absent on `@Public` routes. */
    ctx?: RequestContext;
  }
}

/** The handler parameter for `req.ctx`, on `@Requires` routes. */
export const Ctx = createParamDecorator((_data: unknown, host: ExecutionContext) => {
  const ctx = host.switchToHttp().getRequest<FastifyRequest>().ctx;
  if (!ctx) throw new Error('@Ctx() used on a route without @Requires');
  return ctx;
});
