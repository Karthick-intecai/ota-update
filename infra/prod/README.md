# Production stack

The whole platform as it runs in production, in one Docker Compose project (`ota-prod`): on the
Mac first (Phase 2.7a), then unchanged on the VM (7b). Separate from the dev compose
(`infra/docker-compose.yml`): its own volumes and network, and only two ports on `127.0.0.1`, so
both can run at once.

| Service              | What                                                                | Reached at (local)                   |
| -------------------- | ------------------------------------------------------------------- | ------------------------------------ |
| `caddy`              | Front door, routes by host name; serves the docs site               | `127.0.0.1:8080` (the only app port) |
| `server`             | API, device routes, release files, patch worker (`PATCH_WORKER=on`) | `http://api.ota.localhost:8080`      |
| `dashboard`          | Next.js standalone, built for the API URL                           | `http://app.ota.localhost:8080`      |
| `s3`                 | SeaweedFS (release files); presigned CLI uploads                    | `http://s3.ota.localhost:8080`       |
| docs                 | VitePress site from the repo's guides, inside the Caddy image       | `http://docs.ota.localhost:8080`     |
| `postgres`           | Postgres 17, database `ota_server`                                  | not published                        |
| `clickhouse`         | ClickHouse 26.12, crash and error events (30 days), 2 GB memory cap | not published                        |
| `mail`               | Mailpit, local only (profile `local-mail`, while `SMTP_URL` points at it) | UI/API `http://127.0.0.1:8026` |
| `cloudflared`        | Cloudflare Tunnel, VM only (profile `tunnel`, when `TUNNEL_TOKEN` is set) | no ports (outbound only)       |
| `db-init`, `s3-init` | One-shot: roles + migrations, then ClickHouse tables; bucket        | —                                    |

`app.` and `api.ota.localhost` are one site (`ota.localhost`), like `app.` and
`api.thedev.dpdns.org` will be, so the sign-in cookie works. `*.localhost` resolves to the Mac in
browsers, curl and Node.

## Commands

```bash
infra/prod/up.sh             # setup if needed, build, start, wait until healthy, print URLs
infra/prod/smoke.sh          # checks through Caddy by host name; exit 0 = healthy
infra/prod/down.sh           # stop (keeps data); down.sh -v also deletes the volumes
infra/prod/backup.sh         # pg_dump + release files → infra/prod/backups/<UTC>/ (keeps 7)
infra/prod/restore.sh <dir>  # restore a backup into empty volumes (refuses a stack with data; --force)
infra/prod/restore-test.sh   # seed → backup → restore into a throwaway stack → check → remove it
infra/prod/restore-safety-test.sh # old backup on a fresh machine, refusal over data, private files
infra/prod/check-images.sh   # images: non-root, no secrets in history, bsdiff, files present
infra/prod/emulator-proof.sh # the React Native device run (R0–R4) against this stack
docker compose -p ota-prod --env-file infra/prod/.env.prod -f infra/prod/compose.yml logs -f server
```

`up.sh` is safe to re-run: secrets are kept and `db-init` applies only new migrations.

## Settings and secrets

`setup.sh` (run by `up.sh`) copies `.env.prod.example` to `.env.prod` once and fills the empty
secrets with random values (database passwords, `OTA_SECRET_KEY`, the storage keys), then writes
`s3.json` (SeaweedFS's identity). Both files are git-ignored and never printed.

**Keep a copy of `.env.prod` somewhere safe, apart from the backups.** A restore needs the same
`OTA_SECRET_KEY`: it encrypts two-factor secrets.

`infra/prod/setup.sh --set NAME` asks for one value without showing it and stores it (only names
listed in `.env.prod.example`): use it for `TUNNEL_TOKEN`, `SMTP_URL` and the other provider
secrets on the VM, so they never appear in a command line or shell history.

Email goes to Mailpit while `SMTP_URL` is `smtp://mail:1025` (the default); any other `SMTP_URL`
sends real email and Mailpit isn't started. `MAIL_FROM` sets the sender (default
`OTA <no-reply@api.<domain>>`).

**Client addresses:** behind the Cloudflare Tunnel, Caddy takes the client from `CF-Connecting-IP`,
but only on requests from cloudflared's fixed address (`OTA_TUNNEL_IP`, default `172.31.250.10`);
from anywhere else the header is ignored. The API sees Caddy's decision in `X-Forwarded-For`.

Public URLs come from `OTA_DOMAIN`, `OTA_PUBLIC_SCHEME` and `OTA_PUBLIC_PORT_SUFFIX`. The dashboard
image has the API URL built in, so it is rebuilt when the domain changes.

## Key safe (OpenBao)

`openbao` keeps managed signing keys on disk (volume `openbao`, Raft storage) and is **sealed after
every start**. No host port; only the API reaches it.

- **First time:** `infra/prod/bao-init.sh`, at a terminal. It shows 3 unseal key shares and the
  root token once (never written anywhere). Store the shares offline (password manager, paper,
  ideally apart), then type `stored`. It unseals, mounts transit, creates the `ota-server` token
  (create/read/sign `app-*` keys only) and the `ota-backup` token (Raft snapshots only), writes both
  to `.env.prod`, revokes the root token and restarts the API.
