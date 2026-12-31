import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { parseEnvelope, type Event } from '../src/ingest/envelope';
import { scrubEvent } from '../src/ingest/scrub';

const DIR = join(__dirname, '..', '..', 'sdk', 'test-vectors', 'observability');
const load = (name: string): unknown => JSON.parse(readFileSync(join(DIR, name), 'utf8'));
// kscrash-report.json is a raw KSCrash report (the iOS converter's input), not an envelope.
const envelopes = readdirSync(DIR).filter(
  (f) => f.endsWith('.json') && !f.startsWith('scrub-') && f !== 'kscrash-report.json',
);

describe('parseEnvelope', () => {
  test.each(envelopes)('%s parses', (name) => {
    const r = parseEnvelope(load(name));
    expect(r).toMatchObject({ ok: true });
  });

  test('more than 100 events fail', () => {
    const one = (load('js-error.json') as { events: unknown[] }).events[0];
    const r = parseEnvelope({ ...(load('js-error.json') as object), events: Array(101).fill(one) });
    expect(r.ok).toBe(false);
  });

  test('no events fail', () => {
    expect(parseEnvelope({ ...(load('js-error.json') as object), events: [] }).ok).toBe(false);
  });

  test('an unknown event type fails', () => {
    const env = load('js-error.json') as { events: { type: string }[] };
    env.events[0]!.type = 'telemetry';
    expect(parseEnvelope(env).ok).toBe(false);
  });

  test('a bad platform or identity source fails', () => {
    const env = load('js-error.json') as {
      events: { identity: { platform: string; identitySource: string } }[];
    };
    env.events[0]!.identity.platform = 'web';
    expect(parseEnvelope(env).ok).toBe(false);
  });

  test('more than 100 breadcrumbs fail', () => {
    const env = load('js-error.json') as { events: { breadcrumbs: unknown[] }[] };
    env.events[0]!.breadcrumbs = Array(101).fill(env.events[0]!.breadcrumbs[0]);
    expect(parseEnvelope(env).ok).toBe(false);
  });

  test('a session event without session data fails', () => {
    const env = load('session.json') as { events: { session?: unknown }[] };
    delete env.events[0]!.session;
    expect(parseEnvelope(env).ok).toBe(false);
  });
});

describe('scrubEvent', () => {
  test('scrub-in becomes scrub-out', () => {
    expect(scrubEvent(load('scrub-in.json') as Event)).toEqual(load('scrub-out.json'));
  });

  test('does not change the input object', () => {
    const input = load('scrub-in.json') as Event;
    const copy = structuredClone(input);
    scrubEvent(input);
    expect(input).toEqual(copy);
  });
});
