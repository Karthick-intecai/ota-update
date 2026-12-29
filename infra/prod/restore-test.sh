#!/usr/bin/env bash
# Proves backups restore, into a throwaway stack (project ota-restore, api.ota-restore.localhost:8090,
# its own volumes and subnet) that is torn down afterwards, whatever happens.
#
#   restore-test.sh            Local: seeds the running stack (user + release), backs it up, restores,
#                              checks the release file and that the user signs in. Needs
#                              `pnpm --filter @ota/cli build`. Don't run it on the live VM (it seeds).
#   restore-test.sh --latest   Safe on the live VM: restores the newest existing backup, creates
#                              nothing, and checks the row counts against its manifest and every
#                              release file's sha256. At a terminal it also asks for 2 unseal shares
#                              and checks the restored key safe signs with a managed key exactly as
#                              recorded; without a terminal (cron) it skips that check and says so.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
mode=${1:-seeded}
BACKUPS=${OTA_BACKUP_DIR:-$HERE/backups}
# --latest --if-due (cron tries hourly): runs only when a backup exists and no restore test passed
# in the last 7 days (backups/.restore-test-ok marks a pass).
due=false; [ "${2:-}" = --if-due ] && due=true
if $due; then
  [ -n "$(ls -1d "$BACKUPS"/*/ 2>/dev/null)" ] || exit 0
  [ -z "$(find "$BACKUPS/.restore-test-ok" -mtime -7 2>/dev/null)" ] || exit 0
fi