- **After a restart** (VM reboot, deploy, `docker compose restart`): `infra/prod/unseal.sh` asks for
  2 of the 3 shares, hidden. Until then `/health/ready` answers 503 with
  `"failing":["key_safe"],"keySafe":"sealed"`, managed releases and new managed apps get 503
  `key_safe_unavailable` (never unsigned), and everything else keeps working: phones, sign-in,
  own-key releases. `up.sh` prints the key safe state.
- **Lose 2 of the 3 shares and every managed key is gone**: apps move to new keys with
  `ota recovery rotate` (recovery keys) or a store build.

## Crash events (ClickHouse)

Phones send crash and error reports to `api./i/v1/envelope` with the app's public ingest key; they
are stored in ClickHouse for 30 days. `clickhouse/memory.xml` caps it at 2 GB and turns off its
system log tables (they cost most of an idle server's CPU). `CLICKHOUSE_PASSWORD` comes from
`setup.sh` like the other secrets; run `setup.sh` once after updating to add it.

ClickHouse never takes OTA updates down. `db-init` tries to create the tables for about a minute
and then lets the stack start anyway; the server's container health check accepts `events` failing
(like a sealed key safe), and `/health/ready` reports it so the uptime check emails you. While it is
down, phones keep their reports and send them later. Crash events are not in the backups.

`smoke.sh` checks that the ingest route refuses an unknown key. To also send one test event, give it
an app's ingest key and app id (from the app page): `OTA_SMOKE_INGEST_KEY=oik_… OTA_SMOKE_APP_ID=app_…
infra/prod/smoke.sh` (`OTA_SMOKE_PLATFORM=ios` for an iOS-only app).

## Backups

`backup.sh` writes `db.dump` (`pg_dump -Fc`, recovery keys included), `files/` (the bucket,
copied with rclone), `openbao.snap` (an OpenBao Raft snapshot, still encrypted by OpenBao: useless
without 2 unseal shares) and `manifest.json` (time, sizes, migration level, row counts), readable
only by you (`backups/` is 700, files 600). Keeps the newest 7. It also renews the key safe tokens
(periodic, one year), so a daily backup keeps them alive.

With `OTA_OFFSITE_REMOTE=s3` (and the `OFFSITE_S3_*` settings) each backup is also copied to
S3-compatible storage (Backblaze B2, Cloudflare R2, ...), encrypted by rclone `crypt` with `OTA_BACKUP_PASSWORD` (contents and file names); copies older than
30 days are deleted there. Exit status 2 means the local backup is fine but something is missing (a
sealed key safe, so no snapshot; a failed off-site copy).

`restore.sh` is for empty volumes: a fresh machine (copy the old `.env.prod` in first) or a
throwaway stack. It builds the images, recreates `s3.json`, creates the roles and an empty
database, restores the dump, then runs the normal `db-init`, so a backup older than the code ends
at the code's migration level. It refuses a stack that already holds data unless you pass
`--force`.

A backup with `openbao.snap` restored into an empty `openbao` volume brings back the key safe
exactly as it was; it is sealed with the **original** shares, so run `unseal.sh` afterwards.

`restore-test.sh` proves the round trip on a throwaway stack (`api.ota-restore.localhost:8090`,
never with the tunnel, real email or the off-site copy) and deletes it afterwards, also on failure.
Without arguments it seeds a test account first: run that on the Mac only.
`restore-test.sh --latest` creates nothing and is safe on the VM: it restores the newest backup and
checks the row counts against its manifest and every release file; at a terminal it also asks for
2 unseal shares and checks the restored key safe holds the recorded managed key. `restore-safety-test.sh` covers an old
backup on a fresh machine, the refusal, and file permissions, on its own throwaway stack.

## What changes in 7b (the VM)

- `.env.prod`: `OTA_DOMAIN=thedev.dpdns.org`, `OTA_PUBLIC_SCHEME=https`, `OTA_PUBLIC_PORT_SUFFIX=`
  (empty); then `up.sh` (rebuilds the dashboard for the new API URL).
- Traffic: a Cloudflare Tunnel to Caddy (no open ports), or Caddy on 80/443 with its own
  certificates (`OTA_SITE_SCHEME=https`, remove `auto_https off`).
- Client IPs: behind Cloudflare, Caddy passes `CF-Connecting-IP` so rate limits see real clients
  (locally, Docker Desktop shows every client as its gateway; accepted).
- Real email: `SMTP_URL` to the provider instead of Mailpit.
- Backups: `backup.sh` from cron, plus an encrypted copy off the VM (S3-compatible storage). A restore test that
  needs no seed account (latest backup → throwaway stack), so it can run regularly on the VM.
- `smoke.sh`, `restore-test.sh` and `emulator-proof.sh` reach the stack as `*.ota.localhost`; on the
  VM they must connect to `127.0.0.1` with the real host names (`curl --connect-to`).
- An external uptime checker and status page on `https://api.<domain>/health/ready`.
- The emulator route (`http://localhost`) is local only.
