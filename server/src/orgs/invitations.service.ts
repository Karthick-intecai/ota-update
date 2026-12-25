import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { audit } from '../audit/audit';
import { assertAllowed } from '../authz/enforce';
import { userIdOf, type Role } from '../authz/principal';
import { tenantTx } from '../authz/tenant';
import type { Config } from '../config';
import { setTenant, withTenant, withTx, type Db, type Tx } from '../db/client';
import { acceptInvitation } from '../db/definer';
import { invitations, memberships, organizations, user } from '../db/schema';
import { conflict, notFound } from '../http/api-error';
import type { RequestContext } from '../http/request-context';
import { newPublicId } from '../ids';
import type { Mailer } from '../mail/mailer';
import { CONFIG, DB, MAILER } from '../tokens';

export type InvitedRole = Exclude<Role, 'owner'>;

export interface InvitationView {
  id: string;
  email: string;
  role: InvitedRole;
  invitedBy: string;
  expiresAt: Date;
  createdAt: Date;
}

/** An invitation is single-use and expires in 7 days (Global Constraints). */
const VALID_MS = 7 * 86_400_000;

const NO_INVITATION = 'This invitation is unknown, expired, revoked or already used.';

/** Not accepted, not revoked and not expired. */
const pending = () =>
  and(
    isNull(invitations.acceptedAt),
    isNull(invitations.revokedAt),
    gt(invitations.expiresAt, sql`now()`),
  );

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/**
 * A new invitation token: `<org>.<secret>`, where `<secret>` is 32 random bytes and `<org>` is the
 * organization's internal UUID, both base64url. Only the SHA-256 of the whole token is stored.
 * The organization part lets the public preview read the invitation under row-level security
 * (`withTenant`) without another SECURITY DEFINER function; changing it changes the hash, so it
 * grants nothing.
 */
function newToken(orgId: string): string {
  const org = Buffer.from(orgId.replaceAll('-', ''), 'hex').toString('base64url');
  return `${org}.${randomBytes(32).toString('base64url')}`;
}

