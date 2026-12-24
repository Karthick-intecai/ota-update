import { generateKeyPairSync, verify, type KeyObject } from 'node:crypto';
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURE_UPDATES = fileURLToPath(new URL('./fixtures/updates', import.meta.url));
export const ID1 = '11111111-1111-4111-8111-111111111111';
export const ID2 = '22222222-2222-4222-8222-222222222222';

export function testKeys(): { privateKeyPem: string; publicKey: KeyObject } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), publicKey };
}

/** A writable copy of the fixture updates dir, so tests can set state.json. */
export function tempUpdates(state?: Record<string, unknown>): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'rn-server-'));
  cpSync(FIXTURE_UPDATES, dir, { recursive: true });
  if (state) writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state));
  return dir;
}

export function verifies(payloadB64: string, sigB64: string, publicKey: KeyObject): boolean {
  return verify(null, Buffer.from(payloadB64, 'base64'), publicKey, Buffer.from(sigB64, 'base64'));
}
