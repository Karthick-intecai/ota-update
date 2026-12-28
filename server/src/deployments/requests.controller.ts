import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import * as z from 'zod';
import { Requires } from '../authz/requires.decorator';
import { Ctx, type RequestContext } from '../http/request-context';
import { ZodPipe } from '../http/zod.pipe';
import type { DeploymentView } from './deploy-ops';
import { RequestsService, type RequestView } from './requests.service';

const listQuery = z.object({ status: z.enum(['pending', 'all']).default('pending') });
const rejectBody = z.strictObject({ reason: z.string().trim().max(500).optional() });

interface Params {
  project: string;
  app: string;
  id: string;
}

/**
 * Deployments waiting for approval (release rules spec). Every member lists them; admins and the
 * owner approve or reject from a browser session; the person who asked may cancel.
 */
@Controller('v1/orgs/:org/projects/:project/apps/:app/deployment-requests')
export class RequestsController {
  constructor(@Inject(RequestsService) private readonly requests: RequestsService) {}

  @Get()
  @Requires('org.read')
  list(
    @Ctx() ctx: RequestContext,
    @Param() p: Params,
    @Query(new ZodPipe(listQuery)) q: z.output<typeof listQuery>,
  ): Promise<RequestView[]> {
    return this.requests.list(ctx, p, q.status);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @Requires('deployment.approve')
  approve(@Ctx() ctx: RequestContext, @Param() p: Params): Promise<DeploymentView> {
    return this.requests.approve(ctx, p, p.id);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @Requires('deployment.approve')
  reject(
    @Ctx() ctx: RequestContext,
    @Param() p: Params,
    @Body(new ZodPipe(rejectBody)) body: z.output<typeof rejectBody>,
  ): Promise<RequestView> {
    return this.requests.reject(ctx, p, p.id, body.reason || null);
  }

  /**
   * The person who asked only (checked in the service), whatever their role now, so a demoted
   * member can still withdraw it; never a CI token (`user.self`).
   */
  @Post(':id/cancel')
  @HttpCode(200)
  @Requires('user.self')
  cancel(@Ctx() ctx: RequestContext, @Param() p: Params): Promise<RequestView> {
    return this.requests.cancel(ctx, p, p.id);
  }
}
