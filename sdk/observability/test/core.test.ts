import { describe, expect, it, vi } from 'vitest';
import { createObservability, type ErrorUtilsLike, type ObsNative } from '../src/core';

function fakeNative(over: Partial<ObsNative> = {}) {
  return {
    captureEvent: vi.fn(),
    setIdentity: vi.fn(),
    addBreadcrumb: vi.fn(),
    writeFatalSync: vi.fn(),
    flush: vi.fn(async () => undefined),
    ...over,
  };
}

function fakeErrorUtils() {
  const previous = vi.fn();
  const eu: ErrorUtilsLike & { handler: (e: unknown, fatal?: boolean) => void } = {
    handler: previous,
    getGlobalHandler: () => eu.handler,
    setGlobalHandler: (h) => {
      eu.handler = h;
    },
  };
  return { eu, previous };
}

function fakeConsole() {
  const error = vi.fn();
  const warn = vi.fn();
  return { con: { error, warn, log: vi.fn() }, error, warn };
}

function hermesFake() {
  let onUnhandled: ((id: number, rejection: unknown) => void) | undefined;
  return {
    hermes: {
      enablePromiseRejectionTracker: (o: {
        allRejections: boolean;
        onUnhandled: (id: number, r: unknown) => void;
      }) => {
        onUnhandled = o.onUnhandled;
      },
    },
    reject: (r: unknown) => onUnhandled?.(1, r),
  };
}

const parse = (fn: unknown, call = 0) =>
  JSON.parse((fn as { mock: { calls: unknown[][] } }).mock.calls[call]![0] as string);

describe('@ota/observability core', () => {
  it('fatal JS error → writeFatalSync once (error, level fatal, mechanism js), then the previous handler', () => {
    const native = fakeNative();
    const { eu, previous } = fakeErrorUtils();
    createObservability(native, eu, undefined, fakeConsole().con);
    const err = new TypeError('undefined is not a function');
    eu.handler(err, true);
    expect(native.writeFatalSync).toHaveBeenCalledTimes(1);
    const e = parse(native.writeFatalSync);
    expect(e.type).toBe('error');
    expect(e.level).toBe('fatal');
    expect(e.exception).toEqual({
      type: 'TypeError',
      value: 'undefined is not a function',
      mechanism: 'js',
      handled: false,
    });
    expect(e.jsStack).toContain('TypeError');
    expect(e.eventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(native.captureEvent).not.toHaveBeenCalled();
    expect(previous).toHaveBeenCalledWith(err, true);
  });

  it('non-fatal → captureEvent with level error', () => {
    const native = fakeNative();
    const { eu, previous } = fakeErrorUtils();
    createObservability(native, eu, undefined, fakeConsole().con);
    eu.handler(new Error('soft'), false);
    expect(parse(native.captureEvent).level).toBe('error');
    expect(native.writeFatalSync).not.toHaveBeenCalled();
    expect(previous).toHaveBeenCalled();
  });

  it('unhandled promise rejection → mechanism js_promise', () => {
    const native = fakeNative();
    const h = hermesFake();
    createObservability(native, fakeErrorUtils().eu, h.hermes, fakeConsole().con);
    h.reject(new Error('nope'));
    const e = parse(native.captureEvent);
    expect(e.exception.mechanism).toBe('js_promise');
    expect(e.exception.value).toBe('nope');
  });

  it('previous handler still runs when native throws', () => {
    const native = fakeNative({
      writeFatalSync: vi.fn(() => {
        throw new Error('native down');
      }),
    });
    const { eu, previous } = fakeErrorUtils();
    createObservability(native, eu, undefined, fakeConsole().con);
    const err = new Error('boom');
    eu.handler(err, true);
    expect(previous).toHaveBeenCalledWith(err, true);
  });

  it("console.error('x') → breadcrumb, and the original console still runs", () => {
    const native = fakeNative();
    const c = fakeConsole();
    createObservability(native, fakeErrorUtils().eu, undefined, c.con);
    c.con.error('x', 1);
    expect(c.error).toHaveBeenCalledWith('x', 1);
    const b = parse(native.addBreadcrumb);
    expect(b.category).toBe('console');
    expect(b.message).toBe('error: x 1');
  });

  it('expo-updates update → setIdentity with its id and channel', () => {
    const native = fakeNative();
    createObservability(native, fakeErrorUtils().eu, undefined, fakeConsole().con, {
      updateId: 'r1',
      isEmbeddedLaunch: false,
      channel: 'production',
      runtimeVersion: '1.0.0',
    });
    expect(parse(native.setIdentity)).toEqual({
      updateId: 'r1',
      runtimeVersion: '1.0.0',
      channel: 'production',
    });
  });

  it("expo-updates embedded launch → updateId 'embedded'", () => {
    const native = fakeNative();
    createObservability(native, fakeErrorUtils().eu, undefined, fakeConsole().con, {
      updateId: 'abc',
      isEmbeddedLaunch: true,
      channel: null,
      runtimeVersion: null,
    });
    expect(parse(native.setIdentity).updateId).toBe('embedded');
  });

  it('the error event carries the bundle updateId, tags and contexts', () => {
    const native = fakeNative();
    const obs = createObservability(native, fakeErrorUtils().eu, undefined, fakeConsole().con, {
      updateId: 'r1',
      isEmbeddedLaunch: false,
      channel: 'production',
      runtimeVersion: '1.0.0',
    });
    obs.setTag('screen', 'Home');
    obs.setContext('cart', { items: 2 });
    obs.captureException('a string', { tags: { flow: 'pay' } });
    const e = parse(native.captureEvent);
    expect(e.bundle).toEqual({ updateId: 'r1' });
    expect(e.tags).toEqual({ screen: 'Home', flow: 'pay' });
    expect(e.contexts).toEqual({ cart: { items: 2 } });
    expect(e.exception).toEqual({
      type: 'Error',
      value: 'a string',
      mechanism: 'js',
      handled: true,
    });
  });

  it('captureMessage → type message', () => {
    const native = fakeNative();
    createObservability(native, fakeErrorUtils().eu, undefined, fakeConsole().con).captureMessage(
      'hi',
      'warning',
    );
    const e = parse(native.captureEvent);
    expect(e.type).toBe('message');
    expect(e.message).toBe('hi');
    expect(e.level).toBe('warning');
  });

  it('no native module → every call is a no-op', () => {
    const c = fakeConsole();
    const obs = createObservability(undefined, fakeErrorUtils().eu, undefined, c.con);
    obs.captureException(new Error('x'));
    obs.addBreadcrumb({ category: 'app', message: 'y' });
    c.con.warn('z');
    expect(c.warn).toHaveBeenCalledWith('z');
  });
});
