// Expo config plugin: `["@ota/observability", { "ingestKey": "oik_..." }]` in app.json.
// Adds the ingest key next to the dev.ota.* / OTA* keys `ota init` writes, and leaves those alone.
const path = require('node:path');
const { createRequire } = require('node:module');

/** @param {any} manifest @param {string} key */
function withIngestKeyAndroid(manifest, key) {
  const app = manifest.manifest.application[0];
  const meta = (app['meta-data'] ?? []).filter((m) => m.$['android:name'] !== 'dev.ota.ingestKey');
  meta.push({ $: { 'android:name': 'dev.ota.ingestKey', 'android:value': key } });
  app['meta-data'] = meta;
  return manifest;
}

/** @param {Record<string, unknown>} plist @param {string} key */
function withIngestKeyIos(plist, key) {
  return { ...plist, OTAIngestKey: key };
}

/** expo/config-plugins from the app (this package may be linked from elsewhere). */
function configPlugins() {
  try {
    return require('expo/config-plugins');
  } catch {
    return createRequire(path.join(process.cwd(), 'package.json'))('expo/config-plugins');
  }
}

/** @param {any} config @param {{ ingestKey?: string }} [props] */
function withOtaObservability(config, props = {}) {
  const key = props.ingestKey;
  if (!key)
    throw new Error(
      '@ota/observability: set { "ingestKey": "oik_..." } in the plugin options (ota init writes it)',
    );
  const { withAndroidManifest, withInfoPlist } = configPlugins();
  config = withAndroidManifest(config, (c) => {
    c.modResults = withIngestKeyAndroid(c.modResults, key);
    return c;
  });
  return withInfoPlist(config, (c) => {
    c.modResults = withIngestKeyIos(c.modResults, key);
    return c;
  });
}

module.exports = withOtaObservability;
module.exports.withIngestKeyAndroid = withIngestKeyAndroid;
module.exports.withIngestKeyIos = withIngestKeyIos;
