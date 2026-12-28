import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { audit } from '../audit/audit';
import { assertAllowed } from '../authz/enforce';
import { userIdOf, type Role } from '../authz/principal';
import { tenantTx } from '../authz/tenant';
import { isUniqueViolation, setTenant, withTx, type Db, type Tx } from '../db/client';
import { createOrg, memberOrgs } from '../db/definer';
import { memberships, organizations, user } from '../db/schema';
import { ApiError, conflict, notFound } from '../http/api-error';
import type { RequestContext } from '../http/request-context';
import { DB } from '../tokens';

export interface OrgView {
  id: string;
  slug: string;
  name: string;
  /** "Require 2FA for all members". */
  requireTwoFactor: boolean;
}

export interface MemberView {
  userId: string;
  email: string;
  name: string;
  role: Role;
  joinedAt: Date;
  /** Whether the member has two-factor on: shown to admins and owners only. */
  twoFactorEnabled?: boolean;
}

const LAST_OWNER = 'An organization needs at least one owner: make someone else owner first.';

const isAdminOrOwner = (role: Role) => role === 'admin' || role === 'owner';

/** Organizations and their members (spec 5.2, 5.3). Every change writes its audit row. */
@Injectable()
export class OrgsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * Creates an organization owned by the caller. `auth_create_org` runs in the same transaction
   * as the `org.created` audit row (Ruling R5), so neither commits without the other. A taken
   * slug, including one taken by a parallel request, is 409.
   */
  async create(ctx: RequestContext, name: string, slug: string): Promise<OrgView> {
    try {
      return await withTx(this.db, async (tx) => {
        const { orgId, publicId } = await createOrg(tx, userIdOf(ctx.principal), name, slug);
        await setTenant(tx, orgId);
        await audit(
          tx,
          { ...ctx, org: { id: orgId, slug, role: 'owner' } },
          'org.created',
          { type: 'organization', id: publicId },
          { name: { to: name }, slug: { to: slug } },
        );
        return { id: publicId, slug, name, requireTwoFactor: false };
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('This slug is taken.');
      throw err;
    }
  }

  /** The caller's organizations, with their role in each. */
  async mine(userId: string): Promise<(Omit<OrgView, 'requireTwoFactor'> & { role: Role })[]> {
    return (await memberOrgs(this.db, userId)).map((o) => ({
      id: o.publicId,
      slug: o.slug,
      name: o.name,
      role: o.role,
    }));
  }

  async get(ctx: RequestContext): Promise<OrgView> {
    return tenantTx(this.db, ctx, (tx) => selectOrg(tx, ctx, false));
  }

  async rename(ctx: RequestContext, name: string): Promise<OrgView> {
    return tenantTx(this.db, ctx, async (tx) => {
      const view = await selectOrg(tx, ctx, true);
      if (view.name === name) return view;
      await tx.update(organizations).set({ name }).where(eq(organizations.id, ctx.org!.id));
      await audit(
        tx,
        ctx,
        'org.renamed',
        { type: 'organization', id: view.id },
        { name: { from: view.name, to: name } },
      );
      return { ...view, name };
    });
  }

  /**
   * Turns "Require 2FA for all members" on or off. Turning it on needs two-factor on the caller's
   * own account (409 `two_factor_needed_first`), so an owner never locks themselves out.
   */
  async setRequireTwoFactor(ctx: RequestContext, on: boolean): Promise<OrgView> {
    if (ctx.principal.kind === 'ci') throw new Error('org.security excludes CI tokens');
    const userId = ctx.principal.userId;
    if (on) {
      const [me] = await this.db
        .select({ on: user.twoFactorEnabled })
        .from(user)
        .where(eq(user.id, userId));
      if (me?.on !== true) {
        throw new ApiError(
          'two_factor_needed_first',
          409,
          'Turn on two-factor authentication for your own account first.',
        );
      }
    }
    return tenantTx(this.db, ctx, async (tx) => {
      const view = await selectOrg(tx, ctx, true);
      if (view.requireTwoFactor === on) return view;
      await tx
        .update(organizations)
        .set({ requireTwoFactor: on })
        .where(eq(organizations.id, ctx.org!.id));
      await audit(
        tx,
        ctx,
        'org.require_two_factor_changed',
        { type: 'organization', id: view.id },
        { requireTwoFactor: { from: view.requireTwoFactor, to: on } },
      );
      return { ...view, requireTwoFactor: on };
    });
  }

  async members(ctx: RequestContext): Promise<MemberView[]> {
    const rows = await tenantTx(this.db, ctx, (tx) => selectMembers(tx, ctx));
    const canSee = ctx.org?.role === 'admin' || ctx.org?.role === 'owner';
    return rows.map(({ twoFactorEnabled, ...m }) => (canSee ? { ...m, twoFactorEnabled } : m));
  }

  /**
   * Changes a member's role. Touching admin or owner (old or new role) also needs
   * `member.manage_admins`. The org's owner rows are locked first, so two owners demoting each
   * other at once are serialized and the second finds it would leave no owner: 409.
   */
  async changeRole(ctx: RequestContext, userId: string, role: Role): Promise<MemberView> {
    return tenantTx(this.db, ctx, async (tx) => {
      const owners = await lockOwners(tx, ctx);
      const current = await lockMember(tx, ctx, userId);
      if (isAdminOrOwner(current) || isAdminOrOwner(role)) {
        assertAllowed(ctx, 'member.manage_admins');
      }
      if (current !== role) {
        if (current === 'owner' && owners.length <= 1) throw conflict(LAST_OWNER);
        await tx.update(memberships).set({ role }).where(memberOf(ctx, userId));
        await audit(
          tx,
          ctx,
          'member.role_changed',
          { type: 'user', id: userId },
          { role: { from: current, to: role } },
        );
      }
      const [member] = await selectMembers(tx, ctx, userId);
      return member!;
    });
  }

  /**
   * Removes a member, or lets the caller leave. Leaving needs only membership and a browser
   * session; removing someone else needs `member.manage`, plus `member.manage_admins` for an admin
   * or owner. The last owner can do neither: 409.
   */
  async remove(ctx: RequestContext, userId: string): Promise<void> {
    const self = userIdOf(ctx.principal) === userId;
    if (!self) assertAllowed(ctx, 'member.manage');
    await tenantTx(this.db, ctx, async (tx) => {
      const owners = await lockOwners(tx, ctx);
      const current = await lockMember(tx, ctx, userId);
      if (!self && isAdminOrOwner(current)) assertAllowed(ctx, 'member.manage_admins');
      if (current === 'owner' && owners.length <= 1) throw conflict(LAST_OWNER);
      await tx.delete(memberships).where(memberOf(ctx, userId));
      await audit(
        tx,
        ctx,
        self ? 'member.left' : 'member.removed',
        { type: 'user', id: userId },
        { role: { from: current } },
      );
    });
  }

  /**
   * Makes `userId` an owner. The caller stays owner unless `demoteSelf`, which makes them admin
   * (written as a separate `member.role_changed` row).
   */
  async transferOwnership(ctx: RequestContext, userId: string, demoteSelf: boolean): Promise<void> {
    const callerId = userIdOf(ctx.principal);
    if (userId === callerId) {
      throw new ApiError('validation_failed', 422, 'The request is not valid.', [
        { path: 'userId', message: 'Choose another member: you are already an owner.' },
      ]);
    }
    await tenantTx(this.db, ctx, async (tx) => {
      await lockOwners(tx, ctx);
      const current = await lockMember(tx, ctx, userId);
      if (current !== 'owner') {
        await tx.update(memberships).set({ role: 'owner' }).where(memberOf(ctx, userId));
        await audit(
          tx,
          ctx,
          'ownership.transferred',
          { type: 'user', id: userId },
          { role: { from: current, to: 'owner' } },
        );
      }
      if (demoteSelf) {
        await tx.update(memberships).set({ role: 'admin' }).where(memberOf(ctx, callerId));
        await audit(
          tx,
          ctx,
          'member.role_changed',
          { type: 'user', id: callerId },
          { role: { from: 'owner', to: 'admin' } },
        );
      }
    });
  }
}

/**
 * Every query below names the request's organization itself, though row-level security already
 * limits the tenant transaction to it: a missing or wrong policy then still leaks nothing (threat
 * T17, final review finding 5).
 */
const memberOf = (ctx: RequestContext, userId: string) =>
  and(eq(memberships.orgId, ctx.org!.id), eq(memberships.userId, userId));

/** The request's organization, optionally locked for an update. */
async function selectOrg(tx: Tx, ctx: RequestContext, forUpdate: boolean): Promise<OrgView> {
  const query = tx
    .select({
      id: organizations.publicId,
      slug: organizations.slug,
      name: organizations.name,
      requireTwoFactor: organizations.requireTwoFactor,
    })
    .from(organizations)
    .where(eq(organizations.id, ctx.org!.id));
  const [row] = forUpdate ? await query.for('update') : await query;
  return row!;
}

/**
 * Locks the organization's owner memberships (`SELECT … WHERE org_id = $1 AND role = 'owner'
 * FOR UPDATE`) and returns their user IDs. Every demotion or removal takes this lock first.
 */
async function lockOwners(tx: Tx, ctx: RequestContext): Promise<string[]> {
  const rows = await tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(and(eq(memberships.orgId, ctx.org!.id), eq(memberships.role, 'owner')))
    .for('update');
  return rows.map((r) => r.userId);
}

/** The member's current role, with their row locked; 404 when they are not a member. */
async function lockMember(tx: Tx, ctx: RequestContext, userId: string): Promise<Role> {
  const [row] = await tx
    .select({ role: memberships.role })
    .from(memberships)
    .where(memberOf(ctx, userId))
    .for('update');
  if (!row) throw notFound('No such member.');
  return row.role as Role;
}

/** The members (or the one with `userId`), oldest first. */
async function selectMembers(tx: Tx, ctx: RequestContext, userId?: string): Promise<MemberView[]> {
  const rows = await tx
    .select({
      userId: memberships.userId,
      email: user.email,
      name: user.name,
      role: memberships.role,
      joinedAt: memberships.createdAt,
      twoFactorEnabled: user.twoFactorEnabled,
    })
    .from(memberships)
    .innerJoin(user, eq(user.id, memberships.userId))
    .where(userId === undefined ? eq(memberships.orgId, ctx.org!.id) : memberOf(ctx, userId))
    .orderBy(asc(memberships.createdAt), asc(memberships.userId));
  return rows.map((r) => ({
    ...r,
    role: r.role as Role,
    twoFactorEnabled: r.twoFactorEnabled ?? false,
  }));
}
