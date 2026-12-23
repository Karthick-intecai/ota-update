import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

/** Codegen spec for the OTA engine's TurboModule. Sync methods return a value; void ones are fire-and-forget. */
export interface Spec extends TurboModule {
  markHealthy(): void;
  recordLaunchFailure(): boolean;
  getCurrentUpdate(): { id: string | null; isEmbedded: boolean };
  checkForUpdate(): Promise<string>;
  log(message: string): void;
  bundleStarted(): void;
}

export default TurboModuleRegistry.getEnforcing<Spec>('OtaModule');
