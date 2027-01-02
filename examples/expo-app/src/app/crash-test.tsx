// Phase 3.1 crash-test screen (@ota/observability). The device script launches the app with
// `otaAction=<id>`; the root layout runs it (useCrashTestAction). The native hooks work only in
// builds whose plugin options set "testHooks": true.
import { testHooks } from '@ota/observability';
import { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

export const CRASH_ACTIONS: Record<string, () => void> = {
  // An error thrown outside React (a timer callback) reaches the global handler as fatal.
  'crash-js': () =>
    setTimeout(() => {
      throw new Error('OTA crash test (JS)');
    }, 0),
  'reject-js': () => {
    Promise.reject(new Error('OTA crash test (promise)'));
  },
  'crash-native': () => testHooks.crashNative(),
  freeze: () => testHooks.freeze(45000),
};

/** Runs the launch's `otaAction`, if any, 1.5 s after the first render. */
export function useCrashTestAction() {
  useEffect(() => {
    const action = testHooks.action();
    const run = action ? CRASH_ACTIONS[action] : undefined;
    if (!run) return;
    const t = setTimeout(run, 1500);
    return () => clearTimeout(t);
  }, []);
}

export default function CrashTestScreen() {
  return (
    <View style={styles.container}>
      {Object.keys(CRASH_ACTIONS).map((id) => (
        <Pressable key={id} testID={id} onPress={CRASH_ACTIONS[id]} style={styles.button}>
          <Text style={styles.label}>{id}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  button: { backgroundColor: '#eee', borderRadius: 6, paddingHorizontal: 16, paddingVertical: 10 },
  label: { color: '#000', fontSize: 16 },
});
