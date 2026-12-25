import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import type { Config } from '../config';
import { withTx, type Db } from '../db/client';
import { deviceCodes, personalTokens, rateLimitHits } from '../db/schema';
import { notFound } from '../http/api-error';
import { newPublicId } from '../ids';
import { recordSecurityEvent } from '../security/security-events';
import { CONFIG, DB } from '../tokens';
import { hashToken, mintToken, PAT_LIFETIME_SEC, randomString } from './tokens';

/** No vowels and no look-alikes (0/O, 1/I/L), per the Global Constraints. */
const USER_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ23456789';
const USER_CODE_LENGTH = 8;
export const CODE_LIFETIME_SEC = 600;
export const POLL_INTERVAL_SEC = 5;
/** `POST /v1/device/code` per client IP per minute. */
const CODES_PER_MINUTE = 10;
/**
 * Wrong user codes on `POST /v1/device/approve` per user and per client IP in a fixed 10-minute
 * window (a code's lifetime), spec 5.5(4).
 */
const MISSES_PER_USER = 5;
const MISSES_PER_IP = 10;
/** A new user code that collides with a stored one is drawn again, at most this many times. */
const MAX_CODE_ATTEMPTS = 5;
const DEFAULT_CLIENT_NAME = 'ota CLI';

type Status = 'pending' | 'approved' | 'denied' | 'issued';

export interface DeviceCodeResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
}

/** The RFC 8628 errors a poll can get, each with status 400. */
export type PollError = 'authorization_pending' | 'slow_down' | 'access_denied' | 'expired_token';

/** What the CLI typed or the page sent, as stored: upper case, without the hyphen or spaces. */
const normalizeUserCode = (userCode: string) => userCode.toUpperCase().replace(/[\s-]/g, '');

/**
 * CLI login, our own subset of the OAuth device authorization grant (RFC 8628, spec 5.5). The CLI
 * gets a device code and a user code; the user approves or denies the user code in a browser
 * session; the CLI polls with the device code and gets a personal token exactly once. Both codes
 * are stored as SHA-256 hashes only, expire after 10 minutes, and are used once.
 */
