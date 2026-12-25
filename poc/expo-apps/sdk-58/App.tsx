import { StatusBar } from 'expo-status-bar';
import * as Updates from 'expo-updates';
import { Image, StyleSheet, Text, View } from 'react-native';

// Changed for each published update during the POC 1 experiments.
const LABEL = 'embedded';

export default function App() {
  return (
    <View style={styles.container}>
      <Text style={styles.text}>BUNDLE: {LABEL}</Text>
      {/* POC 4: a non-bundle asset, replaced in each release so the client must download it. */}
      <Image source={require('./assets/poc4-badge.png')} style={{ width: 32, height: 32 }} />
      <Text style={styles.text}>UPDATE: {Updates.updateId ?? 'none'}</Text>
      <Text style={styles.text}>EMBEDDED: {String(Updates.isEmbeddedLaunch)}</Text>
      <StatusBar style="auto" />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', gap: 8 },
  text: { fontSize: 16 },
});
