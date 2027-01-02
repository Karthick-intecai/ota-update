import * as z from 'zod';

/**
 * The crash SDK wire format (Phase 3.1; `sdk/test-vectors/observability`). This schema is the
 * source of truth: the Kotlin and Swift SDKs are tested against the same vectors.
 */

const str = (max: number) => z.string().max(max);
const iso = z.iso.datetime({ offset: true });
const record = z.record(z.string().max(200), z.unknown());

const identity = z.object({
  appId: str(64),
  platform: z.enum(['android', 'ios']),
  nativeVersion: str(64),
  nativeBuild: str(64),
  runtimeVersion: str(128).nullable(),
  updateId: str(64).nullable(),
  channel: str(128).nullable(),
  installId: str(128),
  identitySource: z.enum(['native', 'js', 'late', 'unknown']),
});

const frame = z.object({
  function: str(1000).optional(),
  module: str(500).optional(),
  file: str(1000).optional(),
  line: z.number().int().nonnegative().optional(),
  column: z.number().int().nonnegative().optional(),
  address: str(32).optional(),
  inApp: z.boolean().optional(),
});

const thread = z.object({
  id: str(64),
  name: str(200).optional(),
  crashed: z.boolean(),
  frames: z.array(frame).max(500),
});

export const eventSchema = z
  .object({
    eventId: z.uuid(),
    type: z.enum(['crash', 'error', 'anr', 'hang', 'message', 'session']),
    timestamp: iso,
    level: z.enum(['fatal', 'error', 'warning', 'info']),
    identity,
    exception: z
      .object({
        type: str(500),
        value: str(5000),
        mechanism: z.enum([
          'jvm',
          'ndk',
          'anr',
          'signal',
          'mach',
          'nsexception',
          'cpp',
          'js',
          'js_promise',
          'hang',
        ]),
        handled: z.boolean(),
      })
      .optional(),
    threads: z.array(thread).max(200).optional(),
    images: z
      .array(
        z.object({
          name: str(500),
          uuid: str(64),
          loadAddress: str(32),
          size: z.number().int().nonnegative().optional(),
        }),
      )
      .max(2000)
      .optional(),
    jsStack: str(100_000).optional(),
    bundle: z.object({ updateId: str(64).nullable(), hash: str(128).optional() }).optional(),
    message: str(10_000).optional(),
    breadcrumbs: z
      .array(
        z.object({
          timestamp: iso,
          category: str(100),
          message: str(2000),
          data: record.optional(),
        }),
      )
      .max(100)
      .optional(),
    tags: z.record(z.string().max(200), z.string().max(1000)).optional(),
    contexts: z.record(z.string().max(200), record).optional(),
    device: z.object({ model: str(200), osVersion: str(64), arch: str(64) }).optional(),
    session: z
      .object({
        sessionId: str(128),
        seq: z.number().int().nonnegative(),
        status: z.enum(['ok', 'errored', 'crashed', 'abnormal']),
        startedAt: iso,
        durationMs: z.number().int().nonnegative(),
        errors: z.number().int().nonnegative(),
      })
      .optional(),
  })
  .refine((e) => (e.type === 'session') === (e.session !== undefined), {
    message: 'session events, and only they, carry session',
  });

export type Event = z.infer<typeof eventSchema>;

/** The wrapper; each event is checked on its own, so one bad event can't fail the rest. */
const wrapperSchema = z.object({
  sdk: z.object({ name: str(100), version: str(64) }),
  sentAt: iso,
  events: z.array(z.unknown()).min(1).max(100),
});

export interface Envelope {
  sdk: { name: string; version: string };
  sentAt: string;
  events: Event[];
}

/**
 * A bad wrapper fails the whole envelope. An event that breaks a limit is left out and
 * counted in `invalid`, and the valid events are kept: phones delete a batch the server
 * refuses, so refusing all of it for one bad event would lose good crash reports.
 */
export function parseEnvelope(
  json: unknown,
): { ok: true; envelope: Envelope; invalid: number } | { ok: false; error: string } {
  const r = wrapperSchema.safeParse(json);
  if (!r.success) {
    const issue = r.error.issues[0];
    return {
      ok: false,
      error: `${issue?.path.join('.') || 'envelope'}: ${issue?.message ?? 'invalid'}`,
    };
  }
  const events: Event[] = [];
  let invalid = 0;
  for (const raw of r.data.events) {
    const e = eventSchema.safeParse(raw);
    if (e.success) events.push(e.data);
    else invalid++;
  }
  return { ok: true, envelope: { sdk: r.data.sdk, sentAt: r.data.sentAt, events }, invalid };
}
