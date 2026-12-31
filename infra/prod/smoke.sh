#!/usr/bin/env bash
# Checks a running production stack from outside, through Caddy, by host name.
# Usage: infra/prod/smoke.sh   (reads OTA_DOMAIN / OTA_HTTP_PORT from .env.prod)
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
. "$HERE/lib.sh"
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
# Crash events (Phase 3.1): the ingest route answers through Caddy and refuses an unknown key. With
# OTA_SMOKE_INGEST_KEY and OTA_SMOKE_APP_ID (an app's public ingest key and app id, from its app page;
# OTA_SMOKE_PLATFORM defaults to android) one test event is also sent and must be accepted.
ingest() { # ingest <key> <envelope file> → HTTP status
  curl --connect-to "api.$D:$PORT:127.0.0.1:$PORT" -sS -o /dev/null -w '%{http_code}' --max-time 10 \
    -H "x-ota-ingest-key: $1" -H 'content-type: application/json' --data-binary "@$2" "http://api.$D:$PORT/i/v1/envelope"
}
envelope=$(mktemp); trap 'rm -f "$envelope"' EXIT
# A missing or broken sample fails here, not as a confusing 400 below.
python3 - "$HERE/../../sdk/test-vectors/observability/js-error.json" "$envelope" \
  "${OTA_SMOKE_APP_ID:-app_smokesmokesmokesmokesmoke}" "${OTA_SMOKE_PLATFORM:-android}" <<'PY' || bad "crash test envelope not built"
import datetime, json, sys, uuid
src, out, app_id, platform = sys.argv[1:]
env = json.load(open(src))
now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
env["sentAt"] = now
env["events"] = env["events"][:1]
e = env["events"][0]
e.update(eventId=str(uuid.uuid4()), timestamp=now)
e["identity"].update(appId=app_id, platform=platform)
json.dump(env, open(out, "w"))
PY
code=$(ingest oik_smoke_unknown "$envelope"); [ "$code" = 401 ] && ok "crash ingest refuses an unknown key (401)" || bad "crash ingest, unknown key: $code"
if [ -n "${OTA_SMOKE_INGEST_KEY:-}" ]; then
  code=$(ingest "$OTA_SMOKE_INGEST_KEY" "$envelope"); [ "$code" = 200 ] && ok "crash ingest accepts a test event (200)" || bad "crash ingest, test event: $code"
fi
curl -fsS --max-time 10 "http://localhost:$PORT/health" | grep -q ota-server && ok "localhost → API (emulator route)" || bad "localhost → API"
# Only Caddy (and Mailpit's UI, when it runs) may be published on the host.
published=$(docker ps --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Ports}}' | tr ',' '\n' | grep -o '[0-9.]*:[0-9]*->' | sed 's/->//' | sort -u | tr '\n' ' ')
extra=$(echo "$published" | tr ' ' '\n' | grep -v -E "^127\.0\.0\.1:($PORT|${OTA_MAIL_UI_PORT:-8026})$" | grep -v '^$' || true)
[ -n "$published" ] && [ -z "$extra" ] && ok "only $PORT and ${OTA_MAIL_UI_PORT:-8026} published on 127.0.0.1 ($published)" || bad "published ports: $published"
exit $fail
