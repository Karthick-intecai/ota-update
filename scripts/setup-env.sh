#!/usr/bin/env bash
# Creates the git-ignored infra/.env from infra/.env.example and generates OTA_SECRET_KEY.
#  - infra/.env missing: copied from .env.example.
#  - infra/.env present: keys that .env.example has and infra/.env lacks are appended.
#  - OTA_SECRET_KEY empty: filled with `openssl rand -base64 32`.
#  - DATABASE_URL (ota_app) and DATABASE_OWNER_URL (ota_owner) missing: built from OTA_PG_PORT and
#    the role passwords, pointing at the server's database ota_server (SERVER_DATABASE in
#    server/src/db/setup-roles.ts). Node's --env-file doesn't expand ${VAR}, so they are written
#    out in full. After changing a password or the port, delete both lines and re-run.
# Never overwrites a value that is already set. Safe to re-run.
set -euo pipefail
cd "$(dirname "$0")/.."

example=infra/.env.example
env_file=infra/.env

if [ ! -f "$env_file" ]; then
  cp "$example" "$env_file"
  echo "created $env_file from $example"
else
  while IFS= read -r line; do
    case "$line" in
      '#'* | '') continue ;;
    esac
    key=${line%%=*}
    if ! grep -q "^${key}=" "$env_file"; then
      # Make sure the file ends with a newline before appending.
      [ -n "$(tail -c1 "$env_file")" ] && echo >>"$env_file"
      echo "$line" >>"$env_file"
      echo "added $key to $env_file"
    fi
  done <"$example"
fi
chmod 600 "$env_file"

if grep -q '^OTA_SECRET_KEY=$' "$env_file"; then
  key=$(openssl rand -base64 32)
  tmp=$(mktemp "${env_file}.XXXXXX")
  awk -v key="$key" '{ if ($0 == "OTA_SECRET_KEY=") print "OTA_SECRET_KEY=" key; else print }' "$env_file" >"$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$env_file"
  echo "generated OTA_SECRET_KEY in $env_file"
fi

# Value of KEY in infra/.env (empty if absent).
value_of() {
  grep -m1 "^$1=" "$env_file" | cut -d= -f2- || true
}

# Percent-encodes everything but RFC 3986 unreserved characters, byte by byte.
urlencode() {
  local LC_ALL=C s=$1 out='' c code hex i
  for ((i = 0; i < ${#s}; i++)); do
    c=${s:i:1}
    case "$c" in
      [A-Za-z0-9._~-]) out+=$c ;;
      *)
        # Mask to one byte: bash 3.2 (macOS) sign-extends bytes >= 0x80.
        printf -v code '%d' "'$c"
        printf -v hex '%%%02X' $((code & 255))
        out+=$hex
        ;;
    esac
  done
  printf '%s' "$out"
}

server_database=ota_server
pg_port=$(value_of OTA_PG_PORT)
for pair in DATABASE_URL:ota_app:OTA_APP_PASSWORD DATABASE_OWNER_URL:ota_owner:OTA_OWNER_PASSWORD; do
  IFS=: read -r key role password_key <<<"$pair"
  if ! grep -q "^${key}=" "$env_file"; then
    password=$(urlencode "$(value_of "$password_key")")
    [ -n "$(tail -c1 "$env_file")" ] && echo >>"$env_file"
    echo "${key}=postgres://${role}:${password}@localhost:${pg_port:-5432}/${server_database}" >>"$env_file"
    echo "added $key to $env_file"
  fi
done
