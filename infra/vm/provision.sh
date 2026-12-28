#!/usr/bin/env bash
# One-time setup of the VM (Ubuntu 22.04/24.04). Safe to re-run. Run as a sudo-capable user:
#   ssh -i ~/.ssh/ota_vm_ed25519 -p <port> <user>@<ip> 'sudo bash -s' < infra/vm/provision.sh
# Installs Docker Engine + compose, makes the login user a docker user, locks SSH to keys only,
# allows only SSH through the firewall, turns on security updates, adds swap and Docker log limits,
# checks the repo out at /opt/ota, and installs the backup / restore-test cron jobs.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run with sudo" >&2; exit 1; }
DEPLOY_USER=${SUDO_USER:-${DEPLOY_USER:-}}
[ -n "$DEPLOY_USER" ] && [ "$DEPLOY_USER" != root ] || { echo "run via sudo from the login user (or set DEPLOY_USER)" >&2; exit 1; }
REPO=${OTA_REPO:-https://github.com/Karthick-intecai/ota-update.git}
SSH_PORT=$(sshd -T 2>/dev/null | awk '/^port /{print $2; exit}'); SSH_PORT=${SSH_PORT:-22}
export DEBIAN_FRONTEND=noninteractive

echo "== packages"
apt-get update -qq
apt-get install -y -qq ca-certificates curl git ufw unattended-upgrades python3 openssl logrotate >/dev/null

echo "== docker"
if ! command -v docker >/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $VERSION_CODENAME stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
fi
mkdir -p /etc/docker
[ -f /etc/docker/daemon.json ] || cat > /etc/docker/daemon.json <<'JSON'
{ "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "3" } }
JSON
systemctl enable --now docker >/dev/null
systemctl restart docker
usermod -aG docker "$DEPLOY_USER"

echo "== ssh: keys only, no root login"
cat > /etc/ssh/sshd_config.d/10-ota.conf <<'CONF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
CONF
# Never lock the user out: only reload if this user has a key on file.
if [ -s "$(getent passwd "$DEPLOY_USER" | cut -d: -f6)/.ssh/authorized_keys" ]; then
  sshd -t && (systemctl reload ssh 2>/dev/null || systemctl reload sshd)
else
  echo "! $DEPLOY_USER has no authorized_keys: SSH settings written but not reloaded" >&2
fi

echo "== firewall: only SSH ($SSH_PORT) in"
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw allow "$SSH_PORT/tcp" >/dev/null
ufw --force enable >/dev/null

echo "== security updates"
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
CONF

echo "== swap"
if ! swapon --show | grep -q .; then
  fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "== repo at /opt/ota"
if [ ! -d /opt/ota/.git ]; then
  git clone -q "$REPO" /opt/ota
fi
chown -R "$DEPLOY_USER": /opt/ota

echo "== cron (backup 03:00 UTC daily, restore test Sundays 04:00 UTC)"
install -m 0644 /opt/ota/infra/vm/crontab /etc/cron.d/ota
sed -i "s/__USER__/$DEPLOY_USER/" /etc/cron.d/ota
touch /var/log/ota-backup.log /var/log/ota-restore-test.log
chown "$DEPLOY_USER": /var/log/ota-backup.log /var/log/ota-restore-test.log
cat > /etc/logrotate.d/ota <<'CONF'
/var/log/ota-*.log { weekly rotate 8 compress missingok notifempty copytruncate }
CONF
timedatectl set-timezone UTC 2>/dev/null || true

echo "✓ provisioned. Log out and back in (docker group), then: cd /opt/ota && infra/prod/setup.sh"
