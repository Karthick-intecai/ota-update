/** Per-key request limits for the public device routes (spec Phase 2.3 §6.4). */
export interface DeviceLimits {
  /** Manifest checks per minute per (app, EAS-Client-ID). */
  manifestPerDevice: number;
  /** Manifest checks per minute per client IP. */
  manifestPerIp: number;
  /** Asset downloads per minute per client IP. */
  assetsPerIp: number;
  /** Crash envelopes per minute per app (Phase 3.1 §10). */
  ingestPerApp: number;
  /** Crash envelopes per minute per (app, install id). */
  ingestPerInstall: number;
  /** Crash envelopes per minute per client IP. */
  ingestPerIp: number;
  /** Stored crash data per app per UTC day, in bytes: a leaked ingest key can't fill the disk. */
  ingestBytesPerAppPerDay: number;
}

export const DEFAULT_DEVICE_LIMITS: DeviceLimits = {
  manifestPerDevice: 60,
  manifestPerIp: 600,
  assetsPerIp: 600,
  ingestPerApp: 6000,
  ingestPerInstall: 10,
  ingestPerIp: 600,
  ingestBytesPerAppPerDay: 200 * 1024 * 1024,
};

/**
 * A fixed-window counter per key, in memory (one API instance at beta; build 7 replaces it).
 * Expired windows are swept at most once per window, so memory follows the active keys.
 */
export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private lastSweep: number;

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.lastSweep = now();
  }

  get size(): number {
    return this.windows.size;
  }

  take(key: string): { ok: true } | { ok: false; retryAfterSec: number } {
    const now = this.now();
    if (now - this.lastSweep >= this.windowMs) {
      for (const [k, w] of this.windows) if (now - w.start >= this.windowMs) this.windows.delete(k);
      this.lastSweep = now;
    }
    let w = this.windows.get(key);
    if (!w || now - w.start >= this.windowMs) {
      w = { start: now, count: 0 };
      this.windows.set(key, w);
    }
    if (w.count >= this.limit) {
      return {
        ok: false,
        retryAfterSec: Math.max(1, Math.ceil((w.start + this.windowMs - now) / 1000)),
      };
    }
    w.count++;
    return { ok: true };
  }
}

/** Bytes per key per UTC day, in memory; resets at midnight UTC. */
export class DailyByteBudget {
  private day = '';
  private readonly used = new Map<string, number>();

  constructor(
    private readonly limit: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private roll(): void {
    const today = new Date(this.now()).toISOString().slice(0, 10);
    if (today !== this.day) {
      this.day = today;
      this.used.clear();
    }
  }

  /** Refused once the key has used its budget; until then the bytes are counted. */
  take(key: string, bytes: number): { ok: true } | { ok: false; retryAfterSec: number } {
    this.roll();
    const used = this.used.get(key) ?? 0;
    if (used >= this.limit) {
      const midnight = Date.parse(`${this.day}T00:00:00.000Z`) + 24 * 3600 * 1000;
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((midnight - this.now()) / 1000)) };
    }
    this.used.set(key, used + bytes);
    return { ok: true };
  }
}

/** The device routes' limiters, one per bucket kind; one shared instance per app. */
export class DeviceLimiters {
  readonly manifestPerDevice: RateLimiter;
  readonly manifestPerIp: RateLimiter;
  readonly assetsPerIp: RateLimiter;
  readonly ingestPerApp: RateLimiter;
  readonly ingestPerInstall: RateLimiter;
  readonly ingestPerIp: RateLimiter;
  readonly ingestBytesPerApp: DailyByteBudget;

  constructor(overrides: Partial<DeviceLimits> = {}) {
    const limits = { ...DEFAULT_DEVICE_LIMITS, ...overrides };
    this.manifestPerDevice = new RateLimiter(limits.manifestPerDevice);
    this.manifestPerIp = new RateLimiter(limits.manifestPerIp);
    this.assetsPerIp = new RateLimiter(limits.assetsPerIp);
    this.ingestPerApp = new RateLimiter(limits.ingestPerApp);
    this.ingestPerInstall = new RateLimiter(limits.ingestPerInstall);
    this.ingestPerIp = new RateLimiter(limits.ingestPerIp);
    this.ingestBytesPerApp = new DailyByteBudget(limits.ingestBytesPerAppPerDay);
  }
}