@Injectable()
export class DeviceService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /**
   * Counts one code request for `ip` in a fixed one-minute window kept in `rate_limit_hits` (so
   * every server instance shares it; `failures` holds the window's request count here). Allows 10
   * a minute; otherwise answers the seconds until the window ends.
   */
  async allowCode(ip: string): Promise<{ allowed: boolean; retryAfterSec: number }> {
    const counted = await this.countInWindow(`device_code:ip:${ip}`, '1 minute');
    return { allowed: counted.hits <= CODES_PER_MINUTE, retryAfterSec: counted.retryAfterSec };
  }

  /**
   * Reserves one approval attempt for `userId` and for `ip` before the user code is checked, so
   * parallel guesses can't get past the limit: each key (`device_approve:user:…`,
   * `device_approve:ip:…`) counts attempts in a fixed 10-minute window in `rate_limit_hits`, and
   * `decide` gives the attempt back when the code was right. So only wrong codes stay counted: 5
   * per user and 10 per IP, then every attempt is refused (the seconds until the window ends).
   */
  async allowDecision(
    userId: string,
    ip: string,
  ): Promise<{ allowed: boolean; retryAfterSec: number }> {
    const limits = [
      { key: `device_approve:user:${userId}`, max: MISSES_PER_USER },
      { key: `device_approve:ip:${ip}`, max: MISSES_PER_IP },
    ];
    let allowed = true;
    let retryAfterSec = 0;
    for (const { key, max } of limits) {
      const counted = await this.countInWindow(key, '10 minutes');
      if (counted.hits > max) {
        allowed = false;
        retryAfterSec = Math.max(retryAfterSec, counted.retryAfterSec);
      }
    }
    return { allowed, retryAfterSec };
  }

  /**
   * Counts one hit for `key` in a fixed window of `window` (a Postgres interval) and returns the
   * window's count and the seconds until it ends. Atomic (one upsert), so concurrent hits are all
   * counted.
   */
  private async countInWindow(
    key: string,
    window: string,
  ): Promise<{ hits: number; retryAfterSec: number }> {
    const length = sql`${window}::interval`;
    const expired = sql`${rateLimitHits.windowStart} <= now() - ${length}`;
    const [row] = await this.db
      .insert(rateLimitHits)
      .values({ key, failures: 1 })
      .onConflictDoUpdate({
        target: rateLimitHits.key,
        set: {
          failures: sql`case when ${expired} then 1 else ${rateLimitHits.failures} + 1 end`,
          windowStart: sql`case when ${expired} then now() else ${rateLimitHits.windowStart} end`,
        },
      })
      .returning({
        hits: rateLimitHits.failures,
        retryAfterSec: sql<number>`greatest(1, ceil(extract(epoch from
          ${rateLimitHits.windowStart} + ${length} - now())))::int`,
      });
    return row!;
  }

  /** A new pending code pair. `clientName` names the personal token it may lead to. */
  async create(clientName: string | undefined): Promise<DeviceCodeResponse> {
    const deviceCode = randomBytes(32).toString('base64url');
    for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
      const userCode = randomString(USER_CODE_ALPHABET, USER_CODE_LENGTH);
      const inserted = await this.db
        .insert(deviceCodes)
        .values({
          publicId: newPublicId('dev'),
          deviceCodeHash: hashToken(deviceCode),
          userCodeHash: hashToken(userCode),
          clientName: clientName ?? null,
          expiresAt: new Date(Date.now() + CODE_LIFETIME_SEC * 1000),
        })
        // User codes are unique, expired ones included: a collision draws another.
        .onConflictDoNothing({ target: deviceCodes.userCodeHash })
        .returning({ id: deviceCodes.id });
      if (inserted.length === 0) continue;
      const display = `${userCode.slice(0, 4)}-${userCode.slice(4)}`;
      const verificationUri = `${this.config.dashboardUrl}/device`;
      return {
        device_code: deviceCode,
        user_code: display,
        verification_uri: verificationUri,
        verification_uri_complete: `${verificationUri}?user_code=${display}`,
        expires_in: CODE_LIFETIME_SEC,
        interval: POLL_INTERVAL_SEC,
      };
    }
    throw new Error(`No free user code after ${MAX_CODE_ATTEMPTS} attempts`);
  }

  /**
   * Records the signed-in user's decision on a pending, unexpired user code (any case, with or
   * without the hyphen). Anything else, a code already decided included, is 404. Call after
   * `allowDecision(userId, ip)`: a right code gives that attempt back, a wrong one keeps it.
   */
  async decide(
    userId: string,
    ip: string,
    userCode: string,
    decision: 'approve' | 'deny',
  ): Promise<void> {
    const status: Status = decision === 'approve' ? 'approved' : 'denied';
    const rows = await this.db
      .update(deviceCodes)
      .set({ status, userId })
      .where(
        and(
          eq(deviceCodes.userCodeHash, hashToken(normalizeUserCode(userCode))),
          eq(deviceCodes.status, 'pending' satisfies Status),
          gt(deviceCodes.expiresAt, new Date()),
        ),
      )
      .returning({ id: deviceCodes.id });
    if (rows.length === 0) throw notFound('No such code, or it has expired or been used.');
    await this.db
      .update(rateLimitHits)
      .set({ failures: sql`greatest(${rateLimitHits.failures} - 1, 0)` })
      .where(
        inArray(rateLimitHits.key, [`device_approve:user:${userId}`, `device_approve:ip:${ip}`]),
      );
  }

  /**
   * One poll by the CLI, under a row lock so that two polls at once issue at most one token. An
   * unknown, expired or already used device code is `expired_token`; a poll less than 5 s after
   * the previous one is `slow_down`. An approved code issues a 90-day personal token for the user
   * who approved it, records `pat.created` in the same transaction, and is used up.
   */
  poll(
    deviceCode: string,
    request: { ip: string; userAgent: string | null },
  ): Promise<{ error: PollError } | { accessToken: string }> {
    return withTx(this.db, async (tx) => {
      const [row] = await tx
        .select()
        .from(deviceCodes)
        .where(eq(deviceCodes.deviceCodeHash, hashToken(deviceCode)))
        .for('update');
      const now = new Date();
      if (!row || row.status === ('issued' satisfies Status) || row.expiresAt <= now) {
        return { error: 'expired_token' as const };
      }
      await tx.update(deviceCodes).set({ lastPolledAt: now }).where(eq(deviceCodes.id, row.id));
      const lastPolled = row.lastPolledAt?.getTime();
      if (lastPolled !== undefined && now.getTime() - lastPolled < POLL_INTERVAL_SEC * 1000) {
        return { error: 'slow_down' as const };
      }
      if (row.status === ('denied' satisfies Status)) return { error: 'access_denied' as const };
      if (row.status !== ('approved' satisfies Status) || !row.userId) {
        return { error: 'authorization_pending' as const };
      }

      const minted = mintToken('pat');
      const tokenId = newPublicId('pat');
      const name = row.clientName ?? DEFAULT_CLIENT_NAME;
      await tx.insert(personalTokens).values({
        publicId: tokenId,
        userId: row.userId,
        name,
        tokenHash: minted.hash,
        tokenPrefix: minted.prefix,
        expiresAt: new Date(now.getTime() + PAT_LIFETIME_SEC * 1000),
      });
      await tx
        .update(deviceCodes)
        .set({ status: 'issued' satisfies Status })
        .where(eq(deviceCodes.id, row.id));
      await recordSecurityEvent(tx, {
        userId: row.userId,
        action: 'pat.created',
        ip: request.ip,
        userAgent: request.userAgent ?? undefined,
        details: { tokenId, name },
      });
      return { accessToken: minted.value };
    });
  }
}
