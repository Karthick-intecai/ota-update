# Phase 2.7a Local Production Stack Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run the OTA platform as a production Docker Compose stack on the Mac (Caddy, API, dashboard, Postgres, SeaweedFS, Mailpit, docs), with backups, a restore test and proofs, identical to how it will run on the VM in 7b.

**Architecture:** Two production images (server, dashboard) plus a Caddy image carrying the docs site; one compose project `ota-prod` routing `app.` / `api.` / `s3.` / `docs.` `ota.localhost:8080` by host; a one-shot `db-init` creates roles and migrates. Small server changes: secure cookies follow https, a public S3 endpoint for presigned uploads, a readiness route, and a parameterised role setup.

**Tech Stack:** Docker Compose, Caddy 2, Node 26 slim, pnpm deploy, Next.js standalone, Postgres 17, SeaweedFS 4.59, Mailpit, VitePress, bash.

**Spec:** `docs/superpowers/specs/2026-12-27-phase-2-7a-prod-stack-design.md` (§9 holds the settled answers; it wins over §7 where they differ).

## Global Constraints

- Local domain `ota.localhost`; sites `app.`, `api.`, `s3.`, `docs.ota.localhost`, Caddy on `127.0.0.1:8080`; catch-all `http://localhost:8080` → API (emulator).
- Compose project `ota-prod`; own volumes; publishes only `127.0.0.1:8080` and `127.0.0.1:8026` (Mailpit). Restore test: project `ota-restore`, domain `ota-restore.localhost`, port 8090.
- Network subnet pinned `172.31.250.0/24`; `OTA_TRUST_PROXY=172.31.250.0/24`.
- No secret in git, an image layer, `docker history`, or script output. `infra/prod/.env.prod`, `infra/prod/s3.json`, `infra/prod/backups/` are git-ignored.
- Images run as a non-root user; scripts are bash and must run on Linux unchanged (no macOS-only flags).
- The dev compose (`infra/docker-compose.yml`) and dev workflow keep working unchanged (`db:setup`, `pnpm dev`, all tests).
- Backups keep the newest 7.
- Do not run prettier on `server/drizzle/`.

## Review Focus

1. A stack started twice (`up.sh` re-run) → `db-init` is idempotent, passwords unchanged, server keeps working (Task 3 test + Task 6 step).
2. `setup.sh` re-run → existing secrets are kept, never printed (Task 6 step).
3. Storage down → `/health/ready` answers 503 naming `storage` quickly instead of hanging (Task 2 test).
4. Presigned upload URL host = `S3_PUBLIC_ENDPOINT` and still accepted by SeaweedFS behind Caddy (Task 1 test + Task 7 CLI release).
5. Restore into an empty stack → a release published before the backup downloads with the same sha256 (Task 8 test).

---

### Task 1: Secure cookies follow https; public S3 endpoint for presigning

**Files:**
- Modify: `server/src/config.ts`, `server/src/storage/blob-store.ts`
- Test: `server/test/config.test.ts` (extend), `server/test/blob-store-presign.test.ts` (new)

**Interfaces:**
- Produces: `Config.s3.publicEndpoint: string` (defaults to `endpoint`); `secureCookies = publicUrl.protocol === 'https:'`.

- [ ] **Step 1: Failing tests:** `loadConfig` with `OTA_PUBLIC_URL=http://api.ota.localhost:8080` → `secureCookies === false`; `https://api.thedev.dpdns.org` → `true`; `http://localhost:4000` → `false`. `S3_PUBLIC_ENDPOINT` unset → `publicEndpoint === S3_ENDPOINT`; set → used. `BlobStore.presignPut` returns a URL whose origin is the public endpoint while `exists/put/get` still use `S3_ENDPOINT` (construct with two endpoints, check the URL; no network).
- [ ] **Step 2:** `cd server && npx vitest run test/config.test.ts test/blob-store-presign.test.ts` → FAIL.
- [ ] **Step 3:** Implement: optional `S3_PUBLIC_ENDPOINT` (URL); a second S3 client used only by the presigner.
- [ ] **Step 4:** Same → PASS; `npx vitest run test/auth*.test.ts test/releases*.test.ts` stay green.
- [ ] **Step 5:** Commit `feat(server): secure cookies follow https; public S3 endpoint for presigned uploads`.

