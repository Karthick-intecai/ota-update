/**
 * Phase 3.1 crash-test buttons (@ota/observability). The device script launches the app with
 * `otaAction=<id>` and the matching action runs once the screen is up. The native hooks work only
 * in builds with the test-hooks flag (-PotaObsTestHooks=true / OTA_OBS_TEST_HOOKS=true).
 *
 * @format
 */

import { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { testHooks } from '@ota/observability';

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

export function CrashTest() {
  useCrashTestAction();
  return (
    <View style={styles.row}>
      {Object.keys(CRASH_ACTIONS).map(id => (
        <Pressable
          key={id}
          testID={id}
          onPress={CRASH_ACTIONS[id]}
          style={styles.button}
        >
          <Text style={styles.label}>{id}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    marginTop: 24,
  },
  button: {
    backgroundColor: '#eee',
    borderRadius: 6,
    margin: 4,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  label: { color: '#000', fontSize: 14 },
});
