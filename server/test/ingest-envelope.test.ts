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

// One bad event is dropped on its own; it never fails the envelope (and the good events with it).
const dropsOnlyEvent = (env: unknown) => {
  const r = parseEnvelope(env);
  return r.ok && r.envelope.events.length === 0 && r.invalid === 1;
};

describe('parseEnvelope', () => {
  test('a bad event among good ones is dropped and the good ones kept', () => {
    const good = (load('js-error.json') as { events: { eventId: string }[] }).events[0]!;
    const bad = { ...good, exception: { type: 'Error', value: 'v'.repeat(5001) } };
    const r = parseEnvelope({ ...(load('js-error.json') as object), events: [good, bad, good] });
    expect(r).toMatchObject({ ok: true, invalid: 1 });
    expect(r.ok && r.envelope.events.length).toBe(2);
  });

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

  test('an unknown event type is dropped', () => {
    const env = load('js-error.json') as { events: { type: string }[] };
    env.events[0]!.type = 'telemetry';
    expect(dropsOnlyEvent(env)).toBe(true);
  });

  test('a bad platform or identity source is dropped', () => {
    const env = load('js-error.json') as {
      events: { identity: { platform: string; identitySource: string } }[];
    };
    env.events[0]!.identity.platform = 'web';
    expect(dropsOnlyEvent(env)).toBe(true);
  });

  test('more than 100 breadcrumbs is dropped', () => {
    const env = load('js-error.json') as { events: { breadcrumbs: unknown[] }[] };
    env.events[0]!.breadcrumbs = Array(101).fill(env.events[0]!.breadcrumbs[0]);
    expect(dropsOnlyEvent(env)).toBe(true);
  });

  test('a session event without session data is dropped', () => {
    const env = load('session.json') as { events: { session?: unknown }[] };
    delete env.events[0]!.session;
    expect(dropsOnlyEvent(env)).toBe(true);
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
