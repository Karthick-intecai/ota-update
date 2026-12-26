/**
 * The device routes' funnel recorder (Phase 2.6 spec §8.4): every write runs in a savepoint and a
 * failure is logged, never returned, so recording can never fail an update check or a download.
 */
import { Injectable, Logger } from '@nestjs/common';
import type { Db, Tx } from '../db/client';
import { withTenant } from '../db/client';
import { recordCheck, recordDownload, type CheckFacts, type Platform } from './recorder';

export interface DownloadFacts {
  orgId: string;
  appId: string;
  sha256: string;
  platform?: Platform;
}

@Injectable()
export class FunnelRecorder {
  private readonly logger = new Logger(FunnelRecorder.name);

  /** Records a check inside the device route's tenant transaction, in a savepoint. */
  async check(tx: Tx, f: CheckFacts): Promise<void> {
    try {
      await tx.transaction((sp) => this.writeCheck(sp, f));
    } catch (err) {
      this.logger.warn(`funnel check not recorded: ${(err as Error).message}`);
    }
  }

  /** Counts a download in its own short tenant transaction (after the file is chosen). */
  async download(db: Db, f: DownloadFacts): Promise<void> {
    try {
      await withTenant(db, f.orgId, (tx) => this.writeDownload(tx, f));
    } catch (err) {
      this.logger.warn(`funnel download not recorded: ${(err as Error).message}`);
    }
  }

  protected writeCheck(tx: Tx, f: CheckFacts): Promise<void> {
    return recordCheck(tx, f);
  }

  protected writeDownload(tx: Tx, f: DownloadFacts): Promise<void> {
    return recordDownload(tx, f);
  }
}
