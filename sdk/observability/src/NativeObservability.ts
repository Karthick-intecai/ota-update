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
}

/** null in Expo Go or when the native part isn't built in: the SDK then does nothing. */
export default TurboModuleRegistry.get<Spec>('OtaObservability');
