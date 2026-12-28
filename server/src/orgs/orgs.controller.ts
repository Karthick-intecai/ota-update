import { Body, Controller, Get, HttpCode, Inject, Patch, Post } from '@nestjs/common';
import * as z from 'zod';
import { userIdOf, type Role } from '../authz/principal';
import { Requires } from '../authz/requires.decorator';
import { Ctx, type RequestContext } from '../http/request-context';
import { ZodPipe } from '../http/zod.pipe';
import { OrgsService, type OrgView } from './orgs.service';
import { validateSlug } from './slug';

const orgName = z.string().trim().min(1).max(100);
const createBody = z.object({ name: orgName, slug: z.string() });
const securityBody = z.strictObject({ requireTwoFactor: z.boolean() });

const renameBody = z.object({ name: orgName });

@Controller('v1/orgs')
export class OrgsController {
  constructor(@Inject(OrgsService) private readonly orgs: OrgsService) {}

  /** Creates an organization; the caller (a session or a personal token) becomes its owner. */
  @Post()
  @HttpCode(201)
  @Requires('org.create')
  create(
    @Ctx() ctx: RequestContext,
    @Body(new ZodPipe(createBody)) body: z.infer<typeof createBody>,
  ): Promise<OrgView> {
    return this.orgs.create(ctx, body.name, validateSlug(body.slug));
  }

  /** The organizations the caller belongs to, with their role in each. */
  @Get()
  @Requires('user.self')
  mine(
    @Ctx() ctx: RequestContext,
  ): Promise<(Omit<OrgView, 'requireTwoFactor'> & { role: Role })[]> {
    return this.orgs.mine(userIdOf(ctx.principal));
  }

  @Get(':org')
  @Requires('org.read')
  get(@Ctx() ctx: RequestContext): Promise<OrgView> {
    return this.orgs.get(ctx);
  }

  @Patch(':org')
  @Requires('org.rename')
  rename(
    @Ctx() ctx: RequestContext,
    @Body(new ZodPipe(renameBody)) body: z.infer<typeof renameBody>,
  ): Promise<OrgView> {
    return this.orgs.rename(ctx, body.name);
  }

  /** "Require 2FA for all members": owner only, from a session signed in within 15 minutes. */
  @Patch(':org/security')
  @Requires('org.security')
  setSecurity(
    @Ctx() ctx: RequestContext,
    @Body(new ZodPipe(securityBody)) body: z.infer<typeof securityBody>,
  ): Promise<OrgView> {
    return this.orgs.setRequireTwoFactor(ctx, body.requireTwoFactor);
  }
}