### Task 2: Readiness route

**Files:**
- Modify: `server/src/health/health.controller.ts` (or a new `ready.controller.ts` in the same module)
- Test: `server/test/health-ready.test.ts`

**Interfaces:**
- Produces: `GET /health/ready` (public) → 200 `{ status: 'ready' }` | 503 `{ status: 'not_ready', failing: ['database'|'storage', …] }`; each check times out after 2 s.

- [ ] **Step 1: Failing tests:** healthy test app → 200; a store whose bucket check throws → 503 with `failing: ['storage']`; a store that never answers → 503 within 3 s; the database down (pool pointed at a closed port) → `failing` contains `database`. No error text beyond the names.
- [ ] **Step 2:** `npx vitest run test/health-ready.test.ts` → FAIL.
- [ ] **Step 3:** Implement (`select 1` on the app pool; `HeadBucket` via the store; `Promise.race` timeouts).
- [ ] **Step 4:** → PASS; OpenAPI test updated if it lists routes.
- [ ] **Step 5:** Commit `feat(server): readiness route`.

### Task 3: Parameterised role setup and `db-init` entry

**Files:**
- Modify: `server/src/db/setup-roles.ts`
- Create: `server/src/db/init.ts`
- Test: `server/test/db-init.test.ts`

**Interfaces:**
- Produces: `setupRoles(opts: { superuserUrl: string; database: string; withTestDatabase: boolean; ownerPassword: string; appPassword: string }): Promise<void>`; `init.ts` main reads `POSTGRES_SUPERUSER_URL`, `OTA_OWNER_PASSWORD`, `OTA_APP_PASSWORD`, `DATABASE_OWNER_URL`, runs `setupRoles({ database: 'ota_server', withTestDatabase: false })` then `runMigrations`.

- [ ] **Step 1: Failing tests** (dev compose Postgres, the dev role passwords from env so dev keeps working): `setupRoles` on a fresh database name `ota_init_check` creates it owned by `ota_owner`, `ota_app` can connect and is not superuser / no BYPASSRLS; running it twice changes nothing and doesn't throw; `withTestDatabase: false` creates no `_test` database. Drop `ota_init_check` after.
- [ ] **Step 2:** `npx vitest run test/db-init.test.ts` → FAIL.
- [ ] **Step 3:** Refactor; dev `db:setup` calls `setupRoles` with today's values (both databases). `init.ts` connects to the `postgres` maintenance database.
- [ ] **Step 4:** → PASS; `pnpm --filter @ota/server db:setup` still exits 0; `npx vitest run test/db-guard.test.ts` green.
- [ ] **Step 5:** Commit `feat(server): parameterised role setup and db-init entry`.

### Task 4: Production images

**Files:**
- Create: `server/Dockerfile`, `dashboard/Dockerfile`, `.dockerignore`
- Modify: `dashboard/next.config.*` (`output: 'standalone'`, `outputFileTracingRoot` = repo root)

- [ ] **Step 1:** Write a check script `infra/prod/check-images.sh` that fails unless, for each image: user isn't root (`docker run --rm --entrypoint id <img> -u` ≠ 0); `docker history --no-trunc` contains none of `OTA_SECRET_KEY|PASSWORD|S3_SECRET`; server image has `bsdiff` and `dist/db/init.js`, `drizzle/`; dashboard image has `server.js`. Run it → FAIL (no images).
- [ ] **Step 2:** Write the Dockerfiles (multi-stage, pnpm from `packageManager` via corepack, frozen lockfile; server: `pnpm deploy --filter @ota/server --prod`, `apt-get install bsdiff`; dashboard: build arg `NEXT_PUBLIC_OTA_API_URL`). `.dockerignore`: `**/node_modules`, `**/.next`, `**/dist` (rebuilt inside), `.env*`, `**/*.pem`, `infra/.env`, `infra/prod/.env.prod`, `infra/prod/s3.json`, `infra/prod/backups`, `.superpowers`, `docs/research`, `examples/*/android`, `examples/*/ios`, `poc`, `**/test-results`.
- [ ] **Step 3:** `docker build -f server/Dockerfile -t ota-server:local .` and the dashboard with `--build-arg NEXT_PUBLIC_OTA_API_URL=http://api.ota.localhost:8080` → both succeed; `bash infra/prod/check-images.sh` → PASS; record sizes. `pnpm --filter @ota/dashboard build` and its tests still pass.
- [ ] **Step 4:** Commit `feat: production images for server and dashboard`.

