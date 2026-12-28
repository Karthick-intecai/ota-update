import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import * as z from 'zod';
import { Requires } from '../authz/requires.decorator';
import { Ctx, type RequestContext } from '../http/request-context';
import { ZodPipe } from '../http/zod.pipe';
import { RecoveryService, type HolderView, type RecoverySetView } from './recovery.service';

const holderNumber = z.union([z.literal(1), z.literal(2)]);

const registerBody = z.strictObject({
  holders: z
    .array(
      z.strictObject({
        holder: holderNumber,
        ed25519PublicKey: z.string().max(100),
        certificate: z.string().max(16_384),
      }),
    )
    .length(2),
  replace: z.boolean().default(false),
});

const challengeBody = z.strictObject({ holder: holderNumber });

const checkBody = z.strictObject({
  holder: holderNumber,
  nonce: z.string().min(1).max(100),
  signature: z.string().min(1).max(200),
});

/**
 * The organization's offline recovery set (recovery keys). Every member reads its public halves;
 * the owner registers or replaces it; owners and admins prove they still hold a file.
 */
@Controller('v1/orgs/:org/recovery')
export class RecoveryController {
  constructor(@Inject(RecoveryService) private readonly recovery: RecoveryService) {}

  @Get()
  @Requires('org.read')
  get(@Ctx() ctx: RequestContext): Promise<RecoverySetView> {
    return this.recovery.get(ctx);
  }

  @Post()
  @HttpCode(201)
  @Requires('recovery.admin')
  register(
    @Ctx() ctx: RequestContext,
    @Body(new ZodPipe(registerBody)) body: z.infer<typeof registerBody>,
  ): Promise<RecoverySetView> {
    return this.recovery.register(ctx, body.holders, body.replace);
  }

  @Post('challenge')
  @HttpCode(200)
  @Requires('recovery.use')
  challenge(
    @Ctx() ctx: RequestContext,
    @Body(new ZodPipe(challengeBody)) body: z.infer<typeof challengeBody>,
  ): Promise<{ nonce: string; expiresAt: Date }> {
    return this.recovery.challenge(ctx, body.holder);
  }

  @Post('check')
  @HttpCode(200)
  @Requires('recovery.use')
  check(
    @Ctx() ctx: RequestContext,
    @Body(new ZodPipe(checkBody)) body: z.infer<typeof checkBody>,
  ): Promise<HolderView> {
    return this.recovery.check(ctx, body);
  }
}
