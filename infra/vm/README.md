# The VM

The production stack (`infra/prod`) runs on one Ubuntu VM at `thedev.dpdns.org`, reached only
through a Cloudflare Tunnel: the VM accepts SSH and nothing else.

## Once

1. **SSH access:** a sudo user on the VM that your SSH key gets into, and `~/.config/ota/vm.env` on
   the Mac: `OTA_VM_HOST=`, `OTA_VM_USER=`, `OTA_VM_PORT=` (and `OTA_VM_KEY=` for a key file other
   than your default). Instabox: host `ssh.instabox.sh`, port `2222`, the `ibssh_…` user.
2. **Provision:** `ssh -p <port> <user>@<host> 'sudo bash -s' < infra/vm/provision.sh`
   (Docker, Docker's data and the repo on `/data` when there is such a disk, SSH keys only,
   security updates, swap, log limits, cron jobs; a firewall only with `OTA_FIREWALL=1`, which a
   VM without a public address doesn't need). Log out and in again.
3. **Settings** (on the VM, in `/opt/ota`): `infra/prod/setup.sh`, then set the domain values in
   `infra/prod/.env.prod` (`OTA_DOMAIN=thedev.dpdns.org`, `OTA_PUBLIC_SCHEME=https`,
   `OTA_PUBLIC_PORT_SUFFIX=` empty, `MAIL_FROM="OTA <no-reply@thedev.dpdns.org>"` (quoted: the scripts read this file as shell),
   `OTA_OFFSITE_REMOTE=s3`, `OFFSITE_S3_ENDPOINT`, `OFFSITE_S3_BUCKET`) and the secrets with hidden
   prompts: `infra/prod/setup.sh --set TUNNEL_TOKEN`, `--set SMTP_URL`,
   `--set OFFSITE_S3_ACCESS_KEY_ID`, `--set OFFSITE_S3_SECRET_ACCESS_KEY`, `--set OTA_BACKUP_PASSWORD`.
4. **Start:** `infra/prod/up.sh`, then `infra/prod/bao-init.sh` (store the 3 shares offline), then
   `infra/prod/smoke.sh`.
5. **Keep offline:** the 3 unseal shares and a copy of `infra/prod/.env.prod` (it holds
   `OTA_SECRET_KEY` and `OTA_BACKUP_PASSWORD`, which a restore needs).

## Every deploy

`infra/vm/deploy.sh <branch|tag|commit>` from the Mac (sent over SSH; it needn't be on GitHub). It rebuilds and
restarts the stack and runs the smoke checks. If OpenBao was restarted, `up.sh` says
`key safe SEALED`: SSH in and run `infra/prod/unseal.sh`.

## After a VM reboot

Everything starts by itself; only the key safe is sealed (the uptime check alerts). SSH in and run
`infra/prod/unseal.sh`.

## Logs and jobs

- Both jobs are tried every hour and run only when due, because the VM may be off at any fixed
  hour (`--if-due`; see `infra/vm/crontab`).
- Backups: one a day → `/var/log/ota-backup.log` (local copy in `infra/prod/backups/`, 7 kept;
  encrypted copy in the off-site storage, 30 days). One taken while the key safe was sealed has no
  key safe snapshot and is redone after `unseal.sh`.
- Restore test: one a week → `/var/log/ota-restore-test.log` (without the key safe check;
  run `infra/prod/restore-test.sh --latest` by hand now and then to include it).
- Key safe tokens are renewed by every `unseal.sh`, `up.sh` and backup (they last a year).
- Stack logs: `docker compose -p ota-prod logs -f server` (in `/opt/ota/infra/prod`).
