#!/usr/bin/env bash
# One-time setup of the VM (Debian 12/13 or Ubuntu 22.04/24.04). Safe to re-run. From the Mac:
#   ssh <vm> 'sudo bash -s' < infra/vm/provision.sh
# - Docker Engine + compose (skipped when present), the login user in the docker group
# - Docker's data, the repo and the backups on the big disk when there is one (/data): the root
#   disk is small and images + build cache grow
# - SSH keys only, no root login; security updates; swap (if none); Docker log limits
# - a firewall allowing only SSH, but ONLY with OTA_FIREWALL=1: on a VM without a public address
#   (reached through a provider gateway or Tailscale) it adds nothing and can cut off your SSH
# - the repo at $OTA_DIR (default /data/ota, else /opt/ota) and the backup / restore-test cron jobs
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run with sudo" >&2; exit 1; }
DEPLOY_USER=${SUDO_USER:-${DEPLOY_USER:-}}
[ -n "$DEPLOY_USER" ] && [ "$DEPLOY_USER" != root ] || { echo "run via sudo from the login user (or set DEPLOY_USER)" >&2; exit 1; }
REPO=${OTA_REPO:-https://github.com/Karthick-intecai/ota-update.git}
BIG=$( [ -d /data ] && mountpoint -q /data && echo /data || echo "" )
OTA_DIR=${OTA_DIR:-${BIG:+$BIG/ota}}; OTA_DIR=${OTA_DIR:-/opt/ota}
. /etc/os-release
export DEBIAN_FRONTEND=noninteractive

echo "== packages"
apt-get update -qq
apt-get install -y -qq ca-certificates curl git unattended-upgrades python3 openssl logrotate cron >/dev/null

echo "== docker"
if ! command -v docker >/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL "https://download.docker.com/linux/$ID/gpg" -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/$ID $VERSION_CODENAME stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
fi
mkdir -p /etc/docker
want_root=${BIG:+$BIG/docker}
current_root=$(docker info -f '{{.DockerRootDir}}' 2>/dev/null || echo /var/lib/docker)
OTA_ROOT=$want_root OTA_CUR=$current_root python3 - <<'PY'
import json, os
p = "/etc/docker/daemon.json"
d = json.load(open(p)) if os.path.exists(p) and os.path.getsize(p) else {}
d.setdefault("log-driver", "json-file")
d.setdefault("log-opts", {"max-size": "10m", "max-file": "3"})
if os.environ.get("OTA_ROOT"):
    d["data-root"] = os.environ["OTA_ROOT"]
json.dump(d, open(p, "w"), indent=2)
PY
if [ -n "$want_root" ] && [ "$current_root" != "$want_root" ]; then
  # Only move an empty Docker (a fresh VM); never touch existing containers' data.
  if [ -n "$(docker ps -aq 2>/dev/null)" ] || [ -n "$(docker volume ls -q 2>/dev/null)" ]; then
    echo "! Docker already holds containers or volumes in $current_root: data-root NOT moved" >&2
    OTA_ROOT= python3 -c 'import json;p="/etc/docker/daemon.json";d=json.load(open(p));d.pop("data-root",None);json.dump(d,open(p,"w"),indent=2)'
  else
    mkdir -p "$want_root"
  fi
fi
# Docker 29+ keeps images in containerd's own root (the containerd image store), not data-root:
# move that to the big disk too, but only while it holds no images.
if [ -n "$BIG" ] && [ -f /etc/containerd/config.toml ] && ! grep -q '^root *=' /etc/containerd/config.toml; then
  if [ -z "$(docker images -q 2>/dev/null)" ]; then
    systemctl stop docker.socket docker containerd 2>/dev/null || true
    mkdir -p "$BIG/containerd"
    [ -d /var/lib/containerd ] && cp -a /var/lib/containerd/. "$BIG/containerd/" && rm -rf /var/lib/containerd
    sed -i "1i root = \"$BIG/containerd\"" /etc/containerd/config.toml
    systemctl start containerd
  else
    echo "! Docker already has images in /var/lib/containerd: containerd root NOT moved" >&2
  fi
fi
systemctl enable docker >/dev/null 2>&1 || true
systemctl restart docker
usermod -aG docker "$DEPLOY_USER"
echo "   docker data: $(docker info -f '{{.DockerRootDir}}')"

echo "== ssh: keys only, no root login"
mkdir -p /etc/ssh/sshd_config.d
cat > /etc/ssh/sshd_config.d/10-ota.conf <<'CONF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
CONF
if [ -s "$(getent passwd "$DEPLOY_USER" | cut -d: -f6)/.ssh/authorized_keys" ]; then
  sshd -t && { systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || true; }
else
  echo "! $DEPLOY_USER has no authorized_keys: SSH settings written but not reloaded" >&2
fi

if [ "${OTA_FIREWALL:-0}" = 1 ]; then
  echo "== firewall: only SSH in"
  apt-get install -y -qq ufw >/dev/null
  SSH_PORT=$(sshd -T 2>/dev/null | awk '/^port /{print $2; exit}')
  ufw default deny incoming >/dev/null; ufw default allow outgoing >/dev/null
  ufw allow "${SSH_PORT:-22}/tcp" >/dev/null; ufw --force enable >/dev/null
else
  echo "== firewall: skipped (OTA_FIREWALL=1 to enable; not needed without a public address)"
fi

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

echo "== repo at $OTA_DIR"
if [ ! -d "$OTA_DIR/.git" ]; then
  mkdir -p "$(dirname "$OTA_DIR")"
  git clone -q "$REPO" "$OTA_DIR"
fi
chown -R "$DEPLOY_USER": "$OTA_DIR"
[ "$OTA_DIR" = /opt/ota ] || ln -sfn "$OTA_DIR" /opt/ota

echo "== cron (backup 03:00 UTC daily, restore test Sundays 04:00 UTC)"
install -m 0644 "$OTA_DIR/infra/vm/crontab" /etc/cron.d/ota
sed -i "s/__USER__/$DEPLOY_USER/; s#/opt/ota#$OTA_DIR#g" /etc/cron.d/ota
touch /var/log/ota-backup.log /var/log/ota-restore-test.log
chown "$DEPLOY_USER": /var/log/ota-backup.log /var/log/ota-restore-test.log
cat > /etc/logrotate.d/ota <<'CONF'
/var/log/ota-*.log { weekly rotate 8 compress missingok notifempty copytruncate }
CONF
systemctl enable --now cron >/dev/null 2>&1 || true
timedatectl set-timezone UTC 2>/dev/null || true

echo "✓ provisioned (repo $OTA_DIR, also at /opt/ota). Next, on the VM: cd /opt/ota && infra/prod/setup.sh"
