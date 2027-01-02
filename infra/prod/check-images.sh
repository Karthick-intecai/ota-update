#!/usr/bin/env bash
# Checks the production images: non-root, no secrets in layer history, the files they need.
# Usage: infra/prod/check-images.sh [server-image] [dashboard-image]
set -euo pipefail
SERVER=${1:-ota-server:local}
DASH=${2:-ota-dashboard:local}
fail=0
check() { if eval "$2" >/dev/null 2>&1; then echo "✓ $1"; else echo "✗ $1"; fail=1; fi; }
for img in "$SERVER" "$DASH"; do
  check "$img exists" "docker image inspect '$img'"
  check "$img runs as non-root" "u=\$(docker run --rm --entrypoint id '$img' -u) && [ -n \"\$u\" ] && [ \"\$u\" -ne 0 ]"
  check "$img history has no secrets" "docker image inspect '$img' && ! docker history --no-trunc '$img' | grep -Eiq 'OTA_SECRET_KEY=|PASSWORD=|S3_SECRET_ACCESS_KEY='"
done
check "server has bsdiff" "docker run --rm --entrypoint sh '$SERVER' -c 'command -v bsdiff'"
check "server has dist/db/init.js and drizzle/" "docker run --rm --entrypoint sh '$SERVER' -c 'test -f dist/db/init.js && test -f drizzle/meta/_journal.json'"
check "server has the ClickHouse migrations" "docker run --rm --entrypoint sh '$SERVER' -c 'test -f clickhouse/0001_events.sql && test -f dist/events/migrate.js'"
check "server loads its modules (no pruned package needed)" "docker run --rm --entrypoint node '$SERVER' -e \"require('./dist/main'); require('./dist/db/init')\""
check "dashboard has server.js" "docker run --rm --entrypoint sh '$DASH' -c 'test -f dashboard/server.js'"
for img in "$SERVER" "$DASH"; do
  echo "  size $img: $(docker image inspect "$img" --format '{{.Size}}' 2>/dev/null | awk '{printf "%.0f MB", $1/1e6}')"
done
exit $fail
