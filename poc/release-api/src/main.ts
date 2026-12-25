import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { Db } from './db.ts';
import { Blobs } from './storage.ts';

const repo = (p: string) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));
const readIf = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8') : undefined);

const config = loadConfig(process.env);
config.expoPrivateKeyPem = readIf(process.env.OTA_EXPO_PRIVATE_KEY_FILE ?? repo('poc/expo-server/keys/private-key.pem'));
config.nativePrivateKeyPem = readIf(process.env.OTA_NATIVE_PRIVATE_KEY_FILE ?? repo('poc/rn-server/keys/private-key.pem'));

const db = await Db.connect(config.databaseUrl);
const app = buildApp({ db, blobs: new Blobs(config.s3), config });
await app.listen({ host: '0.0.0.0', port: config.port });
console.log(
  `POC 4 release-api on :${config.port} (public ${config.publicBaseUrl}; expo signing ${config.expoPrivateKeyPem ? 'on' : 'off'}, native signing ${config.nativePrivateKeyPem ? 'on' : 'off'})`,
);
