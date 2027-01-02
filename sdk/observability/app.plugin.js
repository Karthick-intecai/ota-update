// Expo config plugin: `["@ota/observability", { "ingestKey": "oik_...", "appId": "app_...", "serverUrl": "https://..." }]`
// in app.json (`ota init` writes it).
// Adds the ingest key next to the dev.ota.* / OTA* keys `ota init` writes, and leaves those alone.
const path = require('node:path');
const { createRequire } = require('node:module');

/** @typedef {{ ingestKey: string, appId?: string, serverUrl?: string, testHooks?: boolean }} Props */

/** @param {string | Props} p @returns {Props} */
const propsOf = (p) => (typeof p === 'string' ? { ingestKey: p } : p);

/**
 * The ingest key always; the app id and server only when `ota init` / the OTA engine haven't set
 * them (dev.ota.* is left alone); the crash-test hooks flag only when asked (example apps).
 * @param {any} manifest @param {string | Props} input
 */
function withIngestKeyAndroid(manifest, input) {
  const p = propsOf(input);
  const app = manifest.manifest.application[0];
  const meta = (app['meta-data'] ?? []).filter((m) => m.$['android:name'] !== 'dev.ota.ingestKey');
  const has = (name) => meta.some((m) => m.$['android:name'] === name);
  const add = (name, value) => meta.push({ $: { 'android:name': name, 'android:value': value } });
  if (p.appId && !has('dev.ota.appId')) add('dev.ota.appId', p.appId);
  if (p.serverUrl && !has('dev.ota.serverUrl')) add('dev.ota.serverUrl', p.serverUrl);
  add('dev.ota.ingestKey', p.ingestKey);
  if (p.testHooks && !has('dev.ota.obsTestHooks')) add('dev.ota.obsTestHooks', 'true');
  app['meta-data'] = meta;
  return manifest;
}

/** @param {Record<string, unknown>} plist @param {string | Props} input */
function withIngestKeyIos(plist, input) {
  const p = propsOf(input);
  const out = { ...plist };
  if (p.appId && out.OTAAppId === undefined) out.OTAAppId = p.appId;
  if (p.serverUrl && out.OTAServerURL === undefined) out.OTAServerURL = p.serverUrl;
  out.OTAIngestKey = p.ingestKey;
  if (p.testHooks) out.OTAObsTestHooks = 'true';
  return out;
}

/** expo/config-plugins from the app (this package may be linked from elsewhere). */
function configPlugins() {
  try {
    return require('expo/config-plugins');
  } catch {
    return createRequire(path.join(process.cwd(), 'package.json'))('expo/config-plugins');
  }
}

/** @param {any} config @param {string | Partial<Props>} [input] */
function withOtaObservability(config, input = {}) {
  const props = propsOf(/** @type {string | Props} */ (input));
  if (!props.ingestKey)
    throw new Error(
      '@ota/observability: set { "ingestKey": "oik_..." } in the plugin options (ota init writes it)',
    );
  const { withAndroidManifest, withInfoPlist } = configPlugins();
  config = withAndroidManifest(config, (c) => {
    c.modResults = withIngestKeyAndroid(c.modResults, props);
    return c;
  });
  return withInfoPlist(config, (c) => {
    c.modResults = withIngestKeyIos(c.modResults, props);
    return c;
  });
}

module.exports = withOtaObservability;
module.exports.withIngestKeyAndroid = withIngestKeyAndroid;
module.exports.withIngestKeyIos = withIngestKeyIos;
