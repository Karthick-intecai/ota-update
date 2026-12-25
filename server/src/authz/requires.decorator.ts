import { SetMetadata } from '@nestjs/common';
import type { Permission } from './permissions';

export const REQUIRES = 'ota:requires';
export const IS_PUBLIC = 'ota:public';

export interface Requirement {
  permission: Permission;
  /** The route parameter that names the environment (`development|staging|production`). */
  envParam?: string;
}

/**
 * The permission a route needs; `AuthzGuard` resolves the caller and checks it with `decide`. Every
 * route has this or `@Public()` (a test checks), and the guard refuses routes with neither.
 */
export const Requires = (permission: Permission, opts: { envParam?: string } = {}) =>
  SetMetadata(REQUIRES, { permission, ...opts } satisfies Requirement);

/** A route anyone may call, with no credential. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
