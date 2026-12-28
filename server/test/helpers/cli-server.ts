/**
 * The real server for the CLI's tests (cli/test/helpers/server.ts starts this as a child
 * process). Its own database, `ota_cli_test`, recreated on each start, so CLI tests never share
 * rows with the server's suite when turbo runs both at once. Prints `READY <url>` when listening.
 */
import { Client } from 'pg';
import { loadConfig } from '../../src/config';
import { runMigrations } from '../../src/db/migrate';
import { composeSuperuserUrl, setupRoles } from '../../src/db/setup-roles';
import { createApp } from '../../src/main';
import { keySafeEnv, testEnv } from './env';

// CLI_TEST_DATABASE / CLI_TEST_KEY_SAFE: the second server, for managed-signing tests.
const DATABASE = process.env.CLI_TEST_DATABASE ?? 'ota_cli_test';

async function main(): Promise<void> {
  const base = testEnv();
  const env: NodeJS.ProcessEnv = {
    ...base,
    ...(process.env.CLI_TEST_KEY_SAFE === '1' && keySafeEnv()),
    DATABASE_URL: base.DATABASE_URL!.replace(/\/[^/]+$/, `/${DATABASE}`),
    DATABASE_OWNER_URL: base.DATABASE_OWNER_URL!.replace(/\/[^/]+$/, `/${DATABASE}`),
  };
  const superuser = composeSuperuserUrl(env);
  const admin = new Client({ connectionString: superuser });
  await admin.connect();
  await admin.query(`drop database if exists ${DATABASE} with (force)`);
  await admin.end();
  await setupRoles(
    superuser,
    { ownerPassword: env.OTA_OWNER_PASSWORD!, appPassword: env.OTA_APP_PASSWORD! },
    [DATABASE],
  );
  await runMigrations(env.DATABASE_OWNER_URL!);

  const port = Number(process.env.CLI_TEST_PORT);
  const url = `http://localhost:${port}`;
  // Test helpers send a random X-Forwarded-For per call, so the per-IP sign-in and login-code
  // limits don't trip across a whole run; the CLI's own requests use the socket address.
  const config = loadConfig({ ...env, OTA_PUBLIC_URL: url, OTA_TRUST_PROXY: 'loopback' });
  const app = await createApp(config, { patchWorker: false });
  await app.listen(port, 'localhost');
  // The owner URL lets CLI test helpers mark a new user's email verified (local test creds only,
  // read from this pipe by cli/test/helpers/server.ts, never printed).
  process.stdout.write(`READY ${url} ${env.DATABASE_OWNER_URL}\n`);
  const stop = () => void app.close().then(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.exit(1);
});
