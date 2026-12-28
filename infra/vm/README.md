# The VM

The production stack (`infra/prod`) runs on one Ubuntu VM at `thedev.dpdns.org`, reached only
through a Cloudflare Tunnel: the VM accepts SSH and nothing else.

## Once

1. **SSH access:** add `~/.ssh/ota_vm_ed25519.pub` (on the Mac) to `~/.ssh/authorized_keys` of a
   sudo user on the VM, and write `~/.config/ota/vm.env` on the Mac:
   `OTA_VM_HOST=<ip>`, `OTA_VM_USER=<user>`, `OTA_VM_PORT=<ssh port>`.
2. **Provision:** `ssh -i ~/.ssh/ota_vm_ed25519 -p <port> <user>@<ip> 'sudo bash -s' < infra/vm/provision.sh`
   (Docker, SSH keys only, firewall SSH-only, security updates, swap, log limits, repo at
   `/opt/ota`, cron jobs). Log out and in again.
3. **Settings** (on the VM, in `/opt/ota`): `infra/prod/setup.sh`, then set the domain values in
   `infra/prod/.env.prod` (`OTA_DOMAIN=thedev.dpdns.org`, `OTA_PUBLIC_SCHEME=https`,
   `OTA_PUBLIC_PORT_SUFFIX=` empty, `MAIL_FROM=OTA <no-reply@thedev.dpdns.org>`,
   `OTA_OFFSITE_REMOTE=r2`, `R2_ENDPOINT`, `R2_BUCKET`) and the secrets with hidden prompts:
   `infra/prod/setup.sh --set TUNNEL_TOKEN`, `--set SMTP_URL`, `--set R2_ACCESS_KEY_ID`,
   `--set R2_SECRET_ACCESS_KEY`, `--set OTA_BACKUP_PASSWORD`.
4. **Start:** `infra/prod/up.sh`, then `infra/prod/bao-init.sh` (store the 3 shares offline), then
   `infra/prod/smoke.sh`.
5. **Keep offline:** the 3 unseal shares and a copy of `infra/prod/.env.prod` (it holds
   `OTA_SECRET_KEY` and `OTA_BACKUP_PASSWORD`, which a restore needs).

## Every deploy

`infra/vm/deploy.sh <branch|tag|commit>` from the Mac (the ref must be on GitHub). It rebuilds and
restarts the stack and runs the smoke checks. If OpenBao was restarted, `up.sh` says
`key safe SEALED`: SSH in and run `infra/prod/unseal.sh`.

## After a VM reboot

Everything starts by itself; only the key safe is sealed (the uptime check alerts). SSH in and run
`infra/prod/unseal.sh`.

## Logs and jobs

- Backups: daily 03:00 UTC → `/var/log/ota-backup.log` (local copy in `infra/prod/backups/`, 7 kept;
  encrypted copy in R2, 30 days).
- Restore test: Sundays 04:00 UTC → `/var/log/ota-restore-test.log` (without the key safe check;
  run `infra/prod/restore-test.sh --latest` by hand now and then to include it).
- Stack logs: `docker compose -p ota-prod logs -f server` (in `/opt/ota/infra/prod`).
