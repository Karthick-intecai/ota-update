import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import type { Readable } from 'node:stream';
import { FunnelRecorder } from '../funnel/funnel-recorder.service';
import { withTenant, type Db, type Tx } from '../db/client';
import { deviceResolveApp } from '../db/definer';
import { releaseFiles, releases } from '../db/schema';
import { findPatch } from '../patches/worker';
import { BlobStore, blobKey } from '../storage/blob-store';
import { DB } from '../tokens';

const SHA256 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type Delivery =
  | { kind: 'file'; body: Readable; size: number; contentType: string }
  | { kind: 'patch'; body: Readable; size: number; baseReleaseId: string };

/** What the device asks for besides the file: `A-IM` and its current update. */
export interface DeliveryRequest {
  /** True when `A-IM` lists `bsdiff`. */
  wantsBsdiff: boolean;
  /** The device's current release id, lower-cased. */
  currentReleaseId?: string;
}

/**
 * Release files for devices (spec Phase 2.3 §6.3): only files of a committed release of the app
 * named in the URL; a bsdiff patch instead when the device asks and one was built.
 */
@Injectable()
export class AssetsService {
  private readonly logger = new Logger(AssetsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(BlobStore) private readonly store: BlobStore,
    @Inject(FunnelRecorder) private readonly funnel: FunnelRecorder,
  ) {}

  /** The file or patch to send, or null (404). */
  async deliver(
    appPublicId: string,
    sha256: string,
    req: DeliveryRequest,
  ): Promise<Delivery | null> {
    if (!SHA256.test(sha256)) return null;
    const app = await deviceResolveApp(this.db, appPublicId);
    if (!app) return null;
    const plan = await withTenant(this.db, app.orgId, async (tx) => {
      const [file] = await committedFiles(tx)
        .where(
          and(
            eq(releases.appId, app.appId),
            eq(releases.status, 'committed'),
            eq(releaseFiles.sha256, sha256),
          ),
        )
        .orderBy(desc(releases.sequence))
        .limit(1);
      if (!file) return null;
      const patch =
        req.wantsBsdiff && req.currentReleaseId
          ? await this.patchFor(tx, app.orgId, app.appId, sha256, req.currentReleaseId)
          : null;
      return { contentType: file.contentType, patch };
    });
    if (!plan) return null;
    if (plan.patch) {
      const got = await this.store.stream(plan.patch.key);
      if (got) {
        this.logger.log(
          `226 bsdiff ${sha256} from release ${plan.patch.baseReleaseId} (${got.size} bytes)`,
        );
        await this.funnel.download(this.db, { orgId: app.orgId, appId: app.appId, sha256 });
        return { kind: 'patch', ...got, baseReleaseId: plan.patch.baseReleaseId };
      }
      this.logger.warn(`patch object missing: ${plan.patch.key}`);
    }
    const key = blobKey(app.orgId, sha256);
    const got = await this.store.stream(key);
    if (!got) {
      this.logger.error(`release file missing from storage: ${key}`);
      return null;
    }
    await this.funnel.download(this.db, { orgId: app.orgId, appId: app.appId, sha256 });
    return { kind: 'file', ...got, contentType: plan.contentType };
  }

  /**
   * A built patch from the base release's launch file to `sha256`, when `sha256` is the launch
   * file of a committed release of the app with the base's platform and runtime (spec §6.8.6).
   */
  private async patchFor(
    tx: Tx,
    orgId: string,
    appId: string,
    sha256: string,
    baseReleaseId: string,
  ): Promise<{ key: string; baseReleaseId: string } | null> {
    if (!UUID.test(baseReleaseId)) return null;
    const [base] = await committedFiles(tx)
      .where(
        and(
          eq(releases.appId, appId),
          eq(releases.status, 'committed'),
          eq(releases.id, baseReleaseId),
          eq(releaseFiles.role, 'launch'),
        ),
      )
      .limit(1);
    if (!base || base.sha256 === sha256) return null;
    const [target] = await committedFiles(tx)
      .where(
        and(
          eq(releases.appId, appId),
          eq(releases.status, 'committed'),
          eq(releases.platform, base.platform),
          eq(releases.runtimeVersion, base.runtimeVersion),
          eq(releaseFiles.role, 'launch'),
          eq(releaseFiles.sha256, sha256),
        ),
      )
      .limit(1);
    if (!target) return null;
    const patch = await findPatch(tx, orgId, base.sha256, sha256);
    return patch ? { key: patch.key, baseReleaseId } : null;
  }
}

/** Files joined to their releases; callers add the app and committed-status filters. */
function committedFiles(tx: Tx) {
  return tx
    .select({
      sha256: releaseFiles.sha256,
      contentType: releaseFiles.contentType,
      platform: releases.platform,
      runtimeVersion: releases.runtimeVersion,
    })
    .from(releaseFiles)
    .innerJoin(releases, eq(releases.id, releaseFiles.releaseId))
    .$dynamic();
}
