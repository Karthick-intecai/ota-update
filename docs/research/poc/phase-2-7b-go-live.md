# Phase 2.7b: go live on the VM — results

Date: 2026-12-29. Design: `docs/superpowers/specs/2026-12-29-phase-2-7b-go-live-design.md`.
Plan: `docs/superpowers/plans/2026-12-29-phase-2-7b-go-live.md`.

## What runs where

- **VM:** Instabox (free tier, about 8 hours a day), Debian 13, 4 cores, 8 GB RAM, a 16 GB system
  disk and a 20 GB `/data` disk. No public IP: SSH goes through Instabox's gateway
  (`ssh.instabox.sh:2222`), web traffic through a Cloudflare Tunnel. Docker's data, containerd's image
  store, the repo (`/data/ota`, linked at `/opt/ota`) and the backups live on `/data`.
- **Names:** `app.`, `api.`, `s3.`, `docs.thedev.dpdns.org`, four routes on one tunnel (`ota`), each
  to `http://caddy:80`. Cloudflare serves HTTPS; nothing on the VM listens publicly.
- **Key safe:** OpenBao 2.7.4, Raft storage, 3 unseal shares (threshold 2) held offline by the owner,
  root token revoked after setup, a scoped API token and a snapshot-only backup token (both periodic,
  renewed by every unseal, `up.sh` and backup).
- **Email:** Brevo SMTP on port 2525, sender `OTA <karthick@intecai.in>` (a verified Brevo sender).
- **Backups:** cron tries hourly and runs when due (the VM is off part of every day): a backup a
  day (database, release files, OpenBao snapshot; 7 kept on the VM), a restore test a week. Off-site copies are built and tested (rclone crypt to any
  S3-compatible storage) but not switched on yet: no storage account.
- **Monitoring:** UptimeRobot on `https://api.thedev.dpdns.org/health/ready` every 5 minutes; the
  route reports `not_ready` while OpenBao is sealed, so the morning restart alerts until unsealed.

## Proof

| Check | Result |
|---|---|
| Smoke on the VM (inside and public) | all ✓: api ready, dashboard, docs, storage, only 127.0.0.1 ports |
| Real client address | only from the tunnel's fixed IP; a forged `CF-Connecting-IP` from elsewhere is ignored |
| OpenBao restart | sealed → managed releases 503 `key_safe_unavailable`, never unsigned; `unseal.sh` → same keys |
| Restore test `--latest` (Mac) | row counts and all 26 release files match; with shares, the restored safe holds the recorded managed key |
| First VM backup (`backup.sh --if-due`) | database, 42 release files, OpenBao snapshot, manifest (3 users, 2 apps, 1 release, 2 managed keys); a second run skips it (not due) |
| Restore test `--latest` **on the VM** | counts and all 42 release files match in 77 s; throwaway stack removed (0 containers, 0 volumes); live API 200 throughout. Key safe check skipped (no terminal) |
| VM restart | the VM is paused every night and started each morning: the stack comes back on its own, OpenBao sealed until `unseal.sh` |
| Monitoring | UptimeRobot monitor created, **Up**, 5-minute checks, email alerts (owner's screenshot, 2026-12-29) |
| Off-site copy (local folder remote) | no readable names or contents; readable with the password |
| Email | Brevo accepts and delivers; sign-up verification arrives |
| **Live update, Expo** (release APK on an Android 17 emulator) | `ota release --deploy production` → 42 files, signed by OpenBao → device verifies the signature, downloads 42/42, shows the new text on the next start |
| **Live rollback** | `ota rollback` → the device returns to the embedded build |

## Found on the way (all fixed, with tests where code changed)

1. **Expo "no update" was rejected.** The bodiless 204 lacked `expo-protocol-version: 1`, so
   expo-updates logged "Invalid update response" on every launch before the first release.
2. **Docker 29 keeps images in containerd's root**, not Docker's data-root: 6.2 GB landed on the
   16 GB system disk. Provisioning now moves both to `/data`.
3. **The VM provider blocks outgoing mail ports** 25, 465 and 587 (Gmail unreachable); 2525 is open.
   Resend refuses the free `dpdns.org` domain. Brevo on 2525 works.
4. **Settings mistakes:** a sender name without quotes broke the env file (read as shell); an app
   password pasted with spaces; a sender without `@` crash-looped the API for about 2 minutes on a
   deploy. `setup.sh --set` now trims, strips spaces from `SMTP_URL`, quotes display names and
   refuses a sender without `@`; `up.sh` refuses both before restarting anything.
5. **Restored OpenBao kept the throwaway seal configuration** until restarted; `restore.sh` restarts it.
6. **The restore test would have started a second tunnel connector** serving live traffic; it now
   strips the tunnel, real email and off-site settings from its throwaway stack.
7. **Backups never ran on the VM:** the 03:00 job fell in the hours the free VM is off, and the key
   safe tokens (renewed only by it) would have expired after a year. Both jobs now run hourly when
   due, and every unseal and `up.sh` renews the tokens.
8. **bao-init.sh** would have written a failed token as empty and still revoked root; it now
   checks both tokens first, and `--tokens` finishes a run that stopped there.
9. **`setup.sh --set`** stored `$ & '` and similar bare in a file read as shell; it refuses them,
   and generates the backup password itself.
10. CLI: `ota -v` prints the version; the build marks `dist/index.js` executable, so a linked `ota`
   runs.

## Not proven yet

- An UptimeRobot alert actually arriving (the monitor has only been Up).
- Sign-up with 2FA from a phone against the live server (done locally in build A).
- The restore test's key safe check on the VM (needs the shares at a terminal: run
  `infra/prod/restore-test.sh --latest` by hand there).
- An outside port scan: the VM has no public IP; only the tunnel and the provider's SSH gateway
  reach it, and smoke checks that only 127.0.0.1 ports are published.

## Not done / next

- Off-site backups: create a Backblaze B2 (or R2) bucket, then `OTA_OFFSITE_REMOTE=s3` and the
  `OFFSITE_S3_*` settings.
- Authenticate `intecai.in` in Brevo (DKIM, DMARC) for inbox placement, or move to a real domain.
- The free VM runs about 8 hours a day: an always-on VM before real users.
- iOS simulator and the bare React Native app against the live server (after merge).
- `ota init` should warn when `expo-updates` is missing.
