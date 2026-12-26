#!/usr/bin/env bash
# Phase 2.4 device run: the stock SDK 58 Expo app against the real server (server/) on :4000, driven
# by the `ota` CLI (login, init, keys init, release --deploy, rollback). First run in Phase 2.3.
# Rows: D0 embedded, D1 release, D2 release as a bsdiff patch, D3 rollback, D4 release after rollback.
# Needs: infra up (postgres, s3, mail), the server running with PATCH_WORKER=on and its log in
# $SERVER_LOG, the Android emulator booted. Reaches the Mac through `adb reverse` (POC 4 finding).
# Usage: poc/expo-e2e/run.sh   (build the CLI first: pnpm --filter @ota/cli build)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
EVID="$ROOT/docs/research/poc/phase-2-4-cli-e2e"
CSV="$EVID/results.csv"
OTA=(node "$ROOT/cli/dist/index.js")
SESSION=(node "$ROOT/poc/expo-e2e/session.ts")
APP_DIR="$ROOT/poc/expo-apps/sdk-58"
APK="$APP_DIR/android/app/build/outputs/apk/release/app-release.apk"
PKG=dev.ota.poc.sdk58
LABEL_FILE="$APP_DIR/App.tsx"
SERVER_LOG="${SERVER_LOG:?set SERVER_LOG to the server log file}"
LAUNCH_WAIT="${LAUNCH_WAIT:-60}"
SETTLE="${SETTLE:-15}"
MAX_LAUNCHES="${MAX_LAUNCHES:-3}"
# The CLI's saved token lives in a temp config folder, never in the repo.
export XDG_CONFIG_HOME="$(mktemp -d "${TMPDIR:-/tmp}/ota-e2e-config.XXXXXX")"
mkdir -p "$EVID"
echo "experiment,result,launches,release_id,evidence" >"$CSV"

note() { echo "[$(date +%H:%M:%S)] $*" >&2; }

cp "$LABEL_FILE" "$LABEL_FILE.e2e-orig"
cp "$APP_DIR/.gitignore" "$APP_DIR/.gitignore.e2e-orig"
# ota init / keys init write ota.json, keys/ and a .gitignore line in the app: all removed afterwards.
cleanup() {
  [ -f "$LABEL_FILE.e2e-orig" ] && mv "$LABEL_FILE.e2e-orig" "$LABEL_FILE"
  [ -f "$APP_DIR/.gitignore.e2e-orig" ] && mv "$APP_DIR/.gitignore.e2e-orig" "$APP_DIR/.gitignore"
  rm -rf "$APP_DIR/keys" "$APP_DIR/ota.json" "$XDG_CONFIG_HOME"
}
trap cleanup EXIT

# release_with_label <label>: prints "<release id> <launch sha>".
release_with_label() {
  sed -i '' "s/^const LABEL = '[^']*';/const LABEL = '$1';/" "$LABEL_FILE"
  grep -q "'$1'" "$LABEL_FILE" || { note "label edit failed"; exit 1; }
  local out
  local id sha
  id="$(cd "$APP_DIR" && "${OTA[@]}" release --deploy production --message "$1" 2>>"$EVID/ota.log" | awk '{print $2}')" \
    || { note "ota release $1 failed (see ota.log)"; exit 1; }
  [ -n "$id" ] || { note "ota release $1 printed no release id (see ota.log)"; exit 1; }
  cp "$LABEL_FILE.e2e-orig" "$LABEL_FILE"
  sha="$(curl -sf -H "authorization: Bearer $TOKEN" "http://localhost:4000$APP_PATH/releases/$id" \
    | python3 -c 'import json,sys; print(next(f["sha256"] for f in json.load(sys.stdin)["files"] if f["role"]=="launch"))')"
  echo "$id $sha"
}

ui_xml() {
  adb shell uiautomator dump /sdcard/e2e-ui.xml >/dev/null 2>&1 || true
  adb shell cat /sdcard/e2e-ui.xml 2>/dev/null
}

