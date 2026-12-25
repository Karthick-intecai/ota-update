#!/usr/bin/env bash
# POC 4 device runs on the Android emulator, against release-api on :4300.
# Usage: poc/release-api/demo/device-run.sh <expo|rn>
#   D1 release + install, D2 rollback, D3 re-release after rollback, all through ota-poc.
# Needs: the emulator booted, the app's release APK built (see poc-4-release-model.md), and
# `node poc/release-api/src/main.ts` running with OTA_PUBLIC_BASE_URL=http://127.0.0.1:4300.
# Devices reach the Mac through `adb reverse tcp:4300 tcp:4300` at 127.0.0.1 (set up below): on
# the API 37 emulator app traffic to 10.0.2.2 times out, and the Mac's LAN IP changes when it
# moves networks (both POC 4 findings). OTA_DEVICE_HOST overrides the host for other setups.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
WHICH="${1:?usage: device-run.sh <expo|rn>}"
HOST="${OTA_DEVICE_HOST:-127.0.0.1}"
[ "$HOST" = 127.0.0.1 ] && adb reverse tcp:4300 tcp:4300 >/dev/null
EVID="$ROOT/docs/research/poc/poc-4-evidence"
CSV="$ROOT/docs/research/poc/poc-4-results.csv"
CLI=(node "$ROOT/poc/ota-cli/src/main.ts")
LAUNCH_WAIT="${LAUNCH_WAIT:-60}"
SETTLE="${SETTLE:-15}"
MAX_LAUNCHES="${MAX_LAUNCHES:-3}"
mkdir -p "$EVID"
[ -f "$CSV" ] || echo "app,experiment,result,launches,release_id,evidence" >"$CSV"

case "$WHICH" in
  expo)
    PKG=dev.ota.poc.sdk58
    APK="$ROOT/poc/expo-apps/sdk-58/android/app/build/outputs/apk/release/app-release.apk"
    CFG="$ROOT/poc/release-api/demo/expo-demo.ota.json"
    LABEL_FILE="$ROOT/poc/expo-apps/sdk-58/App.tsx"
    LABEL_SED="s/^const LABEL = '[^']*';/const LABEL = '%s';/"
    # Each Expo release also carries a new badge image, so the client must fetch a non-bundle asset.
    BADGE="$ROOT/poc/expo-apps/sdk-58/assets/poc4-badge.png"
    LOG_TAGS=(-s 'dev.expo.updates:*' 'ReactNativeJS:*' 'AndroidRuntime:E')
    export OTA_POC_HOST="$HOST" OTA_POC_UPDATE_URL="http://$HOST:4300/expo/v1/expo-demo/manifest"
    ;;
  rn)
    PKG=dev.ota.example.rn
    APK="$ROOT/examples/rn-app/android/app/build/outputs/apk/release/app-release.apk"
    CFG="$ROOT/poc/release-api/demo/rn-demo.ota.json"
    LABEL_FILE="$ROOT/examples/rn-app/src/otaLabel.ts"
    LABEL_SED="s/^export const LABEL: string = '[^']*';/export const LABEL: string = '%s';/"
    LOG_TAGS=(-s 'OTA:*' 'ReactNativeJS:*' 'AndroidRuntime:E')
    ;;
  *) echo "usage: device-run.sh <expo|rn>" >&2; exit 2 ;;
esac

note() { echo "[$(date +%H:%M:%S)] $WHICH: $*" >&2; }

# The label file is edited only while a release is built, and always restored.
BADGE="${BADGE:-}"
cp "$LABEL_FILE" "$LABEL_FILE.poc4-orig"
[ -n "$BADGE" ] && cp "$BADGE" "$BADGE.poc4-orig"
restore() {
  [ -f "$LABEL_FILE.poc4-orig" ] && mv "$LABEL_FILE.poc4-orig" "$LABEL_FILE"
  [ -n "$BADGE" ] && [ -f "$BADGE.poc4-orig" ] && mv "$BADGE.poc4-orig" "$BADGE"
  return 0
}
trap restore EXIT

release_with_label() {
  # shellcheck disable=SC2059
  sed -i '' "$(printf "$LABEL_SED" "$1")" "$LABEL_FILE"
  grep -q "'$1'" "$LABEL_FILE" || { note "label edit failed"; exit 1; }
  [ -n "$BADGE" ] && python3 "$ROOT/poc/release-api/demo/make-png.py" "$BADGE" "$1"
  local id
  id="$("${CLI[@]}" release --config "$CFG" --platform android 2>>"$EVID/$WHICH-cli.log")"
  cp "$LABEL_FILE.poc4-orig" "$LABEL_FILE"
  [ -n "$BADGE" ] && cp "$BADGE.poc4-orig" "$BADGE"
  echo "$id"
}

ui_xml() {
  adb shell uiautomator dump /sdcard/poc4-ui.xml >/dev/null 2>&1 || true
  adb shell cat /sdcard/poc4-ui.xml 2>/dev/null
}

# A slow emulator shows "System UI isn't responding" dialogs over the app: press their Wait button.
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

# Cold start, wait until the app shows its BUNDLE line (up to LAUNCH_WAIT s), then give the
# background update check SETTLE s to download before the next cold start.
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

# expect_label <experiment> <label> <release id or -> : cold-launch until the screen shows it.
expect_label() {
  local exp="$1" label="$2" id="$3" n=0 text=""
  while [ "$n" -lt "$MAX_LAUNCHES" ]; do
    n=$((n + 1))
    cold_launch
    text="$(screen_text)"
    if grep -qx "BUNDLE: $label" <<<"$text"; then break; fi
    note "$exp launch $n: screen shows $(grep -m1 '^BUNDLE:' <<<"$text" || echo nothing)"
  done
  local base="$EVID/$WHICH-$exp"
  adb exec-out screencap -p >"$base.png"
  printf '%s\n' "$text" >"$base.screen.txt"
  adb logcat -d "${LOG_TAGS[@]}" >"$base.logcat.txt" 2>/dev/null || true
  local result=FAIL
  grep -qx "BUNDLE: $label" <<<"$text" && result=PASS
  # Expo shows the running update id; it must be the release the CLI created.
  if [ "$result" = PASS ] && [ "$WHICH" = expo ] && [ "$id" != - ]; then
    grep -qix "UPDATE: $id" <<<"$text" || result=FAIL
  fi
  echo "$WHICH,$exp,$result,$n,$id,docs/research/poc/poc-4-evidence/$(basename "$base").png" >>"$CSV"
  note "$exp: $result after $n launch(es) (label $label)"
}

note "fresh install of $APK"
adb uninstall "$PKG" >/dev/null 2>&1 || true
adb install "$APK" >/dev/null
# Start from no deployment for this runtime: a rollback is a no-op for an embedded launch.
"${CLI[@]}" rollback --config "$CFG" --platform android >/dev/null 2>>"$EVID/$WHICH-cli.log"
expect_label D0-embedded embedded -

ID1="$(release_with_label "p4-$WHICH-v1")"
note "D1 release $ID1"
expect_label D1-release "p4-$WHICH-v1" "$ID1"

"${CLI[@]}" rollback --config "$CFG" --platform android >/dev/null 2>>"$EVID/$WHICH-cli.log"
note "D2 rollback"
expect_label D2-rollback embedded -

ID3="$(release_with_label "p4-$WHICH-v2")"
note "D3 release $ID3"
expect_label D3-rerelease "p4-$WHICH-v2" "$ID3"
