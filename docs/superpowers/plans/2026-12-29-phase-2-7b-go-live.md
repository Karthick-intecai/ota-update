# Phase 2.7b: go live on the VM — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run the 7a production stack on the Instabox VM at `thedev.dpdns.org`, with a Cloudflare
Tunnel, persistent OpenBao, real email, off-site backups and uptime monitoring.

**Architecture:** Same `infra/prod` compose project, plus `cloudflared` and a non-dev OpenBao;
VM provisioning and deploy scripts in `infra/vm/`. Tasks 1–3 are built and proven on the Mac;
tasks 4–5 run against the VM once the owner has done the outside setup.

**Tech Stack:** Docker Compose, Caddy, cloudflared, OpenBao (Raft), rclone (crypt → R2), Resend
SMTP, UptimeRobot, bash, vitest (server readiness).

**Spec:** `docs/superpowers/specs/2026-12-29-phase-2-7b-go-live-design.md`

## Global Constraints

- Host names: `app.`, `api.`, `s3.`, `docs.` + `OTA_DOMAIN`; on the VM `OTA_DOMAIN=thedev.dpdns.org`,
  `OTA_PUBLIC_SCHEME=https`, `OTA_PUBLIC_PORT_SUFFIX=` (empty), `OTA_SITE_SCHEME=http`.
- OpenBao: 3 unseal key shares, threshold 2; transit; API token limited to `transit/keys/app-*`
  (create, read, update) and `transit/sign/app-*` (update); root token revoked after init.
- Backups: 7 on the VM; 30 days off-site; daily 03:00 UTC; restore test Sundays 04:00 UTC.
- Secrets never in git, logs, command lines, this chat, or plain-text backups. Scripts never echo
  a secret, except `bao-init.sh` printing unseal shares and root token once, to the terminal.
- The local stack (`ota.localhost:8080`, Mailpit) keeps working unchanged on the Mac.
- No inbound VM ports except SSH.

## Review Focus

1. OpenBao restarted while the API runs: releases on managed apps get 503 (never unsigned), and
   work again after `unseal.sh` with the same key.
2. A backup restored on a fresh stack: the key safe unseals with the original shares and signs with
   the original managed key (public key unchanged).
3. Client IP behind tunnel + Caddy: rate limits key on `CF-Connecting-IP`, and a request that
   reaches Caddy without coming through cloudflared can't spoof it.
4. `setup.sh` re-run on the VM never overwrites an existing secret, including `OTA_KEY_SAFE_TOKEN`.
5. `restore-test.sh --latest` on the live VM touches no live volume, port or data, and removes its
   throwaway stack even when a check fails.

---

### Task 1: Tunnel, proxy trust, sender address, host-name checks

**Files:** `infra/prod/compose.yml`, `infra/prod/caddy/Caddyfile`, `infra/prod/.env.prod.example`,
`infra/prod/setup.sh`, `infra/prod/smoke.sh`, `infra/prod/lib.sh`, `server/src/config.ts`,
`server/src/main.ts`, `server/test/config.test.ts`, `infra/prod/README.md`.

- [ ] Failing server test: `MAIL_FROM` unset → sender `OTA <no-reply@<api host>>`; set → used verbatim; invalid (no `@`) → config error.
- [ ] Implement `mailFrom` in config and use it in `main.ts`; test passes.
- [ ] `cloudflared` service under profile `tunnel` (`cloudflare/cloudflared`, pinned tag, `tunnel run`, `TUNNEL_TOKEN` from env, no ports, `restart: unless-stopped`).
- [ ] Caddy: global `servers { trusted_proxies static private_ranges; client_ip_headers CF-Connecting-IP }`; `OTA_TRUST_PROXY` for the server set to the compose network range.
- [ ] Mailpit moved to profile `local-mail`; `up.sh` enables it when `SMTP_URL` points at `mail`.
- [ ] `.env.prod.example`: `TUNNEL_TOKEN=`, `MAIL_FROM=`, `SMTP_URL=smtp://mail:1025`, `OTA_SITE_SCHEME=http`, comments for VM values. `setup.sh --set NAME` reads a value with hidden input and writes it (refuses names not in the example).
- [ ] `smoke.sh`: when `OTA_PUBLIC_SCHEME=https`, check each host name both at `127.0.0.1:${OTA_HTTP_PORT}` (`--connect-to`) and publicly; print which failed.
- [ ] Check locally: `infra/prod/up.sh && infra/prod/smoke.sh` → exit 0; Mailpit still receives sign-up mail; `server` tests pass.
- [ ] Commit `feat(infra): tunnel service, proxy trust and sender address for the VM`.

### Task 2: OpenBao in production mode

**Files:** `infra/prod/compose.yml`, `infra/prod/openbao/config.hcl`, `infra/prod/bao-init.sh`,
`infra/prod/unseal.sh`, `infra/prod/up.sh`, `infra/prod/smoke.sh`, `server/src/health/*`,
`server/test/health.test.ts`, `infra/prod/README.md`, `server/README.md`.

