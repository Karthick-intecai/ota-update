import NativeOta from './NativeOta';
import { createOta, type ErrorUtilsLike } from './core';

export type { CurrentUpdate, Ota } from './core';

const errorUtils = (globalThis as { ErrorUtils?: ErrorUtilsLike }).ErrorUtils;
const ota = createOta(NativeOta, errorUtils);

export const { markHealthy, getCurrentUpdate, checkForUpdate, installCrashHandler, reportRendered } = ota;