if [ "$mode" = --latest ]; then
  BACKUP=$(ls -1d "$BACKUPS"/*/ 2>/dev/null | sort | tail -1)
  [ -n "$BACKUP" ] || { echo "no backup in $BACKUPS" >&2; exit 1; }
  BACKUP=${BACKUP%/}
else
  ( . "$HERE/lib.sh"
    echo "== seed $PROJECT"
    node seed.mjs "http://api.$OTA_DOMAIN:$OTA_HTTP_PORT" "http://app.$OTA_DOMAIN:$OTA_HTTP_PORT" \
      "http://127.0.0.1:$OTA_MAIL_UI_PORT" > "$HERE/.seed.json" )
  echo "== backup"
  BACKUP=$(bash "$HERE/backup.sh") || [ $? = 2 ]
  BACKUP=$(echo "$BACKUP" | tail -1)
fi
echo "backup: $BACKUP"

# The throwaway stack: the same secrets (the dump needs OTA_SECRET_KEY, the key safe its tokens),
# its own name, port and subnet. Never the tunnel (it would serve live traffic), never real email,
# never the off-site copy.
RENV=$(mktemp "${TMPDIR:-/tmp}/ota-restore-env.XXXXXX")
chmod 600 "$RENV"
grep -vE '^(OTA_PROJECT|OTA_DOMAIN|OTA_HTTP_PORT|OTA_PUBLIC_SCHEME|OTA_PUBLIC_PORT_SUFFIX|OTA_MAIL_UI_PORT|OTA_SUBNET|OTA_TUNNEL_IP|TUNNEL_TOKEN|SMTP_URL|MAIL_FROM|OTA_OFFSITE_REMOTE|OTA_DELIVERY_URL)=' \
  "${OTA_ENV_FILE:-$HERE/.env.prod}" > "$RENV"
cat >> "$RENV" <<ENV
OTA_PROJECT=ota-restore
OTA_DOMAIN=ota-restore.localhost
OTA_PUBLIC_SCHEME=http
OTA_HTTP_PORT=8090
OTA_PUBLIC_PORT_SUFFIX=:8090
OTA_MAIL_UI_PORT=8027
OTA_SUBNET=172.31.251.0/24
OTA_TUNNEL_IP=172.31.251.10
TUNNEL_TOKEN=
SMTP_URL=smtp://mail:1025
ENV
teardown() {
  OTA_ENV_FILE="$RENV" bash "$HERE/down.sh" -v >/dev/null 2>&1 || true
  rm -f "$RENV"; [ "$mode" = --latest ] || rm -f "$HERE/.seed.json"
}
trap teardown EXIT
OTA_ENV_FILE="$RENV" bash "$HERE/down.sh" -v >/dev/null 2>&1 || true

echo "== restore into ota-restore"
OTA_RESTORE_NO_BUILD=1 OTA_ENV_FILE="$RENV" bash "$HERE/restore.sh" "$BACKUP"

echo "== checks"
API=http://api.ota-restore.localhost:8090
fail=0
if [ "$mode" != --latest ]; then
  read -r APP SHA EMAIL PASS < <(node -e '
    const s = require(process.argv[1]); console.log(s.appId, s.launchSha, s.email, s.password)' "$HERE/.seed.json")
  got=$(curl -fsS "$API/v1/assets/$APP/$SHA" | shasum -a 256 | cut -d' ' -f1)
  [ "$got" = "$SHA" ] && echo "✓ restored release file downloads with sha256 $SHA" || { echo "✗ file sha256 $got != $SHA"; fail=1; }
  status=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/api/auth/sign-in/email" \
    -H 'content-type: application/json' -H 'origin: http://app.ota-restore.localhost:8090' \
    --data "{\"email\":\"$EMAIL\",\"password\":\"$PASS\"}")
  [ "$status" = 200 ] && echo "✓ restored user signs in" || { echo "✗ sign-in answered $status"; fail=1; }
  [ $fail = 0 ] && echo "✓ restore test passed" || { echo "✗ restore test failed"; exit 1; }
  exit 0
fi

# --latest: everything comes from the backup itself and the throwaway stack.
OTA_ENV_FILE="$RENV" . "$HERE/lib.sh"
count() { dc exec -T postgres psql -U postgres -d ota_server -tAc "$1" </dev/null; }
want() { python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["counts"][sys.argv[2]])' "$BACKUP/manifest.json" "$1"; }
for pair in 'users|select count(*) from "user"' 'apps|select count(*) from apps' \
  "releases|select count(*) from releases where status = 'committed'" \
  "recoveryKeys|select count(*) from recovery_keys where status = 'active'" \
  "managedKeys|select count(*) from app_keys where custody = 'managed' and status = 'active'"; do
  name=${pair%%|*}; got=$(count "${pair#*|}"); exp=$(want "$name")
  [ "$got" = "$exp" ] && echo "✓ $name: $got" || { echo "✗ $name: $got, backup says $exp"; fail=1; }
done
# Every release file comes back byte for byte (rclone compares sha256 sums both sides).
if rclone_s3 -v "$BACKUP/files:/data:ro" "$RCLONE_IMAGE" check /data s3:ota-artifacts --one-way --download --quiet; then
  echo "✓ release files: $(find "$BACKUP/files" -type f | wc -l | tr -d ' ') match"
else echo "✗ release files differ"; fail=1; fi

if [ -f "$BACKUP/openbao.snap" ]; then
  if [ -t 0 ]; then
    if ! bash "$HERE/unseal.sh"; then
      echo "✗ restored key safe did not unseal"; fail=1
    else
    # One managed key: the restored safe's public key must equal the one the database recorded.
    row=$(count "select k.app_id || ' ' || k.key_id from app_keys k where k.custody = 'managed' and k.status = 'active' limit 1")
    if [ -n "$row" ]; then
      app=${row% *}; key=${row#* }
      pem=$(count "select public_key_pem from app_keys where app_id = '$app' and key_id = '$key'")
      safe=$(printf '%s\n' "$OTA_KEY_SAFE_TOKEN" | bao_as read -format=json "transit/keys/app-$app-$key" |
        python3 -c 'import json,sys;print(json.load(sys.stdin)["data"]["keys"]["1"]["public_key"])')
      # Ed25519: OpenBao gives the raw 32 bytes (base64); RSA (Expo): a PEM.
      same=$(PEM=$pem SAFE=$safe node -e '
        const c = require("crypto"), spki = (k) => c.createPublicKey(k).export({ type: "spki", format: "der" });
        const rec = spki(process.env.PEM), safe = process.env.SAFE.trim();
        const ok = safe.includes("BEGIN") ? spki(safe).equals(rec) : rec.subarray(rec.length - 32).toString("base64") === safe;
        console.log(ok ? "yes" : "no")')
      [ "$same" = yes ] && echo "✓ key safe restored: managed key $key holds the recorded public key" || { echo "✗ key safe key differs from the record"; fail=1; }
    else echo "- no managed key in this backup: key safe unsealed, nothing to compare"; fi
    fi
  else
    echo "- key safe check skipped (no terminal for the unseal shares); run restore-test.sh --latest by hand to include it"
  fi
else
  echo "- this backup has no openbao.snap"
fi
[ $fail = 0 ] || { echo "✗ restore test failed"; exit 1; }
echo "✓ restore test passed"
! $due || touch "$BACKUPS/.restore-test-ok"
