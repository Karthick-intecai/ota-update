import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import * as z from 'zod';
import { Requires } from '../authz/requires.decorator';
import { Ctx, type RequestContext } from '../http/request-context';
import { ZodPipe } from '../http/zod.pipe';
import { validateSlug } from '../orgs/slug';
import { CatalogService, type AppView, type EnvironmentView } from './catalog.service';
import { catalogName, renameBody } from './projects.controller';

const createBody = z.object({
  name: catalogName,
  slug: z.string(),
  framework: z.enum(['expo', 'react-native']),
  platforms: z
    .array(z.enum(['android', 'ios']))
    .min(1)
    .max(2)
    .refine((p) => new Set(p).size === p.length, 'List each platform once'),
});

@Controller('v1/orgs/:org/projects/:project/apps')
export class AppsController {
  constructor(@Inject(CatalogService) private readonly catalog: CatalogService) {}

  /** Creates the app with its development, staging and production environments. */
  @Post()
  @HttpCode(201)
  @Requires('app.write')
  create(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Body(new ZodPipe(createBody)) body: z.infer<typeof createBody>,
  ): Promise<AppView> {
    return this.catalog.createApp(ctx, project, { ...body, slug: validateSlug(body.slug) });
  }

  @Get()
  @Requires('org.read')
  list(@Ctx() ctx: RequestContext, @Param('project') project: string): Promise<AppView[]> {
    return this.catalog.listApps(ctx, project);
  }

  @Get(':app')
  @Requires('org.read')
  get(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
  ): Promise<AppView> {
    return this.catalog.getApp(ctx, project, app);
  }

  /** Renames an app; its slug, framework and platforms stay. */
  @Patch(':app')
  @Requires('app.write')
  rename(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
    @Body(new ZodPipe(renameBody)) body: z.infer<typeof renameBody>,
  ): Promise<AppView> {
    return this.catalog.renameApp(ctx, project, app, body.name);
  }

  /** A new ingest key; the old one stops working at once (Phase 3.1 §9). */
  @Post(':app/ingest-key/regenerate')
  @Requires('app.write')
  regenerateIngestKey(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
  ): Promise<{ ingestKey: string }> {
    return this.catalog.regenerateIngestKey(ctx, project, app);
  }

  /** Admin and owner only (Ruling R4). */
  @Delete(':app')
  @HttpCode(204)
  @Requires('catalog.delete')
  async remove(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
  ): Promise<void> {
    await this.catalog.deleteApp(ctx, project, app);
  }

  /** `[{ name, channels: [{ name }] }]`, development first. */
  @Get(':app/environments')
  @Requires('org.read')
  environments(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
  ): Promise<EnvironmentView[]> {
    return this.catalog.listEnvironments(ctx, project, app);
  }
}
