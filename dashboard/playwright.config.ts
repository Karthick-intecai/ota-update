import { defineConfig } from '@playwright/test';

/**
 * The Phase 2.6 end-to-end run (local only, not in CI). It starts its own server on :4400 and
 * dashboard on :3100 against the local infra (Postgres, SeaweedFS, Mailpit), so a server you
 * already run on :4000 is left alone. `pnpm --filter @ota/server db:migrate` and
 * `pnpm --filter @ota/cli build` first.
 */
export const API = process.env.OTA_E2E_API_URL ?? 'http://localhost:4400';
export const DASHBOARD = process.env.OTA_E2E_DASHBOARD_URL ?? 'http://localhost:3100';
export const MAILPIT = process.env.OTA_E2E_MAILPIT_URL ?? 'http://localhost:8025';
/** Screenshots go to `docs/research/poc/<this>`. */
export const EVIDENCE_DIR = process.env.OTA_E2E_EVIDENCE ?? 'phase-2-6-dashboard-e2e';
/**
 * OTA_E2E_EXTERNAL=1: run against an already running stack (the Phase 2.7a production stack:
 * OTA_E2E_DASHBOARD_URL=http://app.ota.localhost:8080, OTA_E2E_API_URL=http://api.ota.localhost:8080,
 * OTA_E2E_MAILPIT_URL=http://127.0.0.1:8026) and start no servers.
 */
const external = process.env.OTA_E2E_EXTERNAL === '1';

export default defineConfig({
  testDir: 'e2e',
  timeout: 300_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: 'list',
  use: { baseURL: DASHBOARD, viewport: { width: 1280, height: 900 } },
  webServer: external
    ? []
    : [
        {
          command: 'node --env-file-if-exists=../infra/.env -r @swc-node/register src/main.ts',
          cwd: '../server',
          url: `${API}/health`,
          env: {
            OTA_SERVER_PORT: '4400',
            OTA_PUBLIC_URL: API,
            OTA_DASHBOARD_URL: DASHBOARD,
            PATCH_WORKER: 'off',
          },
          reuseExistingServer: false,
          timeout: 120_000,
        },
        {
          command: 'npx next dev -p 3100',
          url: DASHBOARD,
          env: { NEXT_PUBLIC_OTA_API_URL: API },
          reuseExistingServer: false,
          timeout: 180_000,
        },
      ],
});
