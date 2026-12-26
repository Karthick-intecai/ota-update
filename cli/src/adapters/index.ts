import type { Framework } from '../core/config.js';
import { expoAdapter } from './expo.js';
import { reactNativeAdapter } from './react-native.js';
import type { FrameworkAdapter } from './types.js';

export type * from './types.js';

export const adapters: Record<Framework, FrameworkAdapter> = {
  expo: expoAdapter,
  'react-native': reactNativeAdapter,
};

/** Expo first: every Expo app also depends on react-native. */
export async function detectFramework(dir: string): Promise<Framework | null> {
  if (await expoAdapter.detect(dir)) return 'expo';
  if (await reactNativeAdapter.detect(dir)) return 'react-native';
  return null;
}