### Task 5: Docs site in a Caddy image

**Files:**
- Create: `docs-site/` (VitePress: `package.json`, `.vitepress/config.mts`, `index.md` "Getting started", pages that include the four guides), `infra/prod/caddy/Dockerfile`, `infra/prod/caddy/Caddyfile`

- [ ] **Step 1:** `pnpm --filter @ota/docs-site build` → FAIL (package missing).
- [ ] **Step 2:** Create the site; pages pull `cli/README.md`, `sdk/react-native/README.md`, `server/README.md` (Expo section), `dashboard/README.md` with VitePress includes. Caddy image: a node stage builds the site, final `caddy:2` with the built folder at `/srv/docs` and the Caddyfile (sites from Global Constraints; `docs.{$OTA_DOMAIN}` file_server; `s3.` keeps Host).
- [ ] **Step 3:** Build succeeds; `docker build -f infra/prod/caddy/Dockerfile -t ota-caddy:local .` succeeds; `caddy validate` inside the image passes.
- [ ] **Step 4:** Commit `feat: docs site and Caddy image`.

### Task 6: The stack and its scripts

**Files:**
- Create: `infra/prod/compose.yml`, `infra/prod/.env.prod.example`, `infra/prod/s3.json.template`, `infra/prod/setup.sh`, `infra/prod/up.sh`, `infra/prod/down.sh`, `infra/prod/.gitignore`

- [ ] **Step 1:** Write `infra/prod/smoke.sh` (run after `up.sh`): `curl -fsS -H` via real host names: `http://api.ota.localhost:8080/health/ready` → `ready`; `http://app.ota.localhost:8080/sign-in` → 200 HTML; `http://docs.ota.localhost:8080/` → 200; `http://s3.ota.localhost:8080/` reaches SeaweedFS (any S3 XML answer); `http://localhost:8080/health` → API; no host port other than 8080/8026 open by `ota-prod` (`docker compose port` / `docker ps`). Run → FAIL.
- [ ] **Step 2:** Implement compose (services per spec §7.2/§9; healthchecks; `db-init` and `s3-init` one-shots, `server` depends on both completing; subnet pinned; URLs derived from `OTA_DOMAIN`/`OTA_PUBLIC_SCHEME`/`OTA_PUBLIC_PORT`; `S3_PUBLIC_ENDPOINT=…//s3.${OTA_DOMAIN}…`), `setup.sh` (create `.env.prod` from the example once, fill missing secrets with `openssl rand`, write `s3.json` from the template; never echo values), `up.sh` (setup, build, `docker compose --env-file .env.prod -p ota-prod up -d --wait`, print URLs), `down.sh` (keeps volumes).
- [ ] **Step 3:** `bash infra/prod/up.sh` → healthy; `bash infra/prod/smoke.sh` → PASS. Re-run `up.sh` → still healthy, `.env.prod` checksum unchanged (Review Focus 1, 2). Dev compose still up and `pnpm --filter @ota/server test` unaffected (spot-run `test/health.test.ts`).
- [ ] **Step 4:** Commit `feat: production compose stack and scripts`.

### Task 7: Playwright against the production stack

**Files:**
- Modify: `dashboard/playwright.config.ts`, `dashboard/e2e/dashboard.spec.ts`

