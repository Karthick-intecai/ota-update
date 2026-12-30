/**
 * Wrappers for the allowlisted SECURITY DEFINER functions (drizzle/*_definer_functions.sql,
 * spec 5.8): the only lookups that run before `ota.org_id` is known or across organizations.
 * Everything else reads and writes tenant rows inside `withTenant`. Each function takes the
 * minimum input and returns the minimum columns; callers can pass a pool or a transaction.
 */
import { sql } from 'drizzle-orm';
import type { Role } from '../authz/principal';
import type { Db, Tx } from './client';

type Executor = Db | Tx;

export interface CiTokenLookup {
  tokenId: string;
  orgId: string;
  projectId: string;
  scopes: unknown;
  expiresAt: Date;
  /** Set when revoked: the caller rejects revoked and expired tokens. */
  revokedAt: Date | null;
}

export interface MemberOrg {
  orgId: string;
  publicId: string;
  slug: string;
  name: string;
  role: Role;
}

export interface Membership {
  orgId: string;
  role: Role;
  orgName: string;
  /** The organization's "Require 2FA for all members" setting. */
  requireTwoFactor: boolean;
}

export type InvitationOutcome =
  | { outcome: 'accepted'; orgId: string; role: Role }
  | { outcome: 'already_member'; orgId: string; role: Role }
  | { outcome: 'not_found' };

/** Raw rows. Drizzle's pg driver returns timestamptz as text here, so callers parse dates. */
async function rows<T>(db: Executor, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)).rows as T[];
}

/** The CI token with this SHA-256 hex hash, revoked or expired included, or `null`. */
export async function resolveCiToken(db: Executor, hash: string): Promise<CiTokenLookup | null> {
  const [row] = await rows<{
    token_id: string;
    org_id: string;
    project_id: string;
    scopes: unknown;
    expires_at: string;
    revoked_at: string | null;
  }>(db, sql`select * from auth_resolve_ci_token(${hash})`);
  if (!row) return null;
  return {
    tokenId: row.token_id,
    orgId: row.org_id,
    projectId: row.project_id,
    scopes: row.scopes,
    expiresAt: new Date(row.expires_at),
    revokedAt: row.revoked_at === null ? null : new Date(row.revoked_at),
  };
}

/** The organizations the user belongs to, with their role in each, ordered by slug. */
export async function memberOrgs(db: Executor, userId: string): Promise<MemberOrg[]> {
  const result = await rows<{
    org_id: string;
    public_id: string;
    slug: string;
    name: string;
    role: Role;
  }>(db, sql`select * from auth_member_orgs(${userId})`);
  return result.map((r) => ({
    orgId: r.org_id,
    publicId: r.public_id,
    slug: r.slug,
    name: r.name,
    role: r.role,
  }));
}

/** The user's membership in the organization with this slug, or `null` when not a member. */
export async function resolveMembership(
  db: Executor,
  orgSlug: string,
  userId: string,
): Promise<Membership | null> {
  const [row] = await rows<{
    org_id: string;
    role: Role;
    org_name: string;
    require_two_factor: boolean;
  }>(db, sql`select * from auth_resolve_membership(${orgSlug}, ${userId})`);
  return row
    ? {
        orgId: row.org_id,
        role: row.role,
        orgName: row.org_name,
        requireTwoFactor: row.require_two_factor,
      }
    : null;
}

export type ReleaseAccess = 'admins' | 'selected' | 'developers';

export interface ReleaseRule {
  releaseAccess: ReleaseAccess;
  requireApproval: boolean;
  /** The user is one of the developers picked for a `selected` environment. */
  picked: boolean;
}

/**
 * An environment's release rule, for the request guard (before any tenant transaction), or
 * `undefined` when the organization has no such project, app or environment.
 */
export async function envReleaseRule(
  db: Executor,
  orgId: string,
  projectSlug: string,
  appSlug: string,
  env: string,
  userId: string,
): Promise<ReleaseRule | undefined> {
  const [row] = await rows<{
    release_access: ReleaseAccess;
    require_approval: boolean;
    picked: boolean;
  }>(
    db,
    sql`select * from auth_env_release_rule(${orgId}::uuid, ${projectSlug}, ${appSlug}, ${env}, ${userId})`,
  );
  return row
    ? {
        releaseAccess: row.release_access,
        requireApproval: row.require_approval,
        picked: row.picked,
      }
    : undefined;
}