/** The organization UUID inside a token, or `null` when the token is not shaped like one. */
function orgIdOf(token: string): string | null {
  const match = /^([A-Za-z0-9_-]{22})\.[A-Za-z0-9_-]{43}$/.exec(token);
  if (!match) return null;
  const hex = Buffer.from(match[1]!, 'base64url').toString('hex');
  if (hex.length !== 32) return null;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function invitationEmail(orgName: string, role: InvitedRole, url: string) {
  return {
    subject: `You are invited to ${orgName} on OTA`,
    text: [
      `You have been invited to join the organization "${orgName}" on OTA as ${role}.`,
      'To accept, open this link and sign in with this email address (any sign-in method works):',
      '',
      url,
      '',
      'The link expires in 7 days and works once. If you did not expect this, ignore this email.',
    ].join('\n'),
  };
}

const view = {
  id: invitations.publicId,
  email: invitations.email,
  role: invitations.role,
  invitedBy: invitations.invitedBy,
  expiresAt: invitations.expiresAt,
  createdAt: invitations.createdAt,
};

/**
 * What create and resend answer: the invitation, and whether its email was handed to the mail
 * server. `mailed: false` means the invitation stands but nobody was told: resend it.
 */
export type SentInvitationView = InvitationView & { mailed: boolean };

const asView = (row: { role: string } & Omit<InvitationView, 'role'>): InvitationView => ({
  ...row,
  role: row.role as InvitedRole,
});

/**
 * Invitations by email (spec 5.4). Emails are mailed after the change commits; a mail failure is
 * logged and answered as `mailed: false`, never as an error, since the change has committed.
 */
@Injectable()
export class InvitationsService {
  private readonly logger = new Logger('InvitationsService');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(MAILER) private readonly mailer: Mailer,
  ) {}

  /**
   * Invites `email` (already normalized) with `role`. Inviting as admin also needs
   * `member.manage_admins`. A member with that email, or a pending invitation to it, is 409.
   */
  async create(ctx: RequestContext, email: string, role: InvitedRole): Promise<SentInvitationView> {
    if (role === 'admin') assertAllowed(ctx, 'member.manage_admins');
    const token = newToken(ctx.org!.id);
    const { invitation, orgName } = await tenantTx(this.db, ctx, async (tx) => {
      const [member] = await tx
        .select({ userId: memberships.userId })
        .from(memberships)
        .innerJoin(user, eq(user.id, memberships.userId))
        .where(sql`lower(trim(${user.email})) = ${email}`);
      if (member) throw conflict('This person is already a member.');
      const [open] = await tx
        .select({ id: invitations.id })
        .from(invitations)
        .where(and(eq(invitations.email, email), pending()));
      if (open) throw conflict('This email already has a pending invitation: resend it instead.');

      const [row] = await tx
        .insert(invitations)
        .values({
          publicId: newPublicId('inv'),
          orgId: ctx.org!.id,
          email,
          role,
          tokenHash: hashToken(token),
          invitedBy: userIdOf(ctx.principal),
          expiresAt: new Date(Date.now() + VALID_MS),
        })
        .returning(view);
      await audit(
        tx,
        ctx,
        'invitation.created',
        { type: 'invitation', id: row!.id },
        { email: { to: email }, role: { to: role } },
      );
      return { invitation: asView(row!), orgName: await nameOfOrg(tx) };
    });
    return { ...invitation, mailed: await this.mail(invitation, orgName, token) };
  }

  /** Pending invitations, newest first. */
  async list(ctx: RequestContext): Promise<InvitationView[]> {
    const rows = await tenantTx(this.db, ctx, (tx) =>
      tx.select(view).from(invitations).where(pending()).orderBy(desc(invitations.createdAt)),
    );
    return rows.map(asView);
  }

  /**
   * Mails a pending invitation again with a new link, valid for another 7 days. Only token hashes
   * are stored, so the old link can't be sent again; it stops working.
   */
  async resend(ctx: RequestContext, publicId: string): Promise<SentInvitationView> {
    const token = newToken(ctx.org!.id);
    const { invitation, orgName } = await tenantTx(this.db, ctx, async (tx) => {
      const [row] = await tx
        .update(invitations)
        .set({ tokenHash: hashToken(token), expiresAt: new Date(Date.now() + VALID_MS) })
        .where(and(eq(invitations.publicId, publicId), pending()))
        .returning(view);
      if (!row) throw notFound(NO_INVITATION);
      await audit(tx, ctx, 'invitation.resent', { type: 'invitation', id: row.id });
      return { invitation: asView(row), orgName: await nameOfOrg(tx) };
    });
    return { ...invitation, mailed: await this.mail(invitation, orgName, token) };
  }

  async revoke(ctx: RequestContext, publicId: string): Promise<void> {
    await tenantTx(this.db, ctx, async (tx) => {
      const [row] = await tx
        .update(invitations)
        .set({ revokedAt: new Date() })
        .where(and(eq(invitations.publicId, publicId), pending()))
        .returning({ id: invitations.publicId });
      if (!row) throw notFound(NO_INVITATION);
      await audit(tx, ctx, 'invitation.revoked', { type: 'invitation', id: row.id });
    });
  }

  /** What the invite page shows before signing in; 404 unless the invitation is pending. */
  async preview(token: string): Promise<{ orgName: string; role: InvitedRole; email: string }> {
    const orgId = orgIdOf(token);
    if (!orgId) throw notFound(NO_INVITATION);
    const [row] = await withTenant(this.db, orgId, (tx) =>
      tx
        .select({ orgName: organizations.name, role: invitations.role, email: invitations.email })
        .from(invitations)
        .innerJoin(organizations, eq(organizations.id, invitations.orgId))
        .where(and(eq(invitations.tokenHash, hashToken(token)), pending())),
    );
    if (!row) throw notFound(NO_INVITATION);
    return { ...row, role: row.role as InvitedRole };
  }

  /**
   * Accepts for the signed-in user (a browser session), whose verified email must be the invited
   * one. `auth_accept_invitation` and the `invitation.accepted` audit row share one transaction.
   * Unknown, expired, revoked, used or someone else's: 404. Already a member: 409, nothing changes.
   */
  async accept(
    ctx: RequestContext,
    token: string,
  ): Promise<{ org: { slug: string; name: string }; role: Role }> {
    const userId = userIdOf(ctx.principal);
    return withTx(this.db, async (tx) => {
      const [me] = await tx.select({ email: user.email }).from(user).where(eq(user.id, userId));
      const tokenHash = hashToken(token);
      const result = await acceptInvitation(tx, tokenHash, userId, me!.email);
      if (result.outcome === 'not_found') throw notFound(NO_INVITATION);
      if (result.outcome === 'already_member') {
        throw conflict('You are already a member of this organization.');
      }
      await setTenant(tx, result.orgId);
      const [org] = await tx
        .select({ slug: organizations.slug, name: organizations.name })
        .from(organizations);
      const [invitation] = await tx
        .select({ id: invitations.publicId })
        .from(invitations)
        .where(eq(invitations.tokenHash, tokenHash));
      await audit(
        tx,
        { ...ctx, org: { id: result.orgId, slug: org!.slug, role: result.role } },
        'invitation.accepted',
        { type: 'invitation', id: invitation!.id },
        { role: { to: result.role } },
      );
      return { org: org!, role: result.role };
    });
  }

  /** Mails the invitation; whether the mail server took it (a failure is logged, not thrown). */
  private async mail(invitation: InvitationView, orgName: string, token: string): Promise<boolean> {
    const url = `${this.config.dashboardUrl}/invite/${token}`;
    try {
      await this.mailer.send({
        to: invitation.email,
        ...invitationEmail(orgName, invitation.role, url),
      });
      return true;
    } catch (err) {
      this.logger.error(
        `Invitation ${invitation.id} was saved but its email could not be sent: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return false;
    }
  }
}

async function nameOfOrg(tx: Tx): Promise<string> {
  const [org] = await tx.select({ name: organizations.name }).from(organizations);
  return org!.name;
}
