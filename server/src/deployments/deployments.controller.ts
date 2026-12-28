import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Res,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import * as z from 'zod';
import type { EnvName } from '../authz/principal';
import { Requires } from '../authz/requires.decorator';
import { Ctx, type RequestContext } from '../http/request-context';
import { ZodPipe } from '../http/zod.pipe';
import { DeploymentsService, type DeploymentView } from './deployments.service';
import type { RequestView } from './requests.service';

const percent = z.number().int().min(0).max(100);
const setBody = z.object({
  releaseId: z.string().min(1).max(64),
  rolloutPercent: percent.default(100),
});
const updateBody = z
  .object({ rolloutPercent: percent.optional(), paused: z.boolean().optional() })
  .refine((b) => b.rolloutPercent !== undefined || b.paused !== undefined, {
    message: 'Give rolloutPercent, paused, or both.',
  });
const target = z.object({
  platform: z.enum(['android', 'ios']),
  runtime: z.string().min(1).max(255),
});

interface Params {
  project: string;
  app: string;
  env: EnvName;
  channel: string;
  platform: string;
  runtime: string;
}

/**
 * A channel's deployments (spec §6.3). Changing one needs `env.act` on the environment
 * (production: admin and owner); every role reads.
 */
@Controller(
  'v1/orgs/:org/projects/:project/apps/:app/environments/:env/channels/:channel/deployments',
)
export class DeploymentsController {
  constructor(@Inject(DeploymentsService) private readonly deployments: DeploymentsService) {}

  @Get()
  @Requires('org.read', { envParam: 'env' })
  list(@Ctx() ctx: RequestContext, @Param() p: Params): Promise<DeploymentView[]> {
    return this.deployments.list(ctx, p);
  }

  /**
   * 200 with the deployment, or 202 `{ status: 'pending_approval', request, approveUrl }` where it
   * waits for approval (release rules); `approveUrl` is the app's dashboard page.
   */
  @Put(':platform/:runtime')
  @HttpCode(200)
  @Requires('env.act', { envParam: 'env' })
  async set(
    @Ctx() ctx: RequestContext,
    @Param() p: Params,
    @Body(new ZodPipe(setBody)) body: z.output<typeof setBody>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<
    DeploymentView | { status: 'pending_approval'; request: RequestView; approveUrl: string }
  > {
    const t = parseTarget(p);
    const result = await this.deployments.set(ctx, p, t.platform, t.runtime, body);
    if (result.kind === 'live') return result.deployment;
    void reply.status(202);
    return { status: 'pending_approval', request: result.request, approveUrl: result.approveUrl };
  }

  @Patch(':platform/:runtime')
  @Requires('env.act', { envParam: 'env' })
  update(
    @Ctx() ctx: RequestContext,
    @Param() p: Params,
    @Body(new ZodPipe(updateBody)) body: z.output<typeof updateBody>,
  ): Promise<DeploymentView> {
    const t = parseTarget(p);
    return this.deployments.update(ctx, p, t.platform, t.runtime, body);
  }

  @Post(':platform/:runtime/rollback')
  @HttpCode(200)
  @Requires('env.act', { envParam: 'env' })
  rollback(@Ctx() ctx: RequestContext, @Param() p: Params): Promise<DeploymentView> {
    const t = parseTarget(p);
    return this.deployments.rollback(ctx, p, t.platform, t.runtime);
  }
}

function parseTarget(p: Params): z.output<typeof target> {
  return new ZodPipe(target).transform({ platform: p.platform, runtime: p.runtime });
}
