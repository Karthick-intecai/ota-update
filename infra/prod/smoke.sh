#!/usr/bin/env bash
# Checks a running production stack from outside, through Caddy, by host name.
# Usage: infra/prod/smoke.sh   (reads OTA_DOMAIN / OTA_HTTP_PORT from .env.prod)
set -uo pipefail
. "$(dirname "$0")/lib.sh"
D=${OTA_DOMAIN:-ota.localhost}; PORT=${OTA_HTTP_PORT:-8080}
fail=0
ok() { echo "✓ $1"; }
bad() { echo "✗ $1"; fail=1; }
# Every name is reached at 127.0.0.1:PORT (Caddy on this machine) with its real host name, so the
# same checks work locally (*.ota.localhost) and on the VM (thedev.dpdns.org, before DNS or tunnel).
# With OTA_PUBLIC_SCHEME=https they also run against the public URLs (Cloudflare → tunnel → Caddy).
local_get() { local host=$1; shift; curl --connect-to "$host:$PORT:127.0.0.1:$PORT" "$@" "http://$host:$PORT${URL_PATH}"; }
public_get() { local host=$1; shift; curl "$@" "https://$host${URL_PATH}"; }
check() { # check <via> <label>
  local via=$1 label=$2 body
  URL_PATH=/health/ready; body=$($via "api.$D" -fsS --max-time 10) && [[ $body == *'"ready"'* ]] && ok "$label api ready" || bad "$label api ready ($body)"
  URL_PATH=/sign-in; $via "app.$D" -fsS --max-time 10 -o /dev/null && ok "$label dashboard sign-in page" || bad "$label dashboard sign-in page"
  URL_PATH=/; $via "docs.$D" -fsS --max-time 10 | grep -q "Getting started" && ok "$label docs site" || bad "$label docs site"
  URL_PATH=/; $via "s3.$D" -sS --max-time 10 | grep -q "<?xml" && ok "$label storage reachable (S3 XML)" || bad "$label storage reachable"
}
check local_get "local:"
[ "${OTA_PUBLIC_SCHEME:-http}" != https ] || check public_get "public:"
curl -fsS --max-time 10 "http://localhost:$PORT/health" | grep -q ota-server && ok "localhost → API (emulator route)" || bad "localhost → API"
# Only Caddy (and Mailpit's UI, when it runs) may be published on the host.
published=$(docker ps --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Ports}}' | tr ',' '\n' | grep -o '[0-9.]*:[0-9]*->' | sed 's/->//' | sort -u | tr '\n' ' ')
extra=$(echo "$published" | tr ' ' '\n' | grep -v -E "^127\.0\.0\.1:($PORT|${OTA_MAIL_UI_PORT:-8026})$" | grep -v '^$' || true)
[ -n "$published" ] && [ -z "$extra" ] && ok "only $PORT and ${OTA_MAIL_UI_PORT:-8026} published on 127.0.0.1 ($published)" || bad "published ports: $published"
exit $fail
