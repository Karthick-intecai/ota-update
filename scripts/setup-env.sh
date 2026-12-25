#!/usr/bin/env bash
# Creates the git-ignored infra/.env from infra/.env.example and generates OTA_SECRET_KEY.
#  - infra/.env missing: copied from .env.example.
#  - infra/.env present: keys that .env.example has and infra/.env lacks are appended.
#  - OTA_SECRET_KEY empty: filled with `openssl rand -base64 32`.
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
