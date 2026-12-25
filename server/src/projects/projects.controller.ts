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
import { CatalogService, type ProjectView } from './catalog.service';

/** Project and app names: what people see; slugs are what URLs use. */
export const catalogName = z.string().trim().min(1).max(100);
const createBody = z.object({ name: catalogName, slug: z.string() });
export const renameBody = z.object({ name: catalogName });

@Controller('v1/orgs/:org/projects')
export class ProjectsController {
  constructor(@Inject(CatalogService) private readonly catalog: CatalogService) {}

  @Post()
  @HttpCode(201)
  @Requires('project.write')
  create(
    @Ctx() ctx: RequestContext,
    @Body(new ZodPipe(createBody)) body: z.infer<typeof createBody>,
  ): Promise<ProjectView> {
    return this.catalog.createProject(ctx, body.name, validateSlug(body.slug));
  }

  /** Every project of the organization; a CI token gets only its own. */
  @Get()
  @Requires('org.read')
  list(@Ctx() ctx: RequestContext): Promise<ProjectView[]> {
    return this.catalog.listProjects(ctx);
  }

  @Get(':project')
  @Requires('org.read')
  get(@Ctx() ctx: RequestContext, @Param('project') project: string): Promise<ProjectView> {
    return this.catalog.getProject(ctx, project);
  }

  /** Renames a project; its slug stays. */
  @Patch(':project')
  @Requires('project.write')
  rename(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Body(new ZodPipe(renameBody)) body: z.infer<typeof renameBody>,
  ): Promise<ProjectView> {
    return this.catalog.renameProject(ctx, project, body.name);
  }

  /** Admin and owner only (Ruling R4); its apps go with it. */
  @Delete(':project')
  @HttpCode(204)
  @Requires('catalog.delete')
  async remove(@Ctx() ctx: RequestContext, @Param('project') project: string): Promise<void> {
    await this.catalog.deleteProject(ctx, project);
  }
}
