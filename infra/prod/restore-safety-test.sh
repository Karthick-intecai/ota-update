#!/usr/bin/env bash
# Restore safety (final-review findings), on a throwaway stack (project ota-skew, own images tag,
# volumes, port 8091) so nothing touches ota-prod:
#  1. a backup taken BEFORE the newest migration restores and ends at the image's migration level,
#     and db-init re-runs cleanly afterwards (no "already exists");
#  2. a fresh machine: no images for the tag and no s3.json → restore.sh builds and recreates them;
#  3. restoring into a stack that already holds data is refused;
#  4. backup files are private (dir 700, dump 600).
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
SENV=$(mktemp "${TMPDIR:-/tmp}/ota-skew-env.XXXXXX"); chmod 600 "$SENV"
WORK=$(mktemp -d "${TMPDIR:-/tmp}/ota-skew.XXXXXX")
grep -vE '^(OTA_PROJECT|OTA_DOMAIN|OTA_HTTP_PORT|OTA_PUBLIC_PORT_SUFFIX|OTA_MAIL_UI_PORT|OTA_SUBNET|OTA_TAG)=' \
  "$HERE/.env.prod" > "$SENV"
cat >> "$SENV" <<ENV
OTA_PROJECT=ota-skew
OTA_DOMAIN=ota-skew.localhost
OTA_HTTP_PORT=8091
OTA_PUBLIC_PORT_SUFFIX=:8091
OTA_MAIL_UI_PORT=8028
OTA_SUBNET=172.31.252.0/24
OTA_TAG=skew
ENV
S3_SAVED=""
teardown() {
  OTA_ENV_FILE="$SENV" bash "$HERE/down.sh" -v >/dev/null 2>&1 || true
  # Docker creates a directory for a missing bind-mount source: remove it before putting the file back.
  [ -d "$HERE/s3.json" ] && rmdir "$HERE/s3.json" 2>/dev/null
  [ -n "$S3_SAVED" ] && [ -f "$S3_SAVED" ] && mv -f "$S3_SAVED" "$HERE/s3.json"
  docker image rm -f ota-server:skew ota-dashboard:skew ota-caddy:skew >/dev/null 2>&1 || true
  rm -rf "$SENV" "$WORK"
}
trap teardown EXIT
fail=0; ok() { echo "✓ $1"; }; bad() { echo "✗ $1"; fail=1; }
dcs() { OTA_ENV_FILE="$SENV" bash -c '. "$0/lib.sh"; dc "$@"' "$HERE" "$@"; }
psqls() { dcs exec -T postgres psql -U postgres -d ota_server -tAc "$1"; }

echo "== an old backup: database migrated to all but the newest migration"
dcs down -v >/dev/null 2>&1 || true
docker tag ota-server:prod ota-server:skew
dcs up -d --wait --no-build postgres s3 >/dev/null
cp -R "$ROOT/server/drizzle" "$WORK/drizzle"
node -e '
  const fs = require("fs"), p = process.argv[1] + "/meta/_journal.json";
  const j = JSON.parse(fs.readFileSync(p)); const last = j.entries.pop();
  fs.writeFileSync(p, JSON.stringify(j)); fs.rmSync(process.argv[1] + "/" + last.tag + ".sql");' "$WORK/drizzle"
set -a; . "$SENV"; set +a
docker run --rm --network ota-skew_default -v "$WORK/drizzle:/app/drizzle:ro" \
  -e POSTGRES_SUPERUSER_URL="postgres://postgres:$POSTGRES_PASSWORD@postgres:5432/postgres" \
  -e OTA_OWNER_PASSWORD="$OTA_OWNER_PASSWORD" -e OTA_APP_PASSWORD="$OTA_APP_PASSWORD" \
  ota-server:skew node dist/db/init.js >/dev/null
B="$WORK/backup"; mkdir -p "$B/files"
dcs exec -T postgres pg_dump -U postgres -Fc ota_server > "$B/db.dump"
FULL=$(node -e 'console.log(require(process.argv[1]).entries.length)' "$ROOT/server/drizzle/meta/_journal.json")
echo "   old backup at $((FULL - 1)) of $FULL migrations"

echo "== fresh machine: wipe the stack, its images and s3.json, then restore"
dcs down -v >/dev/null
docker image rm -f ota-server:skew >/dev/null
S3_SAVED="$WORK/s3.json.saved"; mv "$HERE/s3.json" "$S3_SAVED"
if OTA_ENV_FILE="$SENV" bash "$HERE/restore.sh" "$B" > "$WORK/restore.log" 2>&1; then
  ok "restore.sh on a fresh machine (no images, no s3.json)"
else bad "restore.sh on a fresh machine: $(tail -3 "$WORK/restore.log" | tr '\n' ' ')"; fi
[ -f "$HERE/s3.json" ] && ok "s3.json recreated" || bad "s3.json missing"
[ -d "$HERE/s3.json" ] && rmdir "$HERE/s3.json" 2>/dev/null; mv -f "$S3_SAVED" "$HERE/s3.json"; S3_SAVED=""

level=$(psqls 'select count(*) from drizzle.__drizzle_migrations' 2>/dev/null || echo "?")
[ "$level" = "$FULL" ] && ok "restored database ends at $FULL migrations" || bad "migration level $level, want $FULL"
dcs run --rm --no-deps db-init > "$WORK/reinit.log" 2>&1 && ok "db-init re-runs cleanly after the restore" \
  || bad "db-init after restore: $(tail -2 "$WORK/reinit.log" | tr '\n' ' ')"
curl -fsS --max-time 10 http://api.ota-skew.localhost:8091/health/ready | grep -q '"ready"' \
  && ok "restored stack is ready" || bad "restored stack not ready"

echo "== restoring over a stack that holds data is refused"
if OTA_ENV_FILE="$SENV" bash "$HERE/restore.sh" "$B" > "$WORK/again.log" 2>&1; then
  bad "restore.sh over existing data succeeded"
else grep -qi "refus" "$WORK/again.log" && ok "refused: $(grep -i refus "$WORK/again.log" | head -1)" \
  || bad "failed, but not as a refusal: $(tail -2 "$WORK/again.log" | tr '\n' ' ')"; fi

echo "== backups are private"
D=$(OTA_ENV_FILE="$SENV" bash "$HERE/backup.sh")
perm() { stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"; }
[ "$(perm "$HERE/backups")" = 700 ] && ok "backups/ is 700" || bad "backups/ is $(perm "$HERE/backups")"
[ "$(perm "$D/db.dump")" = 600 ] && ok "db.dump is 600" || bad "db.dump is $(perm "$D/db.dump")"
rm -rf "$D"
exit $fail
