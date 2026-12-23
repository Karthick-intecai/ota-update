import { existsSync, readFileSync } from 'node:fs';
import { buildApp } from './app.ts';

const port = Number(process.env.OTA_POC_PORT ?? 4200);
const updatesDir = process.env.OTA_POC_UPDATES_DIR ?? './updates';
const keyFile = new URL('../keys/private-key.pem', import.meta.url);
if (!existsSync(keyFile)) throw new Error('keys/private-key.pem missing: run scripts/gen-keys.sh');

const app = buildApp({ updatesDir, privateKeyPem: readFileSync(keyFile, 'utf8'), logger: true });
await app.listen({ host: '0.0.0.0', port });
