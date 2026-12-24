/** The native module's surface, as the Codegen spec (NativeOta.ts) declares it. */
export interface OtaNative {
  markHealthy(): void;
  /** Synchronous, so it finishes before a crashing process dies. */
  recordLaunchFailure(): boolean;
  getCurrentUpdate(): CurrentUpdate;
  checkForUpdate(): Promise<string>;
  log(message: string): void;
  /** Starts the engine's 10 s health clock: called once the JS bundle is running. */
  bundleStarted(): void;
}

export interface CurrentUpdate {
  id: string | null;
  isEmbedded: boolean;
}

type GlobalHandler = (error: unknown, isFatal?: boolean) => void;

/** The part of React Native's global ErrorUtils this package uses. */
export interface ErrorUtilsLike {
  getGlobalHandler(): GlobalHandler;
  setGlobalHandler(handler: GlobalHandler): void;
}

export interface Ota {
  markHealthy(): void;
  getCurrentUpdate(): CurrentUpdate;
  /** Resolves to the engine's CheckResult name, e.g. "NoUpdate" or "Installed". */
  checkForUpdate(): Promise<string>;
  /**
   * Records a launch failure on a fatal JS error, then calls the previous handler, and tells the engine the
   * bundle has started (its health clock starts now). Call first thing in the bundle. Safe to call twice.
   */
  installCrashHandler(): void;
  /** Logs `OTA_RENDERED id=<id|embedded>`, which the POC harness reads. */
  reportRendered(): void;
}

export function createOta(native: OtaNative, errorUtils: ErrorUtilsLike | undefined): Ota {
  let installed = false;
  return {
    markHealthy: () => native.markHealthy(),
    getCurrentUpdate: () => native.getCurrentUpdate(),
    checkForUpdate: () => native.checkForUpdate(),
    installCrashHandler() {
      if (installed || !errorUtils) return;
      installed = true;
      const previous = errorUtils.getGlobalHandler();
      errorUtils.setGlobalHandler((error, isFatal) => {
        if (isFatal) {
          try {
            native.recordLaunchFailure();
          } catch {
            // Never let recording get in the way of the normal crash path.
          }
        }
        previous(error, isFatal);
      });
      native.bundleStarted();
    },
    reportRendered() {
      native.log(`OTA_RENDERED id=${native.getCurrentUpdate().id ?? 'embedded'}`);
    },
  };
}
