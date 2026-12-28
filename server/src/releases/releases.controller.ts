import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import type { Funnel } from '../funnel/read';
import * as z from 'zod';
import { Requires } from '../authz/requires.decorator';
import { pageQuery } from '../http/pagination';
import { Ctx, type RequestContext } from '../http/request-context';
import { ZodPipe } from '../http/zod.pipe';
import {
  MAX_FILE_BYTES,
  MAX_FILES,
  ReleasesService,
  type DraftView,
  type ReleaseDetails,
  type ReleaseView,
} from './releases.service';

const platform = z.enum(['android', 'ios']);

const draftBody = z.object({
  platform,
  runtimeVersion: z.string().min(1).max(255),
  message: z.string().max(1000).optional(),
  metadata: z
    .record(z.string(), z.unknown())
    .refine((m) => JSON.stringify(m).length <= 16_384, 'Must be at most 16 KB as JSON.')
    .optional(),
  files: z
    .array(
      z.object({
        path: z.string().min(1).max(1024),
        role: z.enum(['launch', 'asset']),
        sha256: z.string().regex(/^[0-9a-f]{64}$/, 'Must be a lowercase hex SHA-256.'),
        size: z.number().int().min(1).max(MAX_FILE_BYTES),
        contentType: z.string().min(1).max(255),
      }),
    )
    .min(1)
    .max(MAX_FILES),
});

const base64 = z
  .string()
  .min(1)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Must be base64.');
const commitBody = z.object({
  keyId: z.string().min(1).max(64),
  description: base64,
  // Required for a customer key; left out for a managed key (the key safe signs).
  descriptionSignature: base64.optional(),
  rollback: base64,
  rollbackSignature: base64.optional(),
});

const listQuery = pageQuery.extend({
  platform: platform.optional(),
  runtimeVersion: z.string().min(1).max(255).optional(),
  status: z.enum(['draft', 'committed', 'expired']).optional(),
});

/**
 * Releases of an app (spec §6.2): open a draft (upload links for files the org lacks), upload,
 * then commit the customer-signed description and rollback command. Creating and committing need
 * `release.create`; every role reads.
 */
@Controller('v1/orgs/:org/projects/:project/apps/:app/releases')
export class ReleasesController {
  constructor(@Inject(ReleasesService) private readonly releases: ReleasesService) {}

  @Post()
  @HttpCode(201)
  @Requires('release.create')
  draft(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
    @Body(new ZodPipe(draftBody)) body: z.infer<typeof draftBody>,
  ): Promise<DraftView> {
    return this.releases.draft(ctx, { project, app }, body);
  }

  @Post(':id/commit')
  @HttpCode(200)
  @Requires('release.create')
  commit(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
    @Param('id') id: string,
    @Body(new ZodPipe(commitBody)) body: z.infer<typeof commitBody>,
  ): Promise<ReleaseView> {
    return this.releases.commit(ctx, { project, app }, id, body);
  }

  @Get()
  @Requires('org.read')
  list(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
    @Query(new ZodPipe(listQuery)) query: z.output<typeof listQuery>,
  ): Promise<{ items: ReleaseView[]; nextCursor: string | null }> {
    return this.releases.list(ctx, { project, app }, query);
  }

  @Get(':id/funnel')
  @Requires('org.read')
  funnel(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
    @Param('id') id: string,
  ): Promise<Funnel> {
    return this.releases.funnel(ctx, { project, app }, id);
  }

  @Get(':id')
  @Requires('org.read')
  get(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
    @Param('id') id: string,
  ): Promise<ReleaseDetails> {
    return this.releases.get(ctx, { project, app }, id);
  }
}
