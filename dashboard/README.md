# Dashboard

The OTA web dashboard: Next.js (App Router) talking to the server's `/v1` API with the session
cookie. Pages:

- `/o/<org>`: projects; `/o/<org>/p/<project>`: apps
- `/o/<org>/p/<project>/a/<app>`: deployments panel (rollout slider + Apply, Pause/Resume,
  Rollback, Deploy) and releases with the update funnel numbers
- `…/a/<app>/r/<release id>`: release facts, funnel, deployments and files
- `…/a/<app>/settings`: app id, setup values, signing keys
- `/o/<org>/p/<project>/settings`: CI tokens (create, shown once; revoke)
- `/o/<org>/settings/team`: members and roles, invitations, transfer of ownership

## Run it

```sh
docker compose -f infra/docker-compose.yml up -d --wait postgres s3 mail
pnpm --filter @ota/server db:migrate
pnpm --filter @ota/server dev          # API on :4000
pnpm --filter @ota/dashboard dev       # dashboard on :3000
```

`NEXT_PUBLIC_OTA_API_URL` points the dashboard at another API (default `http://localhost:4000`).
The server's `OTA_DASHBOARD_URL` must match the dashboard's address (CORS and email links).
Hosted, the two must share one site (for example `app.<domain>` and `api.<domain>`) so the
session cookie is sent.

## Tests

- `pnpm --filter @ota/dashboard test`: component tests (Vitest, jsdom, the API mocked).
- End-to-end (local only, not in CI): `pnpm --filter @ota/cli build`, then
  `cd dashboard && npx playwright test`. It starts its own server on :4400 and dashboard on :3100
  against the local infra, signs up a throwaway user, drives the `ota` CLI, and saves screenshots
  to `docs/research/poc/phase-2-6-dashboard-e2e/`.
