/**
 * POC 2 demo screen: shows which bundle is running so the harness can tell updates apart.
 *
 * @format
 */

import { useEffect } from 'react';
import { Image, StatusBar, StyleSheet, Text, View } from 'react-native';
import { getCurrentUpdate, markHealthy, reportRendered } from '@ota/react-native';
import { CRASH, LABEL, LOGO } from './src/otaLabel';
import { CrashTest } from './src/CrashTest';

if (CRASH) {
  // A deliberately broken update: throws while the bundle loads.
  throw new Error(`POC 2 crash update (${LABEL})`);
}

const logos = {
  a: require('./src/assets/logo-a.png'),
  b: require('./src/assets/logo-b.png'),
};

function App() {
  const update = getCurrentUpdate();

  useEffect(() => {
    reportRendered();
    // The first screen is up: this update works. The engine's 10 s timer stays as the backup signal.
    markHealthy();
  }, []);

  return (
    <View style={styles.container}>
      <StatusBar barStyle="dark-content" />
      <View style={styles.container}>
        <Text style={styles.text} testID="ota-bundle">
          BUNDLE: {LABEL}
        </Text>
        <Text style={styles.text} testID="ota-update">
          UPDATE: {update.id ?? 'embedded'}
        </Text>
        <Image source={logos[LOGO]} style={styles.logo} testID="ota-logo" />
        <CrashTest />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff' },
  text: { fontSize: 18, marginBottom: 12, color: '#000' },
  logo: { width: 120, height: 120 },
});

export default App;
