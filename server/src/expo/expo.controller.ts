import { Controller, Get, Inject, Param, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Public } from '../authz/requires.decorator';
import { FunnelRecorder } from '../funnel/funnel-recorder.service';
import { withTenant, type Db } from '../db/client';
import { deviceResolveApp } from '../db/definer';
import { DeviceLimiters, type RateLimiter } from '../delivery/rate-limit';
import { lookup } from '../deployments/lookup';
import { ApiError, notFound } from '../http/api-error';
import { DB } from '../tokens';
import { parseExpoRequest } from './expo-headers';
import { encodeMultipart, type MultipartPart } from './multipart';

const EXTENSIONS = Buffer.from('{"assetRequestHeaders":{}}');

/** Takes one request from `limiter` for `key`, or answers 429 with `retry-after`. */
export function limit(limiter: RateLimiter, key: string, reply: FastifyReply): void {
  const r = limiter.take(key);
  if (!r.ok) {
    void reply.header('retry-after', String(r.retryAfterSec));
    throw new ApiError('rate_limited', 429, 'Too many requests. Try again later.');
  }
}

const signature = (sig: string, keyId: string) => ({
  'expo-signature': `sig="${sig}", keyid="${keyId}"`,
});

/**
 * The Expo Updates protocol v1 manifest endpoint (spec Phase 2.3 §6.2). Public: a stock
 * `expo-updates` client calls it with no credential. It relays the customer's signed bytes from
 * the release pipeline and signs nothing: no update is a bodiless 204.
 */
@Controller('v1/expo')
export class ExpoController {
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
    const q = parseExpoRequest(req.headers);
    if ('error' in q) throw new ApiError('bad_request', 400, q.error);
    limit(this.limiters.manifestPerIp, req.ip, reply);
    limit(this.limiters.manifestPerDevice, `${appId}\n${q.deviceId}`, reply);

    const app = await deviceResolveApp(this.db, appId);
    if (!app || app.framework !== 'expo' || !app.platforms.includes(q.platform)) {
      throw notFound('No such Expo app for this platform.');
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
    // expo-updates accepts a bodiless 204 as "no update" only when it names protocol 1.
    const protocol = { 'expo-protocol-version': '1', 'cache-control': 'private, max-age=0' };
    if (found.kind === 'none') {
      await reply.status(204).headers(protocol).send();
      return;
    }
    const parts: MultipartPart[] =
      found.kind === 'release'
        ? [
            {
              name: 'manifest',
              body: found.release.description!,
              headers: signature(found.release.descriptionSignature!, found.keyId),
            },
            { name: 'extensions', body: EXTENSIONS },
          ]
        : [
            {
              name: 'directive',
              body: found.bytes,
              headers: signature(found.signature, found.keyId),
            },
          ];
    // Recovery keys: apps built with codeSigningIncludeManifestResponseCertificateChain check the
    // leaf (and holder 2's certificate) against their embedded root; others ignore this part.
    if (found.certificateChain) {
      parts.push({ name: 'certificate_chain', body: Buffer.from(found.certificateChain, 'utf8') });
    }
    const { body, boundary } = encodeMultipart(parts);
    await reply
      .status(200)
      .headers({
        ...protocol,
        'expo-sfv-version': '0',
        'content-type': `multipart/mixed; boundary=${boundary}`,
      })
      .send(body);
  }
}
