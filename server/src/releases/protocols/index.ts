import { expoUpdatesV1 } from './expo-updates-v1';
import { nativeV1 } from './native-v1';
import type { ProtocolChecker } from './types';

/** The protocol follows the app's framework (spec §6.1). */
export function checkerFor(framework: 'expo' | 'react-native'): ProtocolChecker {
  return framework === 'expo' ? expoUpdatesV1 : nativeV1;
}

export type {
  DraftFacts,
  DraftFile,
  Mismatch,
  Protocol,
  ProtocolChecker,
  SigningAlgorithm,
} from './types';
