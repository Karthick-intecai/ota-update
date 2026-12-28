/**
 * The permission table (spec 5.3, 5.5): what each role may do in an organization, what needs a
 * browser session, and what needs a sign-in within the last 15 minutes. Every route declares one
 * permission with `@Requires`; `decide` is the only place the rules are applied.
 */
import { isFresh } from '../auth/fresh';
import type { ReleaseAccess } from '../db/definer';
import type { CiAction, CiScope, EnvName, Principal, Role } from './principal';

export type Permission =
  | 'org.read'
  /**
   * See the member list. Every role has it; a CI token never does, so member names and emails
   * stay out of CI secrets (spec 5.5: a CI token acts only within its project).
   */
  | 'member.read'
  /**
   * Read the audit log. Every role has it; a CI token never does: audit rows carry no project, so
   * a project-scoped token would see the whole organization (spec 5.5).
   */
  | 'audit.read'
  /** Leave the organization: every role, from a browser session only. */
  | 'member.leave'
  | 'org.create'
  | 'org.rename'
  | 'org.transfer'
  /** Change the organization's security settings ("Require 2FA for all members"): owner only. */
  | 'org.security'
  | 'member.manage'
  | 'member.manage_admins'
  | 'invitation.manage'
  | 'project.write'
  | 'app.write'
  | 'channel.write'
  /** Delete projects and apps: admin and owner only (Ruling R4). */
  | 'catalog.delete'
  | 'key.write'
  | 'ci_token.manage'
  | 'env.act'
  | 'release.create'
  | 'user.self'
  /** Accept an invitation, as the invited user: a browser session only. */
  | 'invitation.accept'
  | 'session.manage'
  | 'device.approve'
  | 'account.manage'
  /** Change an environment's release rules (who can release, require approval). */
  | 'release_rules.manage'
  /** Approve or reject a deployment waiting for approval. */
  | 'deployment.approve'
  /** Register or replace the organization's recovery set: owner only (recovery keys). */
  | 'recovery.admin'
  /** Use a recovery file: certify, rotate, renew, prove possession (owner, admin). */
  | 'recovery.use';

const VIEWER: Permission[] = ['org.read', 'member.read', 'audit.read', 'member.leave'];
const DEVELOPER: Permission[] = [
  ...VIEWER,
  'project.write',
  'app.write',
  'channel.write',
  'env.act',
  'release.create',
];
const ADMIN: Permission[] = [
  ...DEVELOPER,
  'key.write',
  'ci_token.manage',
  'invitation.manage',
  'member.manage',
  'catalog.delete',
  'release_rules.manage',
  'deployment.approve',
  'recovery.use',
];
const OWNER: Permission[] = [
  ...ADMIN,
  'member.manage_admins',
  'org.rename',
  'org.transfer',
  'org.security',
  'recovery.admin',
];

/**
 * Organization permissions by role, spec 5.3. `env.act` and `channel.write` on production also
 * need admin or above (`PRODUCTION_ADMIN_ONLY`); so do they when the route names no environment.
 */
export const ROLE_ALLOWS: Record<Role, Permission[]> = {
  viewer: VIEWER,
  developer: DEVELOPER,
  admin: ADMIN,
  owner: OWNER,
};

/** Permissions that, on the production environment, need admin or owner. */
export const PRODUCTION_ADMIN_ONLY: Permission[] = ['env.act', 'channel.write'];

/** Permissions about the caller rather than an organization: they need no role. */
export const NON_ORG: Permission[] = [
  'user.self',
  'invitation.accept',
  'session.manage',
  'device.approve',
  'account.manage',
  'org.create',
];

/** Only a browser session may do these; a personal token is forbidden (spec 5.5). */
export const SESSION_ONLY: Permission[] = [
  'member.leave',
  'invitation.accept',
  'invitation.manage',
  'member.manage',
  'member.manage_admins',
  'org.rename',
  'org.transfer',
  'org.security',
  'ci_token.manage',
  'session.manage',
  'device.approve',
  'account.manage',
  'release_rules.manage',
  'deployment.approve',
];

/**
 * A session must have signed in within the last 15 minutes for these, or the answer is
 * `reauth_required`. Applies to sessions only: a personal token may do `key.write`, and the
 * others are session-only anyway.
 */
export const NEEDS_FRESH: Permission[] = [
  'member.manage',
  'member.manage_admins',
  'org.transfer',
  'org.security',
  'ci_token.manage',
  'key.write',
  'account.manage',
  'release_rules.manage',
  'recovery.admin',
  'recovery.use',
];

export type Decision = 'allow' | 'forbidden' | 'reauth_required';

/**
 * Whether `principal`, with `role` in the organization (if any), may use `permission`, on
 * environment `env` when the route names one. Forbidden wins over `reauth_required`, so signing in
 * again is only asked for when it would help.
 */
export function decide(input: {
  principal: Principal;
  role?: Role;
  permission: Permission;
  env?: EnvName;
  /** The environment's release rule, when the route names an app and environment. */
  releaseRule?: { releaseAccess: ReleaseAccess; picked: boolean };
}): Decision {
  const { principal, role, permission, env, releaseRule } = input;
  if (principal.kind === 'ci') return decideCi(principal.scopes, permission, env);
  if (principal.kind === 'pat' && SESSION_ONLY.includes(permission)) return 'forbidden';
  if (!NON_ORG.includes(permission)) {
    if (!role || !ROLE_ALLOWS[role].includes(permission)) return 'forbidden';
    const adminOrOwner = role === 'admin' || role === 'owner';
    // Fails closed: a route that names no environment is treated as production, so a missing
    // `envParam` can never let a developer act on production.
    if (permission === 'env.act' && env !== undefined && releaseRule) {
      // Who can release is a per-environment setting (release rules).
      const developerMay =
        releaseRule.releaseAccess === 'developers' ||
        (releaseRule.releaseAccess === 'selected' && releaseRule.picked);
      if (!adminOrOwner && !developerMay) return 'forbidden';
    } else {
      const maybeProduction = env === undefined || env === 'production';
      if (maybeProduction && PRODUCTION_ADMIN_ONLY.includes(permission) && !adminOrOwner) {
        return 'forbidden';
      }
    }
  }
  if (principal.kind === 'session' && NEEDS_FRESH.includes(permission) && !isFresh(principal)) {
    return 'reauth_required';
  }
  return 'allow';
}

/**
 * A CI token acts only through its scopes, whatever role its creator had (spec 5.5): `org.read`
 * needs `read` (on `env` when given, else on any environment), `env.act` needs `publish` on `env`,
 * `release.create` needs `publish` on any environment.
 * Everything else, `member.read` and `audit.read` included, is forbidden.
 */
function decideCi(scopes: CiScope[], permission: Permission, env: EnvName | undefined): Decision {
  const can = (action: CiAction) =>
    scopes.some((s) => (env === undefined || s.env === env) && s.actions.includes(action));
  if (permission === 'org.read') return can('read') ? 'allow' : 'forbidden';
  if (permission === 'env.act') return env !== undefined && can('publish') ? 'allow' : 'forbidden';
  // Creating a release targets no environment yet: publish on any environment of the token's
  // project is enough (deploying it still needs env.act on the target environment).
  if (permission === 'release.create') {
    return scopes.some((s) => s.actions.includes('publish')) ? 'allow' : 'forbidden';
  }
  return 'forbidden';
}
