import type { Event } from './envelope';

/** Key fragments whose values are replaced (spec goal 11); matched on the lower-cased key. */
const SECRET_KEY_PARTS = [
  'password',
  'passwd',
  'secret',
  'token',
  'authorization',
  'cookie',
  'api_key',
  'apikey',
  'session',
];
const REDACTED = '[redacted]';

const isSecret = (key: string) => {
  const k = key.toLowerCase();
  return SECRET_KEY_PARTS.some((p) => k.includes(p));
};
const isIp = (key: string) => {
  const k = key.toLowerCase();
  return k === 'ip' || k === 'ipaddress';
};

function scrubValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrubValue);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (isIp(k)) continue;
      out[k] = isSecret(k) ? REDACTED : scrubValue(v);
    }
    return out;
  }
  return value;
}

/**
 * A copy of `e` with secret-looking values redacted and IP addresses removed in `tags`,
 * `contexts` and breadcrumb `data` (the same rules the SDKs apply on the device).
 */
export function scrubEvent(e: Event): Event {
  const out: Event = structuredClone(e);
  if (out.tags) out.tags = scrubValue(out.tags) as Record<string, string>;
  if (out.contexts) out.contexts = scrubValue(out.contexts) as Event['contexts'];
  if (out.breadcrumbs) {
    out.breadcrumbs = out.breadcrumbs.map((b) =>
      b.data ? { ...b, data: scrubValue(b.data) as Record<string, unknown> } : b,
    );
  }
  return out;
}
