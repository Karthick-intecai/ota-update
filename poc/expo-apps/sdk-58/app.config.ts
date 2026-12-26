import type { ExpoConfig } from 'expo/config';

// POC 1 (throwaway). OTA_POC_HOST is the Mac's LAN IP: `ipconfig getifaddr en0`.
const host = process.env.OTA_POC_HOST;
if (!host) throw new Error('Set OTA_POC_HOST to the POC server host (e.g. $(ipconfig getifaddr en0))');

const config: ExpoConfig = {
  name: 'OTA POC SDK 58',
  slug: 'ota-poc-sdk58',
  version: '1.0.0',
  orientation: 'portrait',
  icon: './assets/icon.png',
  userInterfaceStyle: 'light',
  runtimeVersion: 'poc-1',
  updates: {
    // POC 4 points the same app at the release-api's Expo facade; POC 1's server stays the default.
    url: process.env.OTA_POC_UPDATE_URL ?? `http://${host}:4100/api/manifest`,
    enabled: true,
    checkAutomatically: 'ON_LOAD',
    fallbackToCacheTimeout: 0,
    // Phase 2.4's device run signs with the certificate `ota keys init` made.
    codeSigningCertificate: process.env.OTA_POC_CERT ?? '../../expo-server/keys/certificate.pem',
    codeSigningMetadata: { keyid: 'main', alg: 'rsa-v1_5-sha256' },
  },
  ios: {
    bundleIdentifier: 'dev.ota.poc.sdk58',
    // POC only: the server is plain HTTP on the local network.
    infoPlist: { NSAppTransportSecurity: { NSAllowsArbitraryLoads: true } },
  },
  android: { package: 'dev.ota.poc.sdk58' },
  plugins: [['expo-build-properties', { android: { usesCleartextTraffic: true } }]],
};

export default config;
