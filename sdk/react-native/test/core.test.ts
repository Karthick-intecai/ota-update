import { describe, expect, it, vi } from 'vitest';
import { createOta, type ErrorUtilsLike, type OtaNative } from '../src/core';

function fakeNative(over: Partial<OtaNative> = {}): OtaNative {
  return {
    markHealthy: vi.fn(),
    recordLaunchFailure: vi.fn(() => true),
    getCurrentUpdate: vi.fn(() => ({ id: 'u2', isEmbedded: false })),
    checkForUpdate: vi.fn(async () => 'NoUpdate'),
    log: vi.fn(),
    bundleStarted: vi.fn(),
    ...over,
  };
}

function fakeErrorUtils(): ErrorUtilsLike & { handler: (e: unknown, fatal?: boolean) => void } {
  const eu = {
    handler: vi.fn() as (e: unknown, fatal?: boolean) => void,
    getGlobalHandler: () => eu.handler,
    setGlobalHandler: (h: (e: unknown, fatal?: boolean) => void) => {
      eu.handler = h;
    },
  };
  return eu;
}

describe('@ota/react-native core', () => {
  it('markHealthy is exported and calls the native module once', () => {
    const native = fakeNative();
    createOta(native, fakeErrorUtils()).markHealthy();
    expect(native.markHealthy).toHaveBeenCalledTimes(1);
  });

  it('installCrashHandler records the launch failure, then calls the previous handler, on a fatal error', () => {
    const native = fakeNative();
    const eu = fakeErrorUtils();
    const previous = eu.handler;
    const order: string[] = [];
    (native.recordLaunchFailure as ReturnType<typeof vi.fn>).mockImplementation(() => {
      order.push('record');
      return true;
    });
    (previous as ReturnType<typeof vi.fn>).mockImplementation(() => order.push('previous'));
    createOta(native, eu).installCrashHandler();
    const err = new Error('boom');
    eu.handler(err, true);
    expect(order).toEqual(['record', 'previous']);
    expect(previous).toHaveBeenCalledWith(err, true);
  });

  it('a non-fatal error does not record a launch failure', () => {
    const native = fakeNative();
    const eu = fakeErrorUtils();
    const previous = eu.handler;
    createOta(native, eu).installCrashHandler();
    eu.handler(new Error('meh'), false);
    expect(native.recordLaunchFailure).not.toHaveBeenCalled();
    expect(previous).toHaveBeenCalled();
  });

  it('installCrashHandler is idempotent', () => {
    const native = fakeNative();
    const eu = fakeErrorUtils();
    const ota = createOta(native, eu);
    ota.installCrashHandler();
    ota.installCrashHandler();
    eu.handler(new Error('x'), true);
    expect(native.recordLaunchFailure).toHaveBeenCalledTimes(1);
  });

  it('installCrashHandler tells the engine the bundle has started (the health clock starts here)', () => {
    const native = fakeNative();
    createOta(native, fakeErrorUtils()).installCrashHandler();
    expect(native.bundleStarted).toHaveBeenCalledTimes(1);
  });

  it('getCurrentUpdate passes the native result through', () => {
    expect(createOta(fakeNative(), fakeErrorUtils()).getCurrentUpdate()).toEqual({ id: 'u2', isEmbedded: false });
  });

  it('reportRendered logs OTA_RENDERED with the running id, or embedded', () => {
    const a = fakeNative();
    createOta(a, fakeErrorUtils()).reportRendered();
    expect(a.log).toHaveBeenCalledWith('OTA_RENDERED id=u2');
    const b = fakeNative({ getCurrentUpdate: vi.fn(() => ({ id: null, isEmbedded: true })) });
    createOta(b, fakeErrorUtils()).reportRendered();
    expect(b.log).toHaveBeenCalledWith('OTA_RENDERED id=embedded');
  });
});
