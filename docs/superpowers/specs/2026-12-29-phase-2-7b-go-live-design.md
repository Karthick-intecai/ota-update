# Phase 2.7b: go live on the VM — design

## Why

Everything so far runs on the Mac. 7b puts the same production stack (7a) on the Instabox VM
(6 cores, 8 GB RAM, 80 GB disk) at `thedev.dpdns.org`, so real phones and real users can reach it,
and closes the gaps 7a, managed signing and recovery keys left for the VM:

- OpenBao runs in dev mode (in memory): a restart loses every managed key. On the VM it must keep
  keys on disk, survive restarts, use a scoped token, and be backed up.
- Mailpit catches email; real users need real email.
- Backups stay on the machine they protect; they need an off-site copy and a restore test that can
  run on the live VM.
- Nobody notices if the site goes down.

## Goals

1. `https://app.thedev.dpdns.org` (dashboard), `https://api.thedev.dpdns.org` (API and phone
   routes), `https://s3.thedev.dpdns.org` (release file uploads), `https://docs.thedev.dpdns.org`.
2. No inbound ports on the VM except SSH; the VM's IP is not exposed by DNS.
3. Managed keys persist across restarts, deploys and VM reboots, and are backed up and restorable.
4. Sign-up, verification, password reset, invite and approval emails arrive in real inboxes.
5. Daily backups (database including `recovery_keys`, release files, OpenBao), an encrypted copy
   off the VM, and a weekly restore test on the VM that needs no seed account.
6. An external uptime check with a public status page and an alert email when it fails.
7. One command to deploy a new version from the Mac.

## Non-goals

- More than one VM, high availability, zero-downtime deploys (a deploy restarts the API for a few
  seconds; phones retry).
- Kubernetes, a container registry, CI-driven deploys (later).
- ClickHouse/observability (Phase 4).
- A hardware or cloud KMS for OpenBao (later; see "OpenBao unseal").

## Anti-goals

- A secret (`.env.prod`, OpenBao unseal keys or root token, the tunnel token, the email API key,
  backup encryption password) in git, in a log, in a backup's plain text, or printed by a script.
- The API holding OpenBao's root token.
- A key-safe outage letting an unsigned release through (already enforced by the server: 503).
- A backup copy off the VM that is readable without a password the VM doesn't store in plain view.

## Approaches considered

**Traffic**
1. **Cloudflare Tunnel (chosen).** A `cloudflared` container opens an outbound connection to
   Cloudflare; Cloudflare serves HTTPS for the four host names and forwards to Caddy. No open
   ports, IP hidden, free TLS and DDoS filtering, and the domain is already on Cloudflare.
   Trade-off: Cloudflare's free plan caps a request body at 100 MB (our upload cap is already
   100 MB) and Cloudflare sees the traffic.
2. Caddy on 80/443 with Let's Encrypt. Simpler chain, but opens ports and exposes the IP.

**Deploy**
1. **Build on the VM (chosen):** `deploy.sh` on the Mac SSHes in, checks out the given git ref and
   runs `up.sh`, which builds the images there. 8 GB RAM builds the dashboard fine. No registry.
2. Build in CI and pull from GHCR: faster deploys, but needs registry credentials and a CI
   change. Later.

**Email:** Resend over SMTP (chosen as suggested; free tier, 3,000 emails a month). Any SMTP
provider works: it is one setting.

**Off-site backups:** Cloudflare R2 through rclone with an rclone `crypt` remote (chosen; free
10 GB, same account as the domain). Files are encrypted before they leave the VM.

**Uptime:** UptimeRobot (chosen; free 5-minute checks, a public status page, email alerts).

## The design

### Stack changes (`infra/prod/`)

- **`cloudflared`** service (profile `tunnel`), `TUNNEL_TOKEN` from `.env.prod`. The tunnel's
  public hostnames (set once in the Cloudflare dashboard) send `app.`, `api.`, `s3.` and `docs.`
  to `http://caddy:80` with the original Host header.
- **Caddy:** `OTA_SITE_SCHEME=http` behind the tunnel (Cloudflare terminates HTTPS). It trusts
  only the Docker network as proxy and takes the client address from `CF-Connecting-IP`, so the
  API's rate limits see real clients; the server's `OTA_TRUST_PROXY` trusts Caddy.
- **OpenBao** service (`openbao/openbao`, same version as dev), not dev mode:
  - integrated Raft storage on a named volume, `disable_mlock` as the container needs, listener on
    the Docker network only (no host port);
  - `infra/prod/bao-init.sh` (first time only): initializes with **3 unseal key shares, 2 needed**,
    prints the shares and the root token **once** to the terminal for the owner to store offline
    (password manager, paper), never to a file; enables `transit`; writes the policy the server
    README documents (`transit/keys/app-*`: create/read/update; `transit/sign/app-*`: update);
    creates a **periodic token** with only that policy and writes it into `.env.prod` as
    `OTA_KEY_SAFE_TOKEN`; then revokes the root token;
  - `infra/prod/unseal.sh`: asks for 2 shares (hidden input) after a restart;
  - `up.sh` reports "key safe sealed: run unseal.sh" instead of hanging; `smoke.sh` fails while
    sealed.
