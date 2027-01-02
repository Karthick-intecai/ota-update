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

put() { # set KEY to VALUE (replacing any value); the value travels in the environment, not argv
  local key=$1 tmp; tmp=$(mktemp)
  if grep -qE "^$key=" "$ENV"; then
    OTA_V=$2 awk -v k="$key" -F= '$1==k{print k"="ENVIRON["OTA_V"]; next}{print}' "$ENV" > "$tmp"
  else
    { cat "$ENV"; OTA_V=$2 awk -v k="$key" 'BEGIN{print k"="ENVIRON["OTA_V"]}'; } > "$tmp"
  fi
  mv "$tmp" "$ENV"
}

# setup.sh --set NAME: asks for NAME's value without showing it (tokens, API keys, passwords) and
# stores it. Only names that .env.prod.example lists.
if [ "${1:-}" = "--set" ]; then
  name=${2:-}
  grep -qE "^${name}=" .env.prod.example 2>/dev/null && [ -n "$name" ] ||
    { echo "usage: setup.sh --set NAME (one of the names in .env.prod.example)" >&2; exit 2; }
  printf '%s (hidden): ' "$name" >&2
  IFS= read -rs value; echo >&2
  [ -n "$value" ] || { echo "empty: nothing changed" >&2; exit 1; }
  case "$value" in *$'\n'*) echo "one line only: nothing changed" >&2; exit 1 ;; esac
  value=$(printf '%s' "$value" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
  if [ "$name" = MAIL_FROM ] && [[ "$value" != *@* ]]; then
    echo "MAIL_FROM needs an email address, e.g. you@gmail.com or OTA <you@gmail.com>: nothing changed" >&2; exit 1
  fi
  case "$name:$value" in
    MAIL_FROM:*[\"\$\`\\]*) echo "MAIL_FROM can't contain \" \$ \` or \\: nothing changed" >&2; exit 1 ;;
    MAIL_FROM:*[[:space:]\<\>]*) value="\"$value\"" ;; # a display name: quoted, the file is read as shell
    SMTP_URL:*[[:space:]]*) value=${value//[[:space:]]/}
      echo "removed spaces (app passwords are shown in groups; the spaces aren't part of them)" >&2 ;;
    *:*[[:space:]]*) echo "$name can't contain spaces: nothing changed" >&2; exit 1 ;;
  esac
  # The file is read as shell and by docker compose: these would change or break the value.
  case "$name:$value" in
    MAIL_FROM:*) ;;
    *:*[\$\`\\\"\'\&\;\|\<\>\(\)]* | *:~*)
      echo "$name can't contain \$ \` \\ \" ' & ; | < > ( ) or start with ~: nothing changed" >&2; exit 1 ;;
  esac
  put "$name" "$value"
  chmod 600 "$ENV"
  echo "set $name"
  exit 0
fi

fill() { # fill KEY with a generated value if it is empty or missing
  local key=$1 value=$2
  if grep -qE "^$key=.+" "$ENV"; then return; fi
  put "$key" "$value"
  echo "generated $key"
}
hex() { openssl rand -hex "$1"; }
fill POSTGRES_PASSWORD "$(hex 24)"
fill OTA_OWNER_PASSWORD "$(hex 24)"
fill OTA_APP_PASSWORD "$(hex 24)"
fill OTA_SECRET_KEY "$(hex 32)"
fill S3_ACCESS_KEY_ID "ota$(hex 8)"
fill S3_SECRET_ACCESS_KEY "$(hex 24)"
fill CLICKHOUSE_PASSWORD "$(hex 24)"
# Encrypts the off-site copies. Keep it offline with the rest of this file: without it they can't be read.
fill OTA_BACKUP_PASSWORD "$(hex 32)"
chmod 600 "$ENV"

key=$(grep -E '^S3_ACCESS_KEY_ID=' "$ENV" | cut -d= -f2-)
secret=$(grep -E '^S3_SECRET_ACCESS_KEY=' "$ENV" | cut -d= -f2-)
# Docker turns a missing bind-mount source into a directory; replace such a leftover.
[ -d s3.json ] && rmdir s3.json
sed -e "s/__S3_ACCESS_KEY_ID__/$key/" -e "s/__S3_SECRET_ACCESS_KEY__/$secret/" s3.json.template > s3.json.tmp
# SeaweedFS runs as a non-root user in its container: readable, but only on this machine.
chmod 644 s3.json.tmp && mv s3.json.tmp s3.json
