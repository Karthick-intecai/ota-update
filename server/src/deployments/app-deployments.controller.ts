import { Controller, Get, Inject, Param } from '@nestjs/common';
import { Requires } from '../authz/requires.decorator';
import { Ctx, type RequestContext } from '../http/request-context';
import { DeploymentsService, type AppDeploymentView } from './deployments.service';

/** Every deployment of an app, for the dashboard's deployments panel (spec Phase 2.6 §8.6). */
@Controller('v1/orgs/:org/projects/:project/apps/:app/deployments')
export class AppDeploymentsController {
  constructor(@Inject(DeploymentsService) private readonly deployments: DeploymentsService) {}

  @Get()
  @Requires('org.read')
  list(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
  ): Promise<AppDeploymentView[]> {
    return this.deployments.listForApp(ctx, { project, app });
  }
}
