import { Body, Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import * as z from 'zod';
import { Requires } from '../authz/requires.decorator';
import { Ctx, type RequestContext } from '../http/request-context';
import { ZodPipe } from '../http/zod.pipe';
import { KeysService, type KeyDetails, type KeyView } from './keys.service';

const registerBody = z.object({
  algorithm: z.enum(['ed25519', 'rsa-v1_5-sha256']),
  keyId: z
    .string()
    .regex(
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
      'Use 1–64 letters, digits, dots, hyphens and underscores, starting with a letter or digit.',
    )
    .default('main'),
  // The 16 KB limit is checked by parsePublicKey, with a key-specific code.
  publicKey: z.string(),
});

/**
 * An app's public signing keys (spec 5.6). Registering and retiring need `key.write` (admin and
 * owner; a session must be fresh, a personal token may); every role reads them.
 */
@Controller('v1/orgs/:org/projects/:project/apps/:app/keys')
export class KeysController {
  constructor(@Inject(KeysService) private readonly keys: KeysService) {}

  /** `{ id, algorithm, keyId, status: 'active' }`; a private key is 422 `private_key_rejected`. */
  @Post()
  @HttpCode(201)
  @Requires('key.write')
  register(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
    @Body(new ZodPipe(registerBody)) body: z.infer<typeof registerBody>,
  ): Promise<KeyView> {
    return this.keys.register(ctx, { project, app }, body);
  }

  @Get()
  @Requires('org.read')
  list(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
  ): Promise<KeyDetails[]> {
    return this.keys.list(ctx, { project, app });
  }

  @Post(':id/retire')
  @HttpCode(200)
  @Requires('key.write')
  retire(
    @Ctx() ctx: RequestContext,
    @Param('project') project: string,
    @Param('app') app: string,
    @Param('id') id: string,
  ): Promise<KeyView> {
    return this.keys.retire(ctx, { project, app }, id);
  }
}
