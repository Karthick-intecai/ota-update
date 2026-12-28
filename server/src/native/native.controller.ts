import { Controller, Get, Inject, Param, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Public } from '../authz/requires.decorator';
import { FunnelRecorder } from '../funnel/funnel-recorder.service';
import { withTenant, type Db } from '../db/client';
import { deviceResolveApp } from '../db/definer';
import { DeviceLimiters } from '../delivery/rate-limit';
import { lookup } from '../deployments/lookup';
import { limit } from '../expo/expo.controller';
import { ApiError, notFound } from '../http/api-error';
import { DB } from '../tokens';
import { parseNativeQuery } from './native-request';

/**
 * The React Native engine's manifest endpoint (spec Phase 2.5 §6.1). Public: the on-device engine
 * calls it with no credential. It relays the customer's signed native-v1 bytes from the release
 * pipeline and signs nothing: no update is a bodiless 204.
 */
@Controller('v1/native')
export class NativeController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(DeviceLimiters) private readonly limiters: DeviceLimiters,
    @Inject(FunnelRecorder) private readonly funnel: FunnelRecorder,
  ) {}

  @Get(':appId/manifest')
  @Public()
  async manifest(
    @Param('appId') appId: string,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const q = parseNativeQuery(req.query as Record<string, unknown>);
    if ('error' in q) throw new ApiError('bad_request', 400, q.error);
    limit(this.limiters.manifestPerIp, req.ip, reply);
    limit(this.limiters.manifestPerDevice, `${appId}\n${q.deviceId}`, reply);

    const app = await deviceResolveApp(this.db, appId);
    if (!app || app.framework !== 'react-native' || !app.platforms.includes(q.platform)) {
      throw notFound('No such React Native app for this platform.');
    }
    const found = await withTenant(this.db, app.orgId, async (tx) => {
      const result = await lookup(tx, { appId: app.appId, ...q });
      await this.funnel.check(tx, {
        orgId: app.orgId,
        appId: app.appId,
        platform: q.platform,
        runtimeVersion: q.runtimeVersion,
        deviceId: q.deviceId,
        environment: q.environment,
        channel: q.channel,
        currentReleaseId: q.currentReleaseId,
        offeredReleaseId: result.kind === 'release' ? result.release.id : undefined,
      });
      return result;
    });
    void reply.header('cache-control', 'private, max-age=0');
    if (found.kind === 'none') {
      await reply.status(204).send();
      return;
    }
    const [payload, signature] =
      found.kind === 'release'
        ? [found.release.description!, found.release.descriptionSignature!]
        : [found.bytes, found.signature];
    await reply.status(200).send({
      kind: found.kind,
      payload: payload.toString('base64'),
      signature,
      keyId: found.keyId,
      ...(found.keyCertificate && { keyCertificate: found.keyCertificate }),
    });
  }
}
