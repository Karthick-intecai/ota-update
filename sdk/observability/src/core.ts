/** The native module's surface (NativeObservability.ts). */
export interface ObsNative {
  captureEvent(json: string): void;
  setIdentity(json: string): void;
  addBreadcrumb(json: string): void;
  writeFatalSync(json: string): unknown;
  flush(): Promise<void>;
}

type GlobalHandler = (error: unknown, isFatal?: boolean) => void;

export interface ErrorUtilsLike {
  getGlobalHandler(): GlobalHandler;
  setGlobalHandler(handler: GlobalHandler): void;
}

export interface HermesLike {
  enablePromiseRejectionTracker?(options: {
    allRejections: boolean;
    onUnhandled: (id: number, rejection: unknown) => void;
  }): void;
}

export interface ConsoleLike {
  error: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
}

/** What `expo-updates` exposes about the running update. */
export interface ExpoUpdatesLike {
  updateId: string | null;
  isEmbeddedLaunch: boolean;
  channel: string | null;
  runtimeVersion: string | null;
}

export type Level = 'fatal' | 'error' | 'warning' | 'info';

export interface CaptureContext {
  tags?: Record<string, string>;
  contexts?: Record<string, unknown>;
}

export interface Observability {
  captureException(error: unknown, ctx?: CaptureContext): void;
  captureMessage(message: string, level?: Level): void;
  addBreadcrumb(b: { category: string; message: string; data?: Record<string, unknown> }): void;
  setTag(key: string, value: string): void;
  setContext(name: string, value: Record<string, unknown>): void;
  flush(): Promise<void>;
}

function uuid(): string {
  const hex = '0123456789abcdef';
  let s = '';
  for (let i = 0; i < 36; i++) {
    if (i === 8 || i === 13 || i === 18 || i === 23) s += '-';
    else if (i === 14) s += '4';
    else if (i === 19) s += hex[8 + Math.floor(Math.random() * 4)];
    else s += hex[Math.floor(Math.random() * 16)];
  }
  return s;
}

function describe(error: unknown): { type: string; value: string; stack?: string } {
  if (error instanceof Error)
    return { type: error.name || 'Error', value: error.message, stack: error.stack };
  if (error && typeof error === 'object' && 'message' in error) {
    const e = error as { name?: unknown; message?: unknown; stack?: unknown };
    return {
      type: typeof e.name === 'string' ? e.name : 'Error',
      value: String(e.message),
      stack: typeof e.stack === 'string' ? e.stack : undefined,
    };
  }
  return {
    type: 'Error',
    value: typeof error === 'string' ? error : (JSON.stringify(error) ?? String(error)),
  };
}

function text(args: unknown[]): string {
  return args
    .map((a) =>
      typeof a === 'string'
        ? a
        : a instanceof Error
          ? a.message
          : (() => {
              try {
                return JSON.stringify(a);
              } catch {
                return String(a);
              }
            })(),
    )
    .join(' ')
    .slice(0, 500);
}

/**
 * Installs the global JS error handler (fatal errors go to disk synchronously, then the previous
 * handler runs — so `@ota/react-native`'s handler still runs whichever was installed first),
 * Hermes unhandled-rejection tracking, and console breadcrumbs. No native module: does nothing.
 */
export function createObservability(
  native: ObsNative | null | undefined,
  errorUtils: ErrorUtilsLike | undefined,
  hermes: HermesLike | undefined,
  con: ConsoleLike,
  expoUpdates?: ExpoUpdatesLike,
): Observability {
  const tags: Record<string, string> = {};
  const contexts: Record<string, unknown> = {};
  const bundleUpdateId = expoUpdates
    ? expoUpdates.isEmbeddedLaunch
      ? 'embedded'
      : expoUpdates.updateId
    : undefined;
  const safe = (fn: () => void) => {
    try {
      fn();
    } catch {
      // Reporting must never break the app.
    }
  };

  function errorEvent(
    error: unknown,
    level: Level,
    mechanism: 'js' | 'js_promise',
    handled: boolean,
    extra?: CaptureContext,
  ) {
    const d = describe(error);
    const event: Record<string, unknown> = {
      eventId: uuid(),
      type: 'error',
      timestamp: new Date().toISOString(),
      level,
      exception: { type: d.type, value: d.value, mechanism, handled },
      tags: { ...tags, ...extra?.tags },
      contexts: { ...contexts, ...extra?.contexts },
    };
    if (d.stack) event.jsStack = d.stack;
    if (bundleUpdateId !== undefined) event.bundle = { updateId: bundleUpdateId };
    return JSON.stringify(event);
  }

  if (native) {
    if (expoUpdates) {
      safe(() =>
        native.setIdentity(
          JSON.stringify({
            updateId: bundleUpdateId,
            runtimeVersion: expoUpdates.runtimeVersion,
            channel: expoUpdates.channel,
          }),
        ),
      );
    }
    if (errorUtils) {
      const previous = errorUtils.getGlobalHandler();
      errorUtils.setGlobalHandler((error, isFatal) => {
        safe(() => {
          if (isFatal) native.writeFatalSync(errorEvent(error, 'fatal', 'js', false));
          else native.captureEvent(errorEvent(error, 'error', 'js', false));
        });
        previous(error, isFatal);
      });
    }
    safe(() =>
      hermes?.enablePromiseRejectionTracker?.({
        allRejections: true,
        onUnhandled: (_id, rejection) =>
          safe(() => native.captureEvent(errorEvent(rejection, 'error', 'js_promise', false))),
      }),
    );
    for (const level of ['error', 'warn'] as const) {
      const original = con[level];
      con[level] = (...args: unknown[]) => {
        safe(() =>
          native.addBreadcrumb(
            JSON.stringify({
              timestamp: new Date().toISOString(),
              category: 'console',
              message: `${level}: ${text(args)}`,
            }),
          ),
        );
        original.apply(con, args);
      };
    }
  }

  return {
    captureException: (error, ctx) =>
      safe(() => native?.captureEvent(errorEvent(error, 'error', 'js', true, ctx))),
    captureMessage: (message, level = 'info') =>
      safe(() => {
        if (!native) return;
        const event: Record<string, unknown> = {
          eventId: uuid(),
          type: 'message',
          timestamp: new Date().toISOString(),
          level,
          message,
          tags: { ...tags },
          contexts: { ...contexts },
        };
        if (bundleUpdateId !== undefined) event.bundle = { updateId: bundleUpdateId };
        native.captureEvent(JSON.stringify(event));
      }),
    addBreadcrumb: (b) =>
      safe(() =>
        native?.addBreadcrumb(JSON.stringify({ timestamp: new Date().toISOString(), ...b })),
      ),
    setTag: (key, value) => {
      tags[key] = value;
    },
    setContext: (name, value) => {
      contexts[name] = value;
    },
    flush: async () => {
      if (native) await native.flush().catch(() => undefined);
    },
  };
}
