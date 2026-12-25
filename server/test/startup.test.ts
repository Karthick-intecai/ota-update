import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { testEnv } from './helpers/env';

/** Runs the server entry point (`src/main.ts`) as `pnpm dev` would, and waits for it to exit. */
function runServer(env: NodeJS.ProcessEnv): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      ['-r', '@swc-node/register', 'src/main.ts'],
      { cwd: join(__dirname, '..'), env: { ...env, OTA_SERVER_PORT: '0' }, timeout: 30_000 },
      (_err, _stdout, stderr) => resolve({ code: child.exitCode, stderr }),
    );
  });
}

test('the server refuses to start as a role that owns the tables (ota_owner)', async () => {
  const env = testEnv();
  const { code, stderr } = await runServer({ ...env, DATABASE_URL: env.DATABASE_OWNER_URL });
  expect(code).toBe(1);
  expect(stderr).toContain('Unsafe database role "ota_owner"');
}, 30_000);

test('the server refuses to start without OTA_SECRET_KEY', async () => {
  const { code, stderr } = await runServer({ ...testEnv(), OTA_SECRET_KEY: '' });
  expect(code).toBe(1);
  expect(stderr).toContain('OTA_SECRET_KEY');
}, 30_000);
