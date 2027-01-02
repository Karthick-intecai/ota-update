import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

/** Codegen spec for the observability TurboModule. Every value crosses as a JSON string. */
export interface Spec extends TurboModule {
  captureEvent(json: string): void;
  setIdentity(json: string): void;
  addBreadcrumb(json: string): void;
  /** Synchronous: the event is on disk before this returns, so a crashing process can't lose it. */
  writeFatalSync(json: string): boolean;
  flush(): Promise<void>;
  /**
   * Crash-test hooks for the example apps. They work only when the app sets dev.ota.obsTestHooks
   * (Android meta-data) / OTAObsTestHooks (Info.plist) to true; otherwise they do nothing.
   * testAction: the `otaAction` launch argument (Android intent extra, iOS `-otaAction <id>`), once.
   */
  testAction(): string | null;
  crashForTest(): void;
  freezeForTest(ms: number): void;
}

/**
 * null in Expo Go, when the native part isn't built in, or outside a React Native app (Expo Router
 * evaluates route files in Node and on web, where there is no TurboModuleRegistry): the SDK then
 * does nothing.
 */
export default typeof TurboModuleRegistry?.get === 'function'
  ? TurboModuleRegistry.get<Spec>('OtaObservability')
  : null;
