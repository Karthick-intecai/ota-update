#!/usr/bin/env bash
# Proves backups restore: seeds the running stack (user + release), backs it up, restores the
# backup into a throwaway stack (project ota-restore, api.ota-restore.localhost:8090, own volumes),
# then checks the release's launch file downloads with the right sha256 and the user can sign in.
# Tears the throwaway stack down. Needs the main stack up and `pnpm --filter @ota/cli build`.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
( . "$HERE/lib.sh"
  echo "== seed $PROJECT"
  node seed.mjs "http://api.$OTA_DOMAIN:$OTA_HTTP_PORT" "http://app.$OTA_DOMAIN:$OTA_HTTP_PORT" \
    "http://127.0.0.1:$OTA_MAIL_UI_PORT" > "$HERE/.seed.json" )
echo "== backup"
BACKUP=$(bash "$HERE/backup.sh")
echo "$BACKUP"

# The throwaway stack: the same secrets (the backup needs OTA_SECRET_KEY), its own name and port.
RENV=$(mktemp "${TMPDIR:-/tmp}/ota-restore-env.XXXXXX")
chmod 600 "$RENV"
grep -vE '^(OTA_PROJECT|OTA_DOMAIN|OTA_HTTP_PORT|OTA_PUBLIC_PORT_SUFFIX|OTA_MAIL_UI_PORT|OTA_SUBNET)=' \
  "$HERE/.env.prod" > "$RENV"
cat >> "$RENV" <<ENV
OTA_PROJECT=ota-restore
OTA_DOMAIN=ota-restore.localhost
OTA_HTTP_PORT=8090
OTA_PUBLIC_PORT_SUFFIX=:8090
OTA_MAIL_UI_PORT=8027
OTA_SUBNET=172.31.251.0/24
ENV
teardown() { OTA_ENV_FILE="$RENV" bash "$HERE/down.sh" -v >/dev/null 2>&1 || true; rm -f "$RENV" "$HERE/.seed.json"; }
trap teardown EXIT
OTA_ENV_FILE="$RENV" bash "$HERE/down.sh" -v >/dev/null 2>&1 || true

echo "== restore into ota-restore"
OTA_RESTORE_NO_BUILD=1 OTA_ENV_FILE="$RENV" bash "$HERE/restore.sh" "$BACKUP"

echo "== checks"
API=http://api.ota-restore.localhost:8090
read -r APP SHA EMAIL PASS < <(node -e '
  const s = require(process.argv[1]); console.log(s.appId, s.launchSha, s.email, s.password)' "$HERE/.seed.json")
got=$(curl -fsS "$API/v1/assets/$APP/$SHA" | shasum -a 256 | cut -d' ' -f1)
[ "$got" = "$SHA" ] && echo "✓ restored release file downloads with sha256 $SHA" || { echo "✗ file sha256 $got != $SHA"; exit 1; }
status=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/api/auth/sign-in/email" \
  -H 'content-type: application/json' -H 'origin: http://app.ota-restore.localhost:8090' \
  --data "{\"email\":\"$EMAIL\",\"password\":\"$PASS\"}")
[ "$status" = 200 ] && echo "✓ restored user signs in" || { echo "✗ sign-in answered $status"; exit 1; }
echo "✓ restore test passed"
