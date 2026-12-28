# Local infrastructure

This is the **dev** stack (services only; you run the server and dashboard with `pnpm dev`). The production stack, with the server, dashboard, Caddy, backups and the docs site in containers, is in [`prod/`](prod/README.md).

One command starts everything the platform needs locally. No cloud accounts required.

```bash
pnpm infra:up      # start and wait until healthy
pnpm infra:check   # exit 0 only if all services are healthy (exit 2 = Docker not running)
pnpm infra:down    # stop (data kept in named volumes; add -v to wipe)
```

| Service | Image | Host port (default) | Local credentials |
|---|---|---|---|
| PostgreSQL | `postgres:17` | 5432 (`OTA_PG_PORT`) | superuser `ota` / `ota`, db `ota` (POCs); the server uses db `ota_server` as roles `ota_owner` / `ota_app` (see below) |
| Valkey | `valkey/valkey:8` (AOF, `noeviction` for BullMQ) | 6379 (`OTA_VALKEY_PORT`) | none |
| S3 (SeaweedFS) | `chrislusf/seaweedfs` | 8333 (`OTA_S3_PORT`) | access `otaadmin` / secret `otaadmin123`, bucket `ota-artifacts` |
| ClickHouse | `clickhouse/clickhouse-server` | 8123 (`OTA_CH_HTTP_PORT`) | `ota` / `ota`, db `ota` |
| Mail (Mailpit) | `axllent/mailpit` | SMTP 1025 (`OTA_MAIL_SMTP_PORT`), UI 8025 (`OTA_MAIL_UI_PORT`) | none |

**Server database:** `bash scripts/setup-env.sh` creates `infra/.env` (role passwords, a generated `OTA_SECRET_KEY`, and `DATABASE_URL` / `DATABASE_OWNER_URL`). Then `pnpm --filter @ota/server db:setup` creates the roles and the databases `ota_server` (for `pnpm dev`) and `ota_server_test` (for the server tests, which empty it), both owned by `ota_owner`, and `pnpm --filter @ota/server db:migrate` applies the migrations to `ota_server` (the tests migrate `ota_server_test` themselves). They are separate from `ota` because the POC 4 tables there (`apps`, `releases`, ...) would clash with the server schema.

**Postgres you don't run as superuser (managed or hosted):** `db:setup` runs as the compose superuser, and besides the roles and databases it runs `GRANT SET ON PARAMETER ota.org_id TO ota_owner` (in `server/src/db/setup-roles.ts`). The migrations need that grant: the SECURITY DEFINER functions in `server/drizzle/0002_definer_functions.sql` declare `SET ota.org_id = ''`, and Postgres 15+ only lets a non-superuser pin a custom setting in a function definition with it. Where `db:setup` can't run as superuser, an admin role must run that grant once, after creating the roles and before `db:migrate`. Without it `db:migrate` fails with `42501 permission denied to set parameter "ota.org_id"`.

**Port already in use?** Copy `.env.example` to `.env` (git-ignored) and change the port. Compose reads `infra/.env` automatically.

**Why SeaweedFS and not MinIO?** MinIO no longer publishes images on Docker Hub or Quay. SeaweedFS (Apache-2.0) speaks the S3 API, and our code only uses the plain S3 API, so production can use Cloudflare R2, AWS S3 or any other S3-compatible store with a config change.

These credentials are for local development only. Never reuse them anywhere else.
