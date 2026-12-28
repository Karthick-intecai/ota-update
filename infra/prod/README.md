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
| `mail`               | Mailpit (until a real email sender in 7b)                           | UI/API `http://127.0.0.1:8026`       |
| `db-init`, `s3-init` | One-shot: roles + migrations; bucket                                | —                                    |

`app.` and `api.ota.localhost` are one site (`ota.localhost`), like `app.` and
`api.thedev.dpdns.org` will be, so the sign-in cookie works. `*.localhost` resolves to the Mac in
browsers, curl and Node.

## Commands

```bash
infra/prod/up.sh             # setup if needed, build, start, wait until healthy, print URLs
infra/prod/smoke.sh          # checks through Caddy by host name; exit 0 = healthy
infra/prod/down.sh           # stop (keeps data); down.sh -v also deletes the volumes
infra/prod/backup.sh         # pg_dump + release files → infra/prod/backups/<UTC>/ (keeps 7)
infra/prod/restore.sh <dir>  # restore a backup into a stack with empty volumes
infra/prod/restore-test.sh   # seed → backup → restore into a throwaway stack → check → remove it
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

Public URLs come from `OTA_DOMAIN`, `OTA_PUBLIC_SCHEME` and `OTA_PUBLIC_PORT_SUFFIX`. The dashboard
image has the API URL built in, so it is rebuilt when the domain changes.

## Backups

`backup.sh` writes `db.dump` (`pg_dump -Fc`), `files/` (the bucket, copied with rclone) and
`manifest.json` (time, sizes, file count, migration level). `restore.sh` brings up storage and
Postgres, runs `db-init`, restores the dump over it (`pg_restore --clean`), copies the files back,
then starts the rest. `restore-test.sh` proves the round trip on a throwaway stack
(`api.ota-restore.localhost:8090`) and deletes it afterwards.

## What changes in 7b (the VM)

- `.env.prod`: `OTA_DOMAIN=thedev.dpdns.org`, `OTA_PUBLIC_SCHEME=https`, `OTA_PUBLIC_PORT_SUFFIX=`
  (empty); then `up.sh` (rebuilds the dashboard for the new API URL).
- Traffic: a Cloudflare Tunnel to Caddy (no open ports), or Caddy on 80/443 with its own
  certificates (`OTA_SITE_SCHEME=https`, remove `auto_https off`).
- Client IPs: behind Cloudflare, Caddy passes `CF-Connecting-IP` so rate limits see real clients
  (locally, Docker Desktop shows every client as its gateway; accepted).
- Real email: `SMTP_URL` to the provider instead of Mailpit.
- Backups: `backup.sh` from cron, plus a copy off the VM (Cloudflare R2); restore-test monthly.
- An external uptime checker and status page on `https://api.<domain>/health/ready`.
- The emulator route (`http://localhost`) is local only.