- [ ] Failing server tests: `/health/ready` with key safe configured and sealed (`/v1/sys/health` 503 sealed) → 503 with `keySafe: "sealed"`; down → `keySafe: "down"`; unsealed → 200 `keySafe: "ok"`; no key safe configured → not reported, readiness unchanged.
- [ ] Implement the key safe probe (2 s timeout, no token needed); tests pass.
- [ ] `openbao` service: Raft storage on volume `ota-prod-openbao`, listener `0.0.0.0:8200` on the compose network only, `cluster_addr`/`api_addr` set, `disable_mlock = true`, healthcheck that treats sealed as running.
- [ ] `bao-init.sh`: refuses if initialized; `operator init -key-shares=3 -key-threshold=2`; prints shares + root token once with a "store these offline now" banner and waits for "yes"; unseals with 2 shares; enables transit; writes policy `ota-server`; creates a periodic token (`-period=768h`, policy only, `-orphan`) and writes `OTA_KEY_SAFE_TOKEN` to `.env.prod` without printing it; revokes root; restarts `server`.
- [ ] `unseal.sh`: hidden input for 2 shares; exits 0 when unsealed.
- [ ] `up.sh`: starts OpenBao; if uninitialized, tells you to run `bao-init.sh`; if sealed, tells you to run `unseal.sh`; never blocks forever.
- [ ] Local proof (written to the task log): init → create an app (managed key) → release → `docker compose restart openbao` → release gets 503 → `unseal.sh` → release succeeds, app key's public key unchanged; root token no longer works; API token can't `read` `sys/` or export a key.
- [ ] Commit `feat(infra): OpenBao with persistent storage, unseal and a scoped token`.

### Task 3: Backups with OpenBao, off-site copy, seed-free restore test

**Files:** `infra/prod/backup.sh`, `infra/prod/restore.sh`, `infra/prod/restore-test.sh`,
`infra/prod/.env.prod.example`, `infra/prod/README.md`.

- [ ] `backup.sh`: add `bao operator raft snapshot save` → `openbao.snap` (600) with a second periodic token `ota-backup` (policy: read `sys/storage/raft/snapshot` only; the API token can't snapshot), created by `bao-init.sh` and stored as `OTA_BAO_BACKUP_TOKEN`; manifest gains `openbao: true` and `recoveryKeys`/`managedKeys` counts.
- [ ] Off-site: when `OTA_OFFSITE_REMOTE` is set, rclone config generated in a temp dir from `.env.prod` (`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ENDPOINT`, `R2_BUCKET`, `OTA_BACKUP_PASSWORD` obscured for `crypt`), `rclone copy` the backup, delete off-site backups older than 30 days; failure exits non-zero after the local backup is kept.
- [ ] `restore.sh`: restores `openbao.snap` into the new stack's OpenBao (`-force`), then prints "run unseal.sh".
- [ ] `restore-test.sh --latest`: newest backup → throwaway project `ota-restore` on ports 8090/8027 with its own volumes; the weekly cron run skips the key-safe sign check (no unseal shares on the VM) and says so; a manual run asks for 2 shares (hidden) and includes it; checks counts against the manifest, one release file's sha256, and (when unsealed) a transit sign with a managed key verifies against the stored public key; `trap` removes the throwaway stack on any exit; never references `ota-prod` volumes.
- [ ] Local proof: seed via the existing test, `backup.sh`, `restore-test.sh --latest` passes; with a fake R2 (`rclone` local remote in a temp dir) the encrypted copy has no readable file names or contents.
- [ ] Commit `feat(infra): back up OpenBao, encrypted off-site copies, seed-free restore test`.

### Task 4: VM provisioning and deploy (needs the VM)

**Files:** `infra/vm/provision.sh`, `infra/vm/deploy.sh`, `infra/vm/crontab`, `infra/vm/README.md`.

- [ ] `provision.sh` (idempotent, run with sudo over SSH): Docker Engine + compose plugin from Docker's apt repo; deploy user in `docker` group; `PasswordAuthentication no`, `PermitRootLogin no`; ufw default deny incoming, allow the SSH port; unattended-upgrades; 4 GB swap if none; Docker `log-opts` max-size 10m × 3; clone the repo to `/opt/ota`; install `crontab` (backup 03:00 UTC, restore test Sun 04:00 UTC, logs in `/var/log/ota-*.log`, logrotate).
- [ ] `deploy.sh <ref>` (Mac): reads `OTA_VM_HOST`, `OTA_VM_USER`, `OTA_VM_PORT` from `~/.config/ota/vm.env`; refuses a ref not on origin; ssh with `~/.ssh/ota_vm_ed25519`: `git fetch && git checkout --detach <ref> && infra/prod/up.sh && infra/prod/smoke.sh`; prints the deployed commit.
- [ ] Run `provision.sh` on the VM; check: `docker version`, `ufw status`, `sshd -T | grep -E 'passwordauthentication|permitrootlogin'`, `swapon --show`, `crontab -l`.
- [ ] Commit `feat(infra): VM provisioning and deploy scripts`.

### Task 5: Go live (needs the outside setup)

**Files:** `infra/prod/README.md`, `docs/ROADMAP.md`, `docs/research/poc/phase-2-7b-go-live.md`.

- [ ] On the VM: `setup.sh`, then `setup.sh --set TUNNEL_TOKEN`, `--set SMTP_URL`, `--set R2_…`, `--set OTA_BACKUP_PASSWORD`; set domain values; `up.sh`; `bao-init.sh` (owner stores shares); `smoke.sh` exit 0 locally and publicly.
- [ ] Acceptance from the spec, each recorded in the write-up with output: sign-up + real verification email + 2FA from a phone network; CLI init/release/deploy against `https://api.thedev.dpdns.org`; emulator RN demo installs the update from the real domain; OpenBao restart → sealed → unseal → same key signs; VM reboot comes back; backup + R2 copy + `restore-test.sh --latest`; outside port scan shows only SSH; UptimeRobot alert on a stopped server.
- [ ] Docs: prod README "Running on the VM" (deploy, unseal, restore, rotate the tunnel/email/R2 secrets), roadmap status line, write-up.
- [ ] Commit `docs: 7b go-live on thedev.dpdns.org`.
