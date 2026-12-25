import { Body, Controller, Delete, HttpCode, Inject, Param, Post } from '@nestjs/common';
import * as z from 'zod';
import type { EnvName } from '../authz/principal';
import { Requires } from '../authz/requires.decorator';
import { Ctx, type RequestContext } from '../http/request-context';
import { ZodPipe } from '../http/zod.pipe';
import { CatalogService } from './catalog.service';

const createBody = z.object({
  name: z
    .string()
    .regex(
      /^[a-z0-9][a-z0-9._-]{0,62}$/,
      'Use 1–63 lowercase letters, digits, dots, hyphens and underscores, starting with a letter or digit.',
    ),
});

/**
 * Channels of one environment. `channel.write` with the environment from the URL: development and
 * staging for developers and above, production for admins and owners (spec 5.3).
 */
@Controller('v1/orgs/:org/projects/:project/apps/:app/environments/:env/channels')
export class ChannelsController {
  constructor(@Inject(CatalogService) private readonly catalog: CatalogService) {}

  @Post()
  @HttpCode(201)
  @Requires('channel.write', { envParam: 'env' })
  create(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
    @Param('env') env: EnvName,
    @Body(new ZodPipe(createBody)) body: z.infer<typeof createBody>,
  ): Promise<{ name: string }> {
    return this.catalog.createChannel(ctx, { project, app, env }, body.name);
  }

  /** `default` can't be removed: 409. */
  @Delete(':channel')
  @HttpCode(204)
  @Requires('channel.write', { envParam: 'env' })
  async remove(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
    @Param('env') env: EnvName,
    @Param('channel') channel: string,
  ): Promise<void> {
    await this.catalog.deleteChannel(ctx, { project, app, env }, channel);
  }
}
