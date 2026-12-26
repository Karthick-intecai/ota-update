import { Controller, Get, Inject, Param, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Public } from '../authz/requires.decorator';
import { limit } from '../expo/expo.controller';
import { notFound } from '../http/api-error';
import { AssetsService } from './assets.service';
import { DeviceLimiters } from './rate-limit';

const header = (req: FastifyRequest, name: string): string | undefined => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

/**
 * Release files by content hash (spec Phase 2.3 §6.3), the URLs inside every signed Expo and
 * native description. Public, shared by every framework; bsdiff patches per POC 1.
 */
@Controller('v1/assets')
export class AssetsController {
  constructor(
    @Inject(AssetsService) private readonly assets: AssetsService,
    @Inject(DeviceLimiters) private readonly limiters: DeviceLimiters,
  ) {}

  @Get(':appId/:sha256')
  @Public()
  async file(
    @Param('appId') appId: string,
    @Param('sha256') sha256: string,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    limit(this.limiters.assetsPerIp, req.ip, reply);
    const aim = header(req, 'a-im') ?? '';
    const delivery = await this.assets.deliver(appId, sha256, {
      wantsBsdiff: aim.split(',').some((v) => v.trim().toLowerCase() === 'bsdiff'),
      currentReleaseId: header(req, 'expo-current-update-id')?.toLowerCase(),
    });
    if (!delivery) throw notFound('No such file.');
    if (delivery.kind === 'patch') {
      await reply
        .status(226)
        .headers({
          im: 'bsdiff',
          'expo-base-update-id': delivery.baseReleaseId,
          'content-type': 'application/octet-stream',
          'content-length': String(delivery.size),
          'cache-control': 'private, max-age=0',
        })
        .send(delivery.body);
      return;
    }
    await reply
      .status(200)
      .headers({
        'content-type': delivery.contentType,
        'content-length': String(delivery.size),
        'cache-control': 'public, max-age=31536000, immutable',
      })
      .send(delivery.body);
  }
}
