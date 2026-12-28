import { Body, Controller, Get, Inject, Param, Put } from '@nestjs/common';
import * as z from 'zod';
import type { EnvName } from '../authz/principal';
import { Requires } from '../authz/requires.decorator';
import { Ctx, type RequestContext } from '../http/request-context';
import { ZodPipe } from '../http/zod.pipe';
import { ReleaseRulesService, type ReleaseRulesView } from './release-rules.service';

const setBody = z.strictObject({
  releaseAccess: z.enum(['admins', 'selected', 'developers']),
  requireApproval: z.boolean(),
  releaserIds: z.array(z.string().min(1).max(255)).max(200).default([]),
});

interface Params {
  project: string;
  app: string;
  env: EnvName;
}

/**
 * An environment's release rules (release rules spec): every member reads them; admins and the
 * owner change them from a browser session signed in within 15 minutes.
 */
@Controller('v1/orgs/:org/projects/:project/apps/:app/environments/:env/rules')
export class ReleaseRulesController {
  constructor(@Inject(ReleaseRulesService) private readonly rules: ReleaseRulesService) {}

  @Get()
  @Requires('org.read', { envParam: 'env' })
  get(@Ctx() ctx: RequestContext, @Param() p: Params): Promise<ReleaseRulesView> {
    return this.rules.get(ctx, p);
  }

  @Put()
  @Requires('release_rules.manage', { envParam: 'env' })
  set(
    @Ctx() ctx: RequestContext,
    @Param() p: Params,
    @Body(new ZodPipe(setBody)) body: z.output<typeof setBody>,
  ): Promise<ReleaseRulesView> {
    return this.rules.set(ctx, p, body);
  }
}