dismiss_anr() {
  local xml="$1" b
  grep -q "isn't responding" <<<"$xml" || return 0
  b="$(grep -Eo 'text="Wait"[^>]*bounds="\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]"' <<<"$xml" | grep -Eo '[0-9]+' | tail -4 | tr '\n' ' ')"
  # shellcheck disable=SC2086
  set -- $b
  [ $# -eq 4 ] && adb shell input tap $(( ($1 + $3) / 2 )) $(( ($2 + $4) / 2 ))
  note "dismissed a not-responding dialog"
  sleep 2
}

screen_text() {
  local xml
  xml="$(ui_xml)"
  if grep -q "isn't responding" <<<"$xml"; then dismiss_anr "$xml"; xml="$(ui_xml)"; fi
  grep -Eo 'text="[^"]*"' <<<"$xml" | sed 's/^text="//; s/"$//'
}

cold_launch() {
  adb shell am force-stop "$PKG"
  sleep 1
  adb logcat -c
  adb shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
  local end=$((SECONDS + LAUNCH_WAIT))
  while [ $SECONDS -lt $end ]; do
    screen_text | grep -q '^BUNDLE:' && break
    sleep 3
  done
  sleep "$SETTLE"
}

# expect_label <experiment> <label> <release id or ->
expect_label() {
  local exp="$1" label="$2" id="$3" n=0 text=""
  while [ "$n" -lt "$MAX_LAUNCHES" ]; do
    n=$((n + 1))
    cold_launch
    text="$(screen_text)"
    grep -qx "BUNDLE: $label" <<<"$text" && break
    note "$exp launch $n: screen shows $(grep -m1 '^BUNDLE:' <<<"$text" || echo nothing)"
  done
  local base="$EVID/$exp"
  adb exec-out screencap -p >"$base.png"
  printf '%s\n' "$text" >"$base.screen.txt"
  adb logcat -d -s 'dev.expo.updates:*' 'ReactNativeJS:*' 'AndroidRuntime:E' >"$base.logcat.txt" 2>/dev/null || true
  local result=FAIL
  grep -qx "BUNDLE: $label" <<<"$text" && result=PASS
  if [ "$result" = PASS ] && [ "$id" != - ]; then
    grep -qix "UPDATE: $id" <<<"$text" || result=FAIL
  fi
  echo "$exp,$result,$n,$id,docs/research/poc/phase-2-4-cli-e2e/$exp.png" >>"$CSV"
  note "$exp: $result after $n launch(es) (label $label)"
}

# wait_patch <to sha>: until the patch job to that launch file is done (fails on dropped/failed).
wait_patch() {
  local st="" sql
  sql="select string_agg(status, ',') from patch_jobs where to_sha256 = '$1'"
  for _ in $(seq 1 60); do
    st=$(docker exec ota-postgres-1 psql -U ota -d ota_server -tAc "$sql")
    case "$st" in *done*) note "patch job: $st"; return 0 ;; *dropped*|*failed*) break ;; esac
    sleep 1
  done
  note "patch job not done: ${st:-none}"
  return 1
}

# A throwaway user approves `ota login` (the browser half), then everything else is the CLI.
STAMP="$(date +%s)"
COOKIE="$("${SESSION[@]}" signup "e2e-$STAMP@example.com")"
"${SESSION[@]}" org "$COOKIE" "e2e-$STAMP" shop
LOGIN_ERR="$EVID/ota-login.log"
"${OTA[@]}" login --server http://localhost:4000 --no-browser 2>"$LOGIN_ERR" &
LOGIN_PID=$!
CODE=""
for _ in $(seq 1 30); do
  CODE="$(grep -oE '[A-Z0-9]{4}-[A-Z0-9]{4}' "$LOGIN_ERR" | head -1 || true)"
  [ -n "$CODE" ] && break
  sleep 1
