#!/usr/bin/env bash
# Shared helpers for the POC 2 harness: app control, engine logs, screenshots, server switches.
# Source it after setting PLATFORM=android|ios. See README.md.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SERVER_DIR="$ROOT/poc/rn-server"
UPDATES="${OTA_POC_UPDATES_DIR:-$SERVER_DIR/updates}"
EVIDENCE="${OTA_EVIDENCE_DIR:-$ROOT/docs/research/poc/poc-2-evidence}"
RUN_DIR="${OTA_RUN_DIR:-${TMPDIR:-/tmp}/ota-poc2-harness}"
OTA_PORT="${OTA_POC_PORT:-4200}"
PKG="dev.ota.example.rn"
IOS_UDID="${IOS_UDID:-2F6993CE-C92B-495B-BF36-582298DE90EC}"
ANDROID_APK="${ANDROID_APK:-$ROOT/examples/rn-app/android/app/build/outputs/apk/release/app-release.apk}"
IOS_APP="${IOS_APP:-$ROOT/examples/rn-app/ios/build/dd/Build/Products/Release-iphonesimulator/OtaRnExample.app}"
mkdir -p "$RUN_DIR" "$EVIDENCE"

log_note() { echo "[$(date +%H:%M:%S)] $*" >&2; }

# ---------- server ----------
server_start() {
  server_stop
  # `&` must apply to node itself (not a `cd && ...` list), so $! is the server's own pid.
  (cd "$SERVER_DIR" || exit 1
   OTA_POC_PORT="$OTA_PORT" OTA_POC_UPDATES_DIR="$UPDATES" nohup node src/main.ts >"$RUN_DIR/server.log" 2>&1 &
   echo $! >"$RUN_DIR/server.pid")
  for _ in $(seq 1 50); do
    curl -s -o /dev/null "http://127.0.0.1:$OTA_PORT/api/poc/fault" && return 0
    sleep 0.2
  done
  log_note "server did not start"; return 1
}
server_stop() {
  [ -f "$RUN_DIR/server.pid" ] && kill "$(cat "$RUN_DIR/server.pid")" 2>/dev/null
  rm -f "$RUN_DIR/server.pid"
  for _ in $(seq 1 25); do curl -s -o /dev/null "http://127.0.0.1:$OTA_PORT/api/poc/fault" || return 0; sleep 0.2; done
  log_note "ERROR: something still answers on port $OTA_PORT after server_stop"; return 1
}

# switch_set <key> <json-value>; switches_clear
switch_set() {
  python3 - "$UPDATES/state.json" "$1" "$2" <<'PY'
import json, os, sys
p, k, v = sys.argv[1], sys.argv[2], json.loads(sys.argv[3])
s = json.load(open(p)) if os.path.exists(p) else {}
if v is None: s.pop(k, None)
else: s[k] = v
os.makedirs(os.path.dirname(p), exist_ok=True)
json.dump(s, open(p, "w"))
PY
}
switches_clear() { rm -f "$UPDATES/state.json"; }
updates_wipe() { rm -rf "$UPDATES"; mkdir -p "$UPDATES"; }

# publish <label> [publish.sh options...] -> prints the update id
publish() { OTA_POC_UPDATES_DIR="$UPDATES" "$SERVER_DIR/scripts/publish.sh" "$@" --platform "$PLATFORM"; }

# ---------- app ----------
app_install_fresh() {
  if [ "$PLATFORM" = android ]; then
    adb uninstall "$PKG" >/dev/null 2>&1; adb install "$ANDROID_APK" >/dev/null
  else
    xcrun simctl uninstall "$IOS_UDID" "$PKG" 2>/dev/null; xcrun simctl install "$IOS_UDID" "$IOS_APP"
  fi
}
app_stop() {
  if [ "$PLATFORM" = android ]; then adb shell am force-stop "$PKG"
  else xcrun simctl terminate "$IOS_UDID" "$PKG" >/dev/null 2>&1; fi
}
# Cold launch; engine log lines from this launch on are read by launch_logs.
app_launch() {
  app_stop; sleep 1
  if [ "$PLATFORM" = android ]; then
    adb logcat -c
    # `logcat -c` does not reliably clear on Android 11, so launch_logs also reads only lines
    # written after this device time: the previous process's lines are >= 1 s older.
    LAUNCH_T0="$(adb shell "date '+%m-%d %H:%M:%S.000'" | tr -d '\r')"
    adb shell am start -n "$PKG/.MainActivity" >/dev/null
  else
    LAUNCH_T0="$(date '+%Y-%m-%d %H:%M:%S')"
    xcrun simctl launch "$IOS_UDID" "$PKG" >/dev/null
  fi
}
launch_logs() {
  if [ "$PLATFORM" = android ]; then
    adb logcat -d -T "$LAUNCH_T0" -s 'OTA:*' 'ReactNativeJS:*' 'AndroidRuntime:E' 2>/dev/null | grep -v '^---------'
  else
    xcrun simctl spawn "$IOS_UDID" log show --start "$LAUNCH_T0" --info --style compact \
      --predicate 'subsystem == "dev.ota.sdk"' 2>/dev/null |
      grep -v -e '^Timestamp' -e '^Filtering' -e 'getpwuid_r'
  fi
}
# wait_log <regex> <seconds>: 0 when a line from this launch matches
wait_log() {
  local end=$((SECONDS + $2))
  while [ $SECONDS -lt $end ]; do
    launch_logs | grep -Eq "$1" && return 0
    sleep 2
  done
  return 1
}
# The id the app rendered this launch ("embedded" for the built-in bundle), empty if none within $1 s.
rendered_id() {
  wait_log 'OTA_RENDERED id=' "${1:-25}" || { echo ""; return; }
  launch_logs | grep -Eo 'OTA_RENDERED id=[^ ]+' | tail -1 | cut -d= -f2
}
screenshot() {
  if [ "$PLATFORM" = android ]; then adb exec-out screencap -p >"$1"
  else xcrun simctl io "$IOS_UDID" screenshot "$1" >/dev/null 2>&1; fi
}
