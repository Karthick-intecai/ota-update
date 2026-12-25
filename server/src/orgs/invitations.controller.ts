import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import * as z from 'zod';
import { normalizeEmail } from '../auth/email';
import type { Role } from '../authz/principal';
import { Public, Requires } from '../authz/requires.decorator';
import { Ctx, type RequestContext } from '../http/request-context';
import { ZodPipe } from '../http/zod.pipe';
import { InvitationsService, type InvitationView, type InvitedRole } from './invitations.service';

/** The owner role can't be given by invitation (spec 5.4): `owner` is 422. */
const inviteBody = z.object({
  email: z.string().transform(normalizeEmail).pipe(z.email()),
  role: z.enum(['admin', 'developer', 'viewer']),
});

@Controller('v1')
export class InvitationsController {
  constructor(@Inject(InvitationsService) private readonly invitations: InvitationsService) {}

  @Post('orgs/:org/invitations')
  @HttpCode(201)
  @Requires('invitation.manage')
  create(
    @Ctx() ctx: RequestContext,
    @Body(new ZodPipe(inviteBody)) body: z.infer<typeof inviteBody>,
  ): Promise<InvitationView> {
    return this.invitations.create(ctx, body.email, body.role satisfies InvitedRole);
  }

  @Get('orgs/:org/invitations')
  @Requires('invitation.manage')
  list(@Ctx() ctx: RequestContext): Promise<InvitationView[]> {
    return this.invitations.list(ctx);
  }

  @Post('orgs/:org/invitations/:id/resend')
  @HttpCode(200)
  @Requires('invitation.manage')
  resend(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<InvitationView> {
    return this.invitations.resend(ctx, id);
  }

  @Delete('orgs/:org/invitations/:id')
  @HttpCode(204)
  @Requires('invitation.manage')
  async revoke(@Ctx() ctx: RequestContext, @Param('id') id: string): Promise<void> {
    await this.invitations.revoke(ctx, id);
  }

  /** The invite page's preview, before signing in. */
  @Get('invitations/:token')
  @Public()
  preview(
    @Param('token') token: string,
  ): Promise<{ orgName: string; role: InvitedRole; email: string }> {
    return this.invitations.preview(token);
  }

  /** A browser session only (`invitation.accept`). */
  @Post('invitations/:token/accept')
  @HttpCode(200)
  @Requires('invitation.accept')
  accept(
    @Ctx() ctx: RequestContext,
    @Param('token') token: string,
  ): Promise<{ org: { slug: string; name: string }; role: Role }> {
    return this.invitations.accept(ctx, token);
  }
}