- [ ] **Step 1:** Make URLs env-driven (`OTA_E2E_DASHBOARD_URL`, `OTA_E2E_API_URL`, `OTA_E2E_MAILPIT_URL`, defaults = today's :3100/:4400/:8025) and skip `webServer` when `OTA_E2E_EXTERNAL=1`.
- [ ] **Step 2:** Default run (own servers) still passes: `cd dashboard && npx playwright test`.
- [ ] **Step 3:** Against prod: `OTA_E2E_EXTERNAL=1 OTA_E2E_DASHBOARD_URL=http://app.ota.localhost:8080 OTA_E2E_API_URL=http://api.ota.localhost:8080 OTA_E2E_MAILPIT_URL=http://127.0.0.1:8026 npx playwright test` → PASS (this exercises the CLI's presigned uploads through `s3.ota.localhost`, Review Focus 4). Screenshots to `docs/research/poc/phase-2-7a-prod-stack/playwright/`.
- [ ] **Step 4:** Commit `test: dashboard e2e against the production stack`.

### Task 8: Backups, restore and the restore test

**Files:**
- Create: `infra/prod/backup.sh`, `infra/prod/restore.sh`, `infra/prod/restore-test.sh`, `infra/prod/seed.ts` (sign-up via API + Mailpit, org/project/app, one `ota release` of the CLI's RN fixture; prints release id and launch sha256)

- [ ] **Step 1:** Write `restore-test.sh` per spec §9.10 (seed → backup → `ota-restore` stack on 8090 → restore → check sha256 of `GET http://api.ota-restore.localhost:8090/v1/assets/<app>/<sha>` and a sign-in → tear down). Run → FAIL (no backup/restore yet).
- [ ] **Step 2:** `backup.sh`: `pg_dump -Fc` in the postgres container; bucket copy with a pinned `rclone` container on the stack network into `backups/<UTC>/files/`; `manifest.json` (time, dump size, file count, migration level from `drizzle.__drizzle_migrations`); prune to newest 7. `restore.sh <dir> [project]`: `pg_restore --clean --if-exists` as superuser, re-run `db-init`, copy files back.
- [ ] **Step 3:** `bash infra/prod/restore-test.sh` → PASS; run `backup.sh` 8 times → 7 folders remain. Evidence log to `docs/research/poc/phase-2-7a-prod-stack/restore-test.log`.
- [ ] **Step 4:** Commit `feat: backups, restore and a restore test`.

### Task 9: Emulator proof

**Files:**
- Create: `infra/prod/emulator-proof.sh`

- [ ] **Step 1:** Script: set `OTA_DELIVERY_URL=http://localhost:8080` for the run (compose override env), `adb reverse tcp:8080 tcp:8080`, seed a user/app via `seed.ts`, `ota init`/`keys init`, build the RN demo app with `OTA_SERVER_URL=http://localhost:8080` and the app id/public key (as `poc/rn-e2e/run.sh` does, without the replay proxy), install, then: R0 embedded → `ota release --deploy production` → R1 installed (`OTA_LAUNCH id=` log) → rollback from the API (as the dashboard does) → embedded again. Evidence to `docs/research/poc/phase-2-7a-prod-stack/emulator/`.
- [ ] **Step 2:** Boot the emulator, run → R0/R1/rollback all PASS.
- [ ] **Step 3:** Commit `test: React Native emulator run against the production stack`.

### Task 10: Docs, write-up, full check

**Files:**
- Create: `infra/prod/README.md`, `docs/research/poc/phase-2-7a-prod-stack.md`
- Modify: `docs/ROADMAP.md` (2.6 merged in PR #11; 2.7a status), `infra/README.md` (pointer to prod)

- [ ] **Step 1:** README: what runs, settings, `up/down/smoke/backup/restore/restore-test`, coexistence with dev, what changes in 7b (domain, https, tunnel, real SMTP, R2 backups, cron, `CF-Connecting-IP`). Write-up with image sizes, the evidence and deviations.
- [ ] **Step 2:** `pnpm lint && pnpm typecheck && npx turbo run test build --force` → exit 0.
- [ ] **Step 3:** Commit `docs: Phase 2.7a production stack`.
