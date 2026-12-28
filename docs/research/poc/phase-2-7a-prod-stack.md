# Phase 2.7a: local production stack — results

Date: 2026-12-28. Design: `docs/superpowers/specs/2026-12-27-phase-2-7a-prod-stack-design.md`.
Operating guide: `infra/prod/README.md`.

## What runs

One compose project (`ota-prod`) on the Mac: Caddy (front door + docs site), the API server
(patch worker on), the dashboard (Next.js standalone), Postgres 17, SeaweedFS, Mailpit, and two
one-shots (`db-init`: roles + migrations; `s3-init`: bucket). Only `127.0.0.1:8080` (Caddy) and
`127.0.0.1:8026` (Mailpit UI) are published. Sites: `app.`, `api.`, `s3.`, `docs.ota.localhost:8080`;
`http://localhost:8080` → API for the emulator.

Server changes for this: secure cookies follow https (not "host isn't localhost"); an optional
`S3_PUBLIC_ENDPOINT` for presigned upload links; `GET /health/ready` (database + storage, each
capped at 2 s, 503 naming the failing one); `node dist/db/init.js` for the one-shot database init.

## Evidence

| Check | Result |
|---|---|
| Images (`check-images.sh`): non-root, no secrets in `docker history`, `bsdiff`, files, modules load | ✓ — server 533 MB, dashboard 410 MB |
| Stack smoke (`smoke.sh`): API ready, dashboard, docs, storage, emulator route, only 8080/8026 published | ✓ |
| `up.sh` re-run ×3: healthy, `.env.prod` / `s3.json` unchanged, no secret printed | ✓ (found and fixed: `s3-init` failed when the bucket existed) |
| Dashboard browser run (Phase 2.6 Playwright spec) against the stack: sign-up, CLI login + 2 releases through `s3.ota.localhost`, deploy, 20 simulated phones, rollout/pause/resume/rollback, invite, CI token | ✓ `playwright/` |
| Restore test: seed → backup → restore into `ota-restore` (8090, empty volumes) → release file sha256 matches, user signs in → torn down | ✓ `restore-test.log` |
| Backup retention: 8 backups → 7 kept | ✓ |
| React Native device run (Phase 2.5 rows R0–R4) on the Android emulator against the stack: embedded → release installs → rollback → newer release → replayed old release refused | ✓ 5/5 `emulator/android/results.csv` |

## Deviations and notes

- **Emulator path (local only):** the emulator reaches Caddy through `adb reverse tcp:8080`, and for
  that run the server's file URLs use `http://localhost:8080` (`OTA_DELIVERY_URL`). On the VM
  devices use `https://api.<domain>` directly.
- **Client IPs:** on Docker Desktop, Caddy sees every client as the Docker gateway, so per-address
  rate limits share one bucket locally. 7b: map `CF-Connecting-IP` behind Cloudflare.
- **Server image size:** the shared workspace lockfile resolves better-auth's optional peers
  (Next, React, Vitest...) for the server too; the image deletes them (1149 → 533 MB) and a check
  loads `dist/main` and `dist/db/init` in the image to prove nothing needed was removed.
- **Restores need the same `.env.prod`** (`OTA_SECRET_KEY` encrypts two-factor secrets): keep it
  apart from the backups.
- **The dashboard image is per domain** (the API URL is built in): 7b rebuilds it.
