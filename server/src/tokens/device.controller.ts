import { Body, Controller, HttpCode, HttpStatus, Inject, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import * as z from 'zod';
import { userIdOf } from '../authz/principal';
import { Public, Requires } from '../authz/requires.decorator';
import { ApiError } from '../http/api-error';
import { Ctx, type RequestContext } from '../http/request-context';
import { ZodPipe } from '../http/zod.pipe';
import { DeviceService, type DeviceCodeResponse } from './device.service';
import { PAT_LIFETIME_SEC } from './tokens';

const codeBody = z.object({
  clientName: z
    .string()
    .trim()
    .min(1, 'Must not be empty')
    .max(100, 'Must be at most 100 characters')
    .optional(),
});

const approveBody = z.object({
  user_code: z.string().min(1, 'Must not be empty').max(32, 'Not a user code'),
  decision: z.enum(['approve', 'deny']),
});

const tokenBody = z.object({
  device_code: z.string().min(1, 'Must not be empty').max(256, 'Not a device code'),
});

export interface DeviceTokenResponse {
  access_token: string;
  token_type: 'bearer';
  expires_in: number;
}

/**
 * CLI login (spec 5.5, RFC 8628 subset). Getting a code and polling are public; approving needs a
 * verified browser session (`device.approve`; a token is 403), with no fresh sign-in check. Code
 * and token responses carry `Cache-Control: no-store`, as RFC 6749 asks for credentials.
 */
@Controller('v1/device')
export class DeviceController {
  constructor(@Inject(DeviceService) private readonly device: DeviceService) {}

  /** A new code pair; 10 a minute per client IP (`request.ip`, which honours `OTA_TRUST_PROXY`). */
  @Post('code')
  @HttpCode(HttpStatus.OK)
  @Public()
  async code(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body(new ZodPipe(codeBody)) body: z.infer<typeof codeBody>,
  ): Promise<DeviceCodeResponse> {
    const limit = await this.device.allowCode(req.ip);
    if (!limit.allowed) {
      void reply.header('retry-after', String(limit.retryAfterSec));
      throw new ApiError('rate_limited', 429, 'Too many login codes. Try again in a minute.');
    }
    void reply.header('cache-control', 'no-store');
    return this.device.create(body.clientName);
  }

  /**
   * Approves or denies a user code. Wrong codes are limited to 5 per user and 10 per client IP in
   * 10 minutes; past that, every attempt is 429 with `Retry-After` (spec 5.5(4)).
   */
  @Post('approve')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Requires('device.approve')
  async approve(
    @Ctx() ctx: RequestContext,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body(new ZodPipe(approveBody)) body: z.infer<typeof approveBody>,
  ): Promise<void> {
    const userId = userIdOf(ctx.principal);
    const limit = await this.device.allowDecision(userId, ctx.ip);
    if (!limit.allowed) {
      void reply.header('retry-after', String(limit.retryAfterSec));
      throw new ApiError('rate_limited', 429, 'Too many wrong codes. Try again later.');
    }
    await this.device.decide(userId, ctx.ip, body.user_code, body.decision);
  }

  /**
   * The CLI's poll. Answers in RFC 8628's shape rather than ours: 400 `{ error }` until there is
   * a token, then 200 with the personal token, once. The reply is sent here, as its status
   * depends on the outcome.
   */
  @Post('token')
  @Public()
  async token(
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
    @Body(new ZodPipe(tokenBody)) body: z.infer<typeof tokenBody>,
  ): Promise<void> {
    const result = await this.device.poll(body.device_code, {
      ip: req.ip,
      userAgent: req.headers['user-agent'] ?? null,
    });
    void reply.header('cache-control', 'no-store');
    if ('error' in result) {
      await reply.status(HttpStatus.BAD_REQUEST).send(result);
      return;
    }
    const response: DeviceTokenResponse = {
      access_token: result.accessToken,
      token_type: 'bearer',
      expires_in: PAT_LIFETIME_SEC,
    };
    await reply.status(HttpStatus.OK).send(response);
  }
}