/**
 * Creates an organization with the user as its owner. A taken slug rejects with the Postgres
 * `unique_violation` (23505). Slug format and reserved slugs are checked by the caller.
 */
export async function createOrg(
  db: Executor,
  userId: string,
  name: string,
  slug: string,
): Promise<{ orgId: string; publicId: string }> {
  const [row] = await rows<{ org_id: string; public_id: string }>(
    db,
    sql`select * from auth_create_org(${userId}, ${name}, ${slug})`,
  );
  return { orgId: row!.org_id, publicId: row!.public_id };
}

/**
 * Accepts the pending invitation with this token hash for the user, when it was sent to
 * `verifiedEmail` (compared as `lower(trim())`). `already_member` changes nothing and carries the
 * user's current role; `not_found` covers unknown, expired, revoked and already accepted.
 */
export async function acceptInvitation(
  db: Executor,
  tokenHash: string,
  userId: string,
  verifiedEmail: string,
): Promise<InvitationOutcome> {
  const [row] = await rows<{
    org_id: string | null;
    role: Role | null;
    outcome: InvitationOutcome['outcome'];
  }>(db, sql`select * from auth_accept_invitation(${tokenHash}, ${userId}, ${verifiedEmail})`);
  if (!row || row.outcome === 'not_found') return { outcome: 'not_found' };
  return { outcome: row.outcome, orgId: row.org_id!, role: row.role! };
}

/**
 * Mirrors a security event into the audit log of each organization the user belongs to, and
 * returns how many rows it wrote. `details.ip` and `details.userAgent` also fill the audit row's
 * `ip` and `user_agent`. Never pass secrets in `details`.
 */
export async function auditMirrorSecurityEvent(
  db: Executor,
  userId: string,
  action: string,
  details: Record<string, unknown>,
): Promise<number> {
  const [row] = await rows<{ count: number }>(
    db,
    sql`select audit_mirror_security_event(${userId}, ${action}, ${JSON.stringify(details)}::jsonb) as count`,
  );
  return row!.count;
}

/** Organizations with patch jobs or draft expiries due (`patch_due_orgs`): ids only, at most `max`. */
export async function patchDueOrgs(db: Executor, max: number): Promise<string[]> {
  const result = await rows<{ patch_due_orgs: string }>(db, sql`select patch_due_orgs(${max})`);
  return result.map((r) => r.patch_due_orgs);
}

/** The app behind a device route's public app id (`device_resolve_app`), or null. */
export async function deviceResolveApp(
  db: Executor,
  publicId: string,
): Promise<{ orgId: string; appId: string; framework: string; platforms: string[] } | null> {
  const [row] = await rows<{
    org_id: string;
    app_id: string;
    framework: string;
    platforms: string[];
  }>(db, sql`select * from device_resolve_app(${publicId})`);
  return row
    ? { orgId: row.org_id, appId: row.app_id, framework: row.framework, platforms: row.platforms }
    : null;
}

/** An ingest key → its app (`device_resolve_ingest_key`), or null (Phase 3.1 §9). */
export async function deviceResolveIngestKey(
  db: Executor,
  key: string,
): Promise<{
  orgId: string;
  projectId: string;
  appId: string;
  publicId: string;
  platforms: string[];
} | null> {
  const [row] = await rows<{
    org_id: string;
    project_id: string;
    app_id: string;
    public_id: string;
    platforms: string[];
  }>(db, sql`select * from device_resolve_ingest_key(${key})`);
  return row
    ? {
        orgId: row.org_id,
        projectId: row.project_id,
        appId: row.app_id,
        publicId: row.public_id,
        platforms: row.platforms,
      }
    : null;
}

/** Organizations with funnel rows older than `days` (`funnel_cleanup_orgs`): ids only. */
export async function funnelCleanupOrgs(db: Executor, days: number): Promise<string[]> {
  const result = await rows<{ funnel_cleanup_orgs: string }>(
    db,
    sql`select funnel_cleanup_orgs(${days})`,
  );
  return result.map((r) => r.funnel_cleanup_orgs);
}