- **Readiness:** `/health/ready` also reports the key safe (`keySafe: ok|sealed|down`), and is
  not ready while sealed, so the uptime check alerts when OpenBao needs unsealing.
- **Email:** `SMTP_URL` (e.g. `smtps://resend:<api key>@smtp.resend.com:465`) and a new
  `MAIL_FROM` setting (default stays `OTA <no-reply@<api host>>`; on the VM
  `OTA <no-reply@thedev.dpdns.org>`). Mailpit moves to a `local-mail` profile used only on the
  Mac.
- **Backups:** `backup.sh` adds an OpenBao Raft snapshot (`openbao.snap`, still encrypted by
  OpenBao's own barrier: useless without the unseal shares). With `OTA_OFFSITE_REMOTE` set it
  then copies the backup to R2 through the rclone crypt remote (password in `.env.prod`) and keeps
  30 days there. `restore.sh` restores the snapshot (then needs `unseal.sh`).
- **Seed-free restore test:** `restore-test.sh --latest` restores the newest backup into a
  throwaway stack on other ports and checks counts (users, apps, releases, recovery keys, managed
  keys), a release file's bytes, and that the restored key safe signs, then removes the stack. It
  creates no accounts, so it is safe on the VM.
- **Host-name checks on the VM:** `smoke.sh`, `restore-test.sh` connect to `127.0.0.1` with the
  real host names (`curl --connect-to`), and also check the public URLs through the tunnel when
  `OTA_PUBLIC_SCHEME=https`.

### The VM (`infra/vm/`)

- `provision.sh` (run once over SSH, Ubuntu): Docker Engine and compose plugin, a deploy user in
  the `docker` group, SSH key-only login (no passwords, no root login), `ufw` allowing only SSH,
  unattended security upgrades, a 4 GB swap file, Docker log size limits, the repo checked out at
  `/opt/ota`, and cron jobs: backup daily 03:00 UTC, `restore-test.sh --latest` Sundays 04:00 UTC,
  output to `/var/log/ota-*.log`.
- `deploy.sh <git ref>` (run on the Mac): SSH in, fetch, check out the ref, `up.sh`, `smoke.sh`.
  Refuses a ref that isn't on `origin`. Prints the deployed commit.

### Outside setup (done by the owner, guided step by step)

1. VM: public IP, user, SSH port; add `~/.ssh/ota_vm_ed25519.pub` to `authorized_keys`.
2. Cloudflare Zero Trust: create a tunnel, copy its token; add the four public hostnames.
3. Resend: add the domain, add its DNS records (SPF, DKIM, return path) in Cloudflare, create an
   API key.
4. Cloudflare R2: a bucket and an access key pair for rclone.
5. UptimeRobot: an HTTPS monitor on `https://api.thedev.dpdns.org/health/ready`, a status page,
   alert email.
6. After `bao-init.sh`: store the 3 unseal shares and the root token offline; keep a copy of
   `.env.prod` offline too (a restore needs `OTA_SECRET_KEY` and the backup password).

Secrets are entered on the VM over SSH into `.env.prod` by a prompt in `setup.sh`
(`--set NAME` reads the value hidden), never pasted into this chat or a command line.

## Acceptance

- From a phone network: sign up on `https://app.thedev.dpdns.org`, the verification email arrives,
  2FA works, create an org/app, `ota init` and `ota release --deploy production` from the Mac
  against `https://api.thedev.dpdns.org`, and the React Native demo on an emulator installs the
  update from the real domain.
- `docker compose restart openbao` → readiness reports sealed → `unseal.sh` → a managed release
  signs again with the same key (no new key).
- A VM reboot: everything comes back; only OpenBao needs `unseal.sh`.
- `backup.sh` writes database, files and OpenBao snapshot, and an encrypted copy appears in R2;
  `restore-test.sh --latest` passes on the VM.
- `nmap` from outside shows only the SSH port; DNS for the four names points at Cloudflare.
- UptimeRobot shows up; stopping the server sends an alert email within ~10 minutes.

## Left to the builder

Exact OpenBao config file, image tags, compose healthchecks, cron syntax, the rclone config layout,
how `setup.sh --set` prompts, and log rotation details.

## Calls I made

- Tunnel, Resend, R2 and UptimeRobot as above.
- **Manual unseal with 3 shares, 2 needed.** After a VM reboot or OpenBao restart, releases from
  managed apps fail (503, nothing unsigned) until someone runs `unseal.sh`; phones are unaffected
  and the uptime alert tells you. An auto-unseal key stored on the same VM would remove that step
  but would let anyone who copies the disk unlock the keys. A cloud KMS auto-unseal is the later
  upgrade.
- **Build on the VM**, deploy from the Mac by git ref.
- Backups kept: 7 on the VM, 30 days in R2.
