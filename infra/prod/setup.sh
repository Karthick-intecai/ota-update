#!/usr/bin/env bash
# Creates .env.prod from .env.prod.example (once) and fills every empty secret with a random value,
# then writes s3.json (SeaweedFS identity) from the S3 keys. Re-running keeps existing values.
# Prints no secret.
# OTA_ENV_FILE: another env file (restore on a fresh machine, the restore tests); default .env.prod.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
ENV=${OTA_ENV_FILE:-.env.prod}
[ -f "$ENV" ] || { cp .env.prod.example "$ENV"; echo "created $ENV"; }

fill() { # fill KEY with a generated value if it is empty or missing
  local key=$1 value=$2
  if grep -qE "^$key=.+" "$ENV"; then return; fi
  if grep -qE "^$key=" "$ENV"; then
    local tmp; tmp=$(mktemp)
    awk -v k="$key" -v v="$value" -F= '$1==k{print k"="v; next}{print}' "$ENV" > "$tmp" && mv "$tmp" "$ENV"
  else
    printf '%s=%s\n' "$key" "$value" >> "$ENV"
  fi
  echo "generated $key"
}
hex() { openssl rand -hex "$1"; }
fill POSTGRES_PASSWORD "$(hex 24)"
fill OTA_OWNER_PASSWORD "$(hex 24)"
fill OTA_APP_PASSWORD "$(hex 24)"
fill OTA_SECRET_KEY "$(hex 32)"
fill S3_ACCESS_KEY_ID "ota$(hex 8)"
fill S3_SECRET_ACCESS_KEY "$(hex 24)"
chmod 600 "$ENV"

key=$(grep -E '^S3_ACCESS_KEY_ID=' "$ENV" | cut -d= -f2-)
secret=$(grep -E '^S3_SECRET_ACCESS_KEY=' "$ENV" | cut -d= -f2-)
# Docker turns a missing bind-mount source into a directory; replace such a leftover.
[ -d s3.json ] && rmdir s3.json
sed -e "s/__S3_ACCESS_KEY_ID__/$key/" -e "s/__S3_SECRET_ACCESS_KEY__/$secret/" s3.json.template > s3.json.tmp
# SeaweedFS runs as a non-root user in its container: readable, but only on this machine.
chmod 644 s3.json.tmp && mv s3.json.tmp s3.json
