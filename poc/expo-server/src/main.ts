import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { buildApp } from './app.ts';

const port = Number(process.env.OTA_POC_PORT ?? 4100);
const baseUrl = process.env.OTA_POC_BASE_URL;
if (!baseUrl) {
  console.error('OTA_POC_BASE_URL is required, e.g. http://192.168.1.10:4100');
  process.exit(1);
}
const updatesDir = path.resolve(process.env.OTA_POC_UPDATES_DIR ?? 'updates');
const keyFile = path.resolve('keys/private-key.pem');
const privateKeyPem = existsSync(keyFile) ? readFileSync(keyFile, 'utf8') : undefined;

const app = buildApp({ updatesDir, baseUrl, privateKeyPem, logger: true });
await app.listen({ host: '0.0.0.0', port });
app.log.info({ updatesDir, signing: Boolean(privateKeyPem) }, 'POC expo server ready');
