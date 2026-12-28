#!/usr/bin/env bash
# Checks a running production stack from outside, through Caddy, by host name.
# Usage: infra/prod/smoke.sh   (reads OTA_DOMAIN / OTA_HTTP_PORT from .env.prod)
set -uo pipefail
cd "$(dirname "$0")"
set -a; . ./.env.prod 2>/dev/null; set +a
D=${OTA_DOMAIN:-ota.localhost}; PORT=${OTA_HTTP_PORT:-8080}; PROJECT=${OTA_PROJECT:-ota-prod}
fail=0
ok() { echo "✓ $1"; }
bad() { echo "✗ $1"; fail=1; }
body=$(curl -fsS --max-time 10 "http://api.$D:$PORT/health/ready") && [[ $body == *'"ready"'* ]] && ok "api ready" || bad "api ready ($body)"
curl -fsS --max-time 10 -o /dev/null "http://app.$D:$PORT/sign-in" && ok "dashboard sign-in page" || bad "dashboard sign-in page"
curl -fsS --max-time 10 "http://docs.$D:$PORT/" | grep -q "Getting started" && ok "docs site" || bad "docs site"
curl -sS --max-time 10 "http://s3.$D:$PORT/" | grep -q "<?xml" && ok "storage reachable (S3 XML)" || bad "storage reachable"
curl -fsS --max-time 10 "http://localhost:$PORT/health" | grep -q ota-server && ok "localhost → API (emulator route)" || bad "localhost → API"
# Only Caddy and the Mailpit UI may be published on the host.
published=$(docker ps --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Ports}}' | tr ',' '\n' | grep -o '[0-9.]*:[0-9]*->' | sed 's/->//' | sort -u | tr '\n' ' ')
extra=$(echo "$published" | tr ' ' '\n' | grep -v -E "^127\.0\.0\.1:($PORT|${OTA_MAIL_UI_PORT:-8026})$" | grep -v '^$' || true)
[ -n "$published" ] && [ -z "$extra" ] && ok "only $PORT and ${OTA_MAIL_UI_PORT:-8026} published on 127.0.0.1 ($published)" || bad "published ports: $published"
exit $fail