done
[ -n "$CODE" ] || { note "ota login printed no code"; exit 1; }
"${SESSION[@]}" approve "$COOKIE" "$CODE"
wait "$LOGIN_PID" || { note "ota login failed (see ota-login.log)"; exit 1; }
TOKEN="$(python3 -c 'import json,sys; print(next(iter(json.load(open(sys.argv[1])).values()))["token"])' "$XDG_CONFIG_HOME/ota/credentials.json")"

(cd "$APP_DIR" && "${OTA[@]}" init --org "e2e-$STAMP" --project shop --app sdk58 --create --platforms android \
  >"$EVID/ota-init.out" 2>"$EVID/ota-init.log") || { note "ota init failed"; exit 1; }
(cd "$APP_DIR" && "${OTA[@]}" keys init 2>"$EVID/ota-keys.log") || { note "ota keys init failed"; exit 1; }
APP_PATH="/v1/orgs/e2e-$STAMP/projects/shop/apps/sdk58"
UPDATE_URL="$(grep -oE 'http://[^"]+/manifest' "$EVID/ota-init.out")"
note "app $UPDATE_URL"
# The app config reads these (the same values ota init printed); releases export with the same config.
export OTA_POC_HOST=localhost OTA_POC_UPDATE_URL="$UPDATE_URL" OTA_POC_CERT=./keys/ota-main-certificate.pem
note "building the release APK for this app id (~10 min)"
# The update URL lives in android/app/src/main/AndroidManifest.xml, written by prebuild from
# the app config: Gradle alone keeps whatever URL the last prebuild wrote.
(cd "$APP_DIR" && npx expo prebuild --platform android --no-install >"$EVID/prebuild.log" 2>&1)
(cd "$APP_DIR" && "${OTA[@]}" doctor >"$EVID/ota-doctor.out" 2>&1) || note "ota doctor reported problems (see ota-doctor.out)"
grep -q "$UPDATE_URL" "$APP_DIR/android/app/src/main/AndroidManifest.xml" \
  || { note "prebuild did not write the update URL"; exit 1; }
(cd "$APP_DIR/android" && ./gradlew assembleRelease -q >"$EVID/gradle.log" 2>&1)
adb reverse tcp:4000 tcp:4000 >/dev/null
adb uninstall "$PKG" >/dev/null 2>&1 || true
adb install "$APK" >/dev/null
expect_label D0-embedded embedded -

OUT="$(release_with_label e2e-v1)"; read -r ID1 _ <<<"$OUT"
note "D1 release $ID1"
expect_label D1-release e2e-v1 "$ID1"

OUT="$(release_with_label e2e-v2)"; read -r ID2 SHA2 <<<"$OUT"
note "D2 release $ID2"
before=$(grep -c "226 bsdiff $SHA2" "$SERVER_LOG" || true)
if wait_patch "$SHA2"; then
  expect_label D2-patch e2e-v2 "$ID2"
  after=$(grep -c "226 bsdiff $SHA2" "$SERVER_LOG" || true)
  if [ "$after" -gt "$before" ]; then
    note "D2: server sent the launch file as a bsdiff patch"
    grep "226 bsdiff $SHA2" "$SERVER_LOG" | tail -1 >"$EVID/D2-patch.server.txt"
  else
    note "D2: no 226 in the server log"
    sed -i '' 's/^D2-patch,PASS/D2-patch,FAIL (no 226)/' "$CSV"
  fi
else
  echo "D2-patch,FAIL (patch not built),0,$ID2," >>"$CSV"
fi

(cd "$APP_DIR" && "${OTA[@]}" rollback >>"$EVID/ota.out" 2>>"$EVID/ota.log")
note "D3 rollback"
expect_label D3-rollback embedded -

OUT="$(release_with_label e2e-v3)"; read -r ID4 _ <<<"$OUT"
note "D4 release $ID4"
expect_label D4-rerelease e2e-v3 "$ID4"
cat "$CSV"
