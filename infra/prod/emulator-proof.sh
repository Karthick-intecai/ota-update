#!/usr/bin/env bash
# The Phase 2.5 React Native device run (poc/rn-e2e/run.sh: R0 embedded, R1 install, R2 rollback,
# R3 newer release, R4 replay refused) against the production stack instead of the dev server.
# The emulator reaches the stack through adb reverse on :8080 (Caddy's localhost route → API), so
# for the run the server's signed file URLs use http://localhost:8080 (OTA_DELIVERY_URL); the
# server is put back afterwards. Needs: the stack up, the CLI built, a booted Android emulator.
# Usage: infra/prod/emulator-proof.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
. "$HERE/lib.sh"
API="http://api.$OTA_DOMAIN:$OTA_HTTP_PORT"

TENV=$(mktemp "${TMPDIR:-/tmp}/ota-emu-env.XXXXXX"); chmod 600 "$TENV"
grep -v '^OTA_DELIVERY_URL=' "$HERE/.env.prod" > "$TENV"
echo "OTA_DELIVERY_URL=http://localhost:$OTA_HTTP_PORT" >> "$TENV"
restore_server() {
  OTA_ENV_FILE="$HERE/.env.prod" bash -c '. "$0/lib.sh"; dc up -d --wait --no-build server' "$HERE" >/dev/null
  rm -f "$TENV"
}
trap restore_server EXIT
OTA_ENV_FILE="$TENV" bash -c '. "$0/lib.sh"; dc up -d --wait --no-build server' "$HERE" >/dev/null

adb reverse "tcp:$OTA_HTTP_PORT" "tcp:$OTA_HTTP_PORT" >/dev/null
OTA_E2E_API="$API" OTA_E2E_DEVICE_PORT="$OTA_HTTP_PORT" OTA_E2E_EVIDENCE=phase-2-7a-prod-stack/emulator \
  OTA_API="$API" OTA_DASHBOARD="http://app.$OTA_DOMAIN:$OTA_HTTP_PORT" MAILPIT="http://127.0.0.1:$OTA_MAIL_UI_PORT" \
  bash "$ROOT/poc/rn-e2e/run.sh" android
