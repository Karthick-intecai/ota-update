#!/usr/bin/env bash
# Phase 2.3 device run: the stock SDK 58 Expo app against the real server (server/) on :4000.
# Rows: D0 embedded, D1 release, D2 release as a bsdiff patch, D3 rollback, D4 release after rollback.
# Needs: infra up (postgres, s3, mail), the server running with PATCH_WORKER=on and its log in
# $SERVER_LOG, the Android emulator booted. Reaches the Mac through `adb reverse` (POC 4 finding).
# Usage: poc/expo-e2e/run.sh            (BUILD=0 skips the APK build when it already has this app id)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
EVID="$ROOT/docs/research/poc/phase-2-3-expo-e2e"
CSV="$EVID/results.csv"
PUB=(node "$ROOT/poc/expo-e2e/publish.ts")
APP_DIR="$ROOT/poc/expo-apps/sdk-58"
APK="$APP_DIR/android/app/build/outputs/apk/release/app-release.apk"
PKG=dev.ota.poc.sdk58
LABEL_FILE="$APP_DIR/App.tsx"
SERVER_LOG="${SERVER_LOG:?set SERVER_LOG to the server log file}"
LAUNCH_WAIT="${LAUNCH_WAIT:-60}"
SETTLE="${SETTLE:-15}"
MAX_LAUNCHES="${MAX_LAUNCHES:-3}"
export E2E_STATE="${E2E_STATE:-${TMPDIR:-/tmp}/ota-expo-e2e.json}"  # holds a session cookie: never in the repo
mkdir -p "$EVID"
echo "experiment,result,launches,release_id,evidence" >"$CSV"

note() { echo "[$(date +%H:%M:%S)] $*" >&2; }

cp "$LABEL_FILE" "$LABEL_FILE.e2e-orig"
trap '[ -f "$LABEL_FILE.e2e-orig" ] && mv "$LABEL_FILE.e2e-orig" "$LABEL_FILE"' EXIT

# release_with_label <label>: prints "<release id> <launch sha>".
release_with_label() {
  sed -i '' "s/^const LABEL = '[^']*';/const LABEL = '$1';/" "$LABEL_FILE"
  grep -q "'$1'" "$LABEL_FILE" || { note "label edit failed"; exit 1; }
  local out
  out="$("${PUB[@]}" release 2>>"$EVID/publish.log")" || { note "release $1 failed (see publish.log)"; exit 1; }
  cp "$LABEL_FILE.e2e-orig" "$LABEL_FILE"
  echo "$out"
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
  echo "$exp,$result,$n,$id,docs/research/poc/phase-2-3-expo-e2e/$exp.png" >>"$CSV"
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

# BUILD=0 reuses the app in $E2E_STATE and the APK already built for it.
if [ "${BUILD:-1}" = 1 ]; then
  PID="$("${PUB[@]}" setup 2>>"$EVID/publish.log")"
else
  PID="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["publicId"])' "$E2E_STATE")"
fi
note "app $PID"
# The export for each release reads the same app config as the APK build.
export OTA_POC_HOST=localhost OTA_POC_UPDATE_URL="http://localhost:4000/v1/expo/$PID/manifest"
if [ "${BUILD:-1}" = 1 ]; then
  note "building the release APK for this app id (~10 min)"
  # The update URL lives in android/app/src/main/AndroidManifest.xml, written by prebuild from
  # the app config: Gradle alone keeps whatever URL the last prebuild wrote.
  (cd "$APP_DIR" && npx expo prebuild --platform android --no-install >"$EVID/prebuild.log" 2>&1)
  grep -q "/v1/expo/$PID/manifest" "$APP_DIR/android/app/src/main/AndroidManifest.xml" \
    || { note "prebuild did not write the update URL"; exit 1; }
  (cd "$APP_DIR/android" && ./gradlew assembleRelease -q >"$EVID/gradle.log" 2>&1)
fi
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

"${PUB[@]}" rollback 2>>"$EVID/publish.log"
note "D3 rollback"
expect_label D3-rollback embedded -

OUT="$(release_with_label e2e-v3)"; read -r ID4 _ <<<"$OUT"
note "D4 release $ID4"
expect_label D4-rerelease e2e-v3 "$ID4"
cat "$CSV"
