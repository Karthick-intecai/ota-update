import NativeObservability from './NativeObservability';
import {
  createObservability,
  type ErrorUtilsLike,
  type ExpoUpdatesLike,
  type HermesLike,
} from './core';

export type { CaptureContext, Level, Observability } from './core';

declare const ErrorUtils: ErrorUtilsLike | undefined;
declare const HermesInternal: HermesLike | undefined;
declare const require: (id: string) => unknown;

/** expo-updates when the app has it (Expo); undefined in bare React Native. */
function expoUpdates(): ExpoUpdatesLike | undefined {
  try {
    const u = require('expo-updates') as Partial<ExpoUpdatesLike> & { isEnabled?: boolean };
    if (!u || u.isEnabled === false) return undefined;
    return {
      updateId: u.updateId ?? null,
      isEmbeddedLaunch: u.isEmbeddedLaunch ?? true,
      channel: u.channel ?? null,
      runtimeVersion: u.runtimeVersion ?? null,
    };
  } catch {
    return undefined;
  }
}

const obs = createObservability(
  NativeObservability,
  typeof ErrorUtils === 'undefined' ? undefined : ErrorUtils,
  typeof HermesInternal === 'undefined' ? undefined : HermesInternal,
  console,
  expoUpdates(),
);

export const { captureException, captureMessage, addBreadcrumb, setTag, setContext, flush } = obs;

/** Crash-test hooks for the example apps (no-ops unless the app enables them, see NativeObservability). */
export const testHooks = {
  action: (): string | null => NativeObservability?.testAction() ?? null,
  crashNative: (): void => NativeObservability?.crashForTest(),
  freeze: (ms: number): void => NativeObservability?.freezeForTest(ms),
};
