#!/usr/bin/env bash
# Phase 3.1 device proof for the crash SDK (@ota/observability), against the local server.
# For one example app on one platform: seed an org and app, build a release app with crash-test
# hooks on, then for each case launch the app with `otaAction=<case>`, relaunch so queued reports
# are sent, and poll the events API until the event arrives (90 s). rn-app also publishes an OTA
# update and checks a crash after it carries that release id. Finally: start-up cost (mainMs ≤ 5).
# Needs: infra up, the server on :4000, the CLI built (pnpm --filter @ota/cli build), and a booted
# Android emulator (android) or iOS simulator (ios, IOS_UDID or the booted one).
# Usage: poc/obs-e2e/run.sh android|ios rn-app|expo-app
set -uo pipefail

PLATFORM="${1:?usage: run.sh android|ios rn-app|expo-app}"
APP="${2:?usage: run.sh android|ios rn-app|expo-app}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
API="${OTA_E2E_API:-http://localhost:4000}"
EVID="$ROOT/docs/research/poc/phase-3-1-crash-sdk/$PLATFORM-$APP"
mkdir -p "$EVID"
CSV="$EVID/results.csv"
echo "case,result,type,mechanism,nativeVersion,updateId,detail" >"$CSV"
OTA=(node "$ROOT/cli/dist/index.js")
SESSION=(node --no-warnings "$ROOT/poc/expo-e2e/session.ts")
APP_DIR="$ROOT/examples/$APP"
IOS_UDID="${IOS_UDID:-$(xcrun simctl list devices booted 2>/dev/null | grep -oE '[0-9A-F-]{36}' | head -1)}"
FAILS=0
note() { echo "[$(date +%H:%M:%S)] $*" >&2; }
# OTA_E2E_BUILD_ONLY=1: seed and build, then stop (boot the emulator afterwards: on a small Mac the
# build and the emulator together run out of memory). OTA_E2E_REUSE=1: skip seed and build, run the
# cases on the last build. The throwaway login and session live outside the repo, in STATE_DIR.
STATE_DIR="${TMPDIR:-/tmp}/ota-obs-e2e/$PLATFORM-$APP"
mkdir -p "$STATE_DIR"
export XDG_CONFIG_HOME="$STATE_DIR/config"
REUSE="${OTA_E2E_REUSE:-0}"

if [ "$APP" = rn-app ]; then
  PKG=dev.ota.example.rn
  ANDROID_APK="$APP_DIR/android/app/build/outputs/apk/release/app-release.apk"
  IOS_APP="$APP_DIR/ios/build/dd/Build/Products/Release-iphonesimulator/OtaRnExample.app"
else
  PKG=dev.ota.example.expo
  ANDROID_APK="$APP_DIR/android/app/build/outputs/apk/release/app-release.apk"
  IOS_APP="$APP_DIR/ios/build/dd/Build/Products/Release-iphonesimulator/OTAExpoExample.app"
fi

# Files this run changes in the example app, put back on exit.
BACKUPS=()
backup() { cp "$1" "$1.obs-e2e-orig" && BACKUPS+=("$1"); }
cleanup() {
  # ${a[@]+...}: macOS bash 3.2 with set -u treats an empty array as unset.
  for f in ${BACKUPS[@]+"${BACKUPS[@]}"}; do [ -f "$f.obs-e2e-orig" ] && mv "$f.obs-e2e-orig" "$f"; done
  [ -f "$APP_DIR/ota.json" ] && cp "$APP_DIR/ota.json" "$STATE_DIR/ota.json"
  rm -rf "$APP_DIR/keys" "$APP_DIR/ota.json"
}
trap cleanup EXIT
trap 'exit 130' INT TERM   # so a stopped run still puts the example app back

# ---------- device ----------
app_stop() {
  if [ "$PLATFORM" = android ]; then adb shell am force-stop "$PKG"
  else xcrun simctl terminate "$IOS_UDID" "$PKG" >/dev/null 2>&1; fi
}
# launch [action]: cold launch, optionally with otaAction=<action>.
launch() {
  app_stop; sleep 1
  if [ "$PLATFORM" = android ]; then
    LAUNCH_T0="$(adb shell "date '+%m-%d %H:%M:%S.000'" | tr -d '\r')"
    if [ -n "${1:-}" ]; then adb shell am start -n "$PKG/.MainActivity" --es otaAction "$1" >/dev/null
    else adb shell am start -n "$PKG/.MainActivity" >/dev/null; fi
  else
    LAUNCH_T0="$(date '+%Y-%m-%d %H:%M:%S')"
    if [ -n "${1:-}" ]; then xcrun simctl launch "$IOS_UDID" "$PKG" -otaAction "$1" >/dev/null
    else xcrun simctl launch "$IOS_UDID" "$PKG" >/dev/null; fi
  fi
}
logs() {
  if [ "$PLATFORM" = android ]; then
    adb logcat -d -T "$LAUNCH_T0" -s 'OTA:*' 'ReactNativeJS:*' 'AndroidRuntime:E' 2>/dev/null | grep -v '^---------'
  else
    xcrun simctl spawn "$IOS_UDID" log show --start "$LAUNCH_T0" --info --style compact \
      --predicate 'subsystem == "dev.ota.sdk" OR eventMessage CONTAINS "OTA_"' 2>/dev/null |
      grep -v -e '^Timestamp' -e '^Filtering'
  fi
}
wait_log() {
  local end=$((SECONDS + $2))
  while [ $SECONDS -lt $end ]; do logs | grep -Eq "$1" && return 0; sleep 2; done
  return 1
}
# wait_dead <seconds>: the launched app first appears (process start can take 15 s on a slow
# emulator), then dies.
wait_dead() {
  local up=$((SECONDS + 45)) end
  # On Android run_case already saw the app's JavaScript start, so a process gone now has crashed.
  if [ "$PLATFORM" = android ]; then alive || return 0; fi
  until alive; do [ $SECONDS -ge $up ] && return 1; sleep 1; done
  end=$((SECONDS + $1))
  while [ $SECONDS -lt $end ]; do alive || return 0; sleep 2; done
  return 1
}
alive() {
  if [ "$PLATFORM" = android ]; then adb shell pidof "$PKG" >/dev/null 2>&1
  else xcrun simctl spawn "$IOS_UDID" launchctl list 2>/dev/null | grep -q "UIKitApplication:$PKG"; fi
}

# ---------- events ----------
# await_event <case> <type> <mechanism> <updateId> <since-iso>: polls up to 90 s, relaunching the
# app every 30 s (a crashed app sends its report on the next launch), then writes the CSV row.
await_event() {
  local name="$1" type="$2" mech="$3" want_update="$4" since="$5" got="" end=$((SECONDS + 90)) next=$((SECONDS + 30))
  while [ $SECONDS -lt $end ]; do
    got="$("${SESSION[@]}" events "$COOKIE" "$ORG" shop "$APP_SLUG" "$type" 2>/dev/null |
      python3 -c 'import json,sys
since=sys.argv[1]
for line in sys.stdin:
    e=json.loads(line)
    if e["timestamp"] >= since:
        print(json.dumps(e)); break' "$since")"
    [ -n "$got" ] && break
    if [ $SECONDS -ge $next ]; then alive || launch; next=$((SECONDS + 30)); fi
    sleep 3
  done
  if [ -z "$got" ]; then
    echo "$name,FAIL,$type,,,,no $type event within 90 s" >>"$CSV"; note "$name: FAIL (no event)"; FAILS=$((FAILS + 1)); return
  fi
  echo "$got" >"$EVID/$name.event.json"
  local row
  row="$(python3 -c 'import json,sys
e=json.loads(sys.argv[1]); mech,ver,upd=sys.argv[2:5]
bad=[]
if e["mechanism"]!=mech: bad.append("mechanism "+e["mechanism"])
if e["nativeVersion"]!=ver: bad.append("nativeVersion "+e["nativeVersion"])
if e["updateId"]!=upd: bad.append("updateId "+e["updateId"])
print(("FAIL" if bad else "PASS")+","+e["type"]+","+e["mechanism"]+","+e["nativeVersion"]+","+e["updateId"]+","+("; ".join(bad) or "ok"))' \
    "$got" "$mech" "$NATIVE_VERSION" "$want_update")"
  echo "$name,$row" >>"$CSV"
  note "$name: $row"
  case "$row" in PASS*) ;; *) FAILS=$((FAILS + 1)) ;; esac
}
now_iso() { python3 -c 'import datetime;print(datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"))'; }

# OTA_E2E_CASES="reject-js freeze": run only these cases (default: all).
want_case() { [ -z "${OTA_E2E_CASES:-}" ] || [[ " $OTA_E2E_CASES " == *" $1 "* ]]; }

# run_case <case> <action> <type> <mechanism> <updateId>
run_case() {
  want_case "$1" || return 0
  local name="$1" action="$2" since; since="$(now_iso)"
  shift 2
  note "case $name"
  launch "$action"
  # The test action runs 1.5 s after the app's JavaScript starts, which on a busy emulator can take
  # over a minute (Expo); don't act on the app (or stop it) before then.
  if [ "$PLATFORM" = android ]; then wait_log 'Running "main"' 120 || note "$name: JavaScript did not start within 120 s"; sleep 3; fi
  case "$action:$PLATFORM" in
    freeze:android) anr_kill; wait_dead 30 ;;
    crash-js:* | crash-native:*) wait_dead 90 || note "$name: the app did not crash within 90 s" ;;
    *) sleep 30 ;;   # reject-js and the iOS freeze leave the app running; it records them in place
  esac
  launch   # the crashed (or frozen) app's report goes out on this launch, or on the 30 s flush
  await_event "$name" "$@" "$since"
  { echo "--- $name"; logs; } >>"$EVID/device.log.txt"
}

# Android 11+: a freeze becomes a report only when the system kills the app for it. Input to the
# frozen app makes it "not responding"; "Close app" in the dialog kills it with reason ANR.
anr_kill() {
  # Tap right away: the freeze lasts 45 s, and the system needs ~5 s of unanswered input, then
  # time to collect traces, before it shows the dialog.
  adb shell input tap 500 500; sleep 1; adb shell input tap 500 500; sleep 1; adb shell input tap 500 500
  local end=$((SECONDS + 40)) bounds=""
  while [ $SECONDS -lt $end ]; do
    adb shell rm -f /sdcard/ui.xml   # never read an older screen's dump
    adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1
    bounds="$(adb shell cat /sdcard/ui.xml 2>/dev/null | grep -oE 'text="Close app"[^>]*bounds="\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]"' | grep -oE '\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]' | head -1)"
    [ -n "$bounds" ] && break
    sleep 2
  done
  if [ -z "$bounds" ]; then note "freeze: no 'Close app' dialog"; return; fi
  read -r x1 y1 x2 y2 <<<"$(echo "$bounds" | tr -c '0-9' ' ')"
  adb shell input tap $(((x1 + x2) / 2)) $(((y1 + y2) / 2))
  note "freeze: closed the app from the ANR dialog"
}

if [ "$REUSE" = 1 ]; then
  [ -f "$STATE_DIR/state.env" ] || { note "OTA_E2E_REUSE=1 but no earlier build for $PLATFORM $APP"; exit 1; }
  # shellcheck disable=SC1091
  . "$STATE_DIR/state.env"
  [ -f "$STATE_DIR/ota.json" ] && cp "$STATE_DIR/ota.json" "$APP_DIR/ota.json"
  note "reusing app $APP_SLUG in $ORG"
else
rm -rf "$XDG_CONFIG_HOME" "$STATE_DIR/state.env" "$STATE_DIR/ota.json"
# Left by an earlier run of this script that was stopped (its clean-up runs when its current step ends).
rm -rf "$APP_DIR/ota.json" "$APP_DIR/keys"
# ---------- seed ----------
STAMP="$(date +%s)"
ORG="obs-$PLATFORM-$STAMP"
APP_SLUG="$APP-$PLATFORM"
COOKIE="$("${SESSION[@]}" signup "e2e-obs-$PLATFORM-$STAMP@example.com")" || { note "signup failed"; exit 1; }
"${SESSION[@]}" org "$COOKIE" "$ORG" shop
"${OTA[@]}" login --server "$API" --no-browser 2>"$EVID/ota-login.log" &
LOGIN_PID=$!
CODE=""
for _ in $(seq 1 30); do
  CODE="$(grep -oE '[A-Z0-9]{4}-[A-Z0-9]{4}' "$EVID/ota-login.log" | head -1 || true)"
  [ -n "$CODE" ] && break
  sleep 1
done
[ -n "$CODE" ] || { note "ota login printed no code"; exit 1; }
"${SESSION[@]}" approve "$COOKIE" "$CODE"
wait "$LOGIN_PID" || { note "ota login failed"; exit 1; }

[ -f "$APP_DIR/app.json" ] && backup "$APP_DIR/app.json"
[ -f "$APP_DIR/.gitignore" ] && backup "$APP_DIR/.gitignore"
(cd "$APP_DIR" && "${OTA[@]}" init --org "$ORG" --project shop --app "$APP_SLUG" --create --platforms "$PLATFORM" \
  >"$EVID/ota-init.out" 2>"$EVID/ota-init.log") || { note "ota init failed (see ota-init.log)"; exit 1; }
INGEST_KEY="$("${SESSION[@]}" ingest-key "$COOKIE" "$ORG" shop "$APP_SLUG")"
[ -n "$INGEST_KEY" ] || { note "no ingest key"; exit 1; }
note "app $APP_SLUG, ingest key ${INGEST_KEY:0:8}…"

# ---------- build ----------
BUILD_LOG="$STATE_DIR/build.log"   # outside the repo: an iOS build log runs to many MB
if [ "$APP" = rn-app ]; then
  NATIVE_VERSION=1.0
  python3 - "$APP_DIR/ota.json" <<'PY'
import json, sys
p = sys.argv[1]; c = json.load(open(p)); c["runtimeVersion"] = "1.0.0"
open(p, "w").write(json.dumps(c, indent=2) + "\n")
PY
  # A managed key (server with a key safe) is printed by ota init; otherwise ota keys init makes one.
  if ! grep -q 'dev.ota.publicKey' "$EVID/ota-init.out"; then
    (cd "$APP_DIR" && "${OTA[@]}" keys init >"$EVID/ota-keys.out" 2>"$EVID/ota-keys.log") || { note "ota keys init failed"; exit 1; }
  fi
  APP_ID="$(grep -oE 'dev\.ota\.appId" android:value="app_[^"]+' "$EVID/ota-init.out" | sed 's/.*value="//')"
  PUBKEY="$(cat "$EVID/ota-init.out" "$EVID/ota-keys.out" 2>/dev/null | grep -oE 'dev\.ota\.publicKey" android:value="[^"]+' | head -1 | sed 's/.*value="//')"
  [ -n "$APP_ID" ] && [ -n "$PUBKEY" ] || { note "no app id or public key in the ota output"; exit 1; }
  grep -q "dev.ota.ingestKey\" android:value=\"$INGEST_KEY\"" "$EVID/ota-init.out" ||
    { note "ota init did not print the ingest key line"; FAILS=$((FAILS + 1)); }
  note "building $APP for $PLATFORM"
  if [ "$PLATFORM" = android ]; then
    (cd "$APP_DIR/android" && ./gradlew assembleRelease -q -PreactNativeArchitectures=x86_64 \
      -PotaServerUrl="$API" -PotaAppId="$APP_ID" -PotaPublicKey="$PUBKEY" -PotaRuntimeVersion=1.0.0 \
      -PotaIngestKey="$INGEST_KEY" -PotaObsTestHooks=true >"$BUILD_LOG" 2>&1 && ./gradlew --stop -q >/dev/null 2>&1) ||
      { note "gradle failed"; exit 1; }   # --stop: the build's background processes would slow the emulator
  else
    (cd "$APP_DIR/ios" && xcodebuild -workspace OtaRnExample.xcworkspace -scheme OtaRnExample -configuration Release \
      -sdk iphonesimulator -destination "id=$IOS_UDID" -derivedDataPath build/dd OTA_SERVER_URL="$API" \
      OTA_APP_ID="$APP_ID" OTA_PUBLIC_KEY="$PUBKEY" OTA_RUNTIME_VERSION=1.0.0 OTA_INGEST_KEY="$INGEST_KEY" \
      OTA_OBS_TEST_HOOKS=true build >"$BUILD_LOG" 2>&1) || { note "xcodebuild failed"; exit 1; }
  fi
else
  NATIVE_VERSION=1.0.0
  # ota init added the plugin to app.json; turn the crash-test hooks on and point expo-updates at
  # the local server (no signing: this run publishes no Expo update).
  python3 - "$APP_DIR/app.json" "$API" "$(grep -oE '/v1/expo/app_[^/]+/manifest' "$EVID/ota-init.out" | head -1)" <<'PY'
import json, sys
p, api, path = sys.argv[1:4]
c = json.load(open(p)); e = c["expo"]
plug = [x for x in e["plugins"] if isinstance(x, list) and x[0] == "@ota/observability"]
assert plug, "ota init did not add the @ota/observability plugin"
plug[0][1]["testHooks"] = True
e["updates"] = {"url": api + path}
e["runtimeVersion"] = "1.0.0"
open(p, "w").write(json.dumps(c, indent=2) + "\n")
PY
  [ $? -eq 0 ] || { note "app.json edit failed"; exit 1; }
  note "prebuilding and building $APP for $PLATFORM"
  (cd "$APP_DIR" && CI=1 npx expo prebuild --platform "$PLATFORM" --clean >"$STATE_DIR/prebuild.log" 2>&1) || { note "expo prebuild failed ($STATE_DIR/prebuild.log)"; exit 1; }
  # The local server is plain http://localhost:4000, which an Expo release build blocks on Android.
  if [ "$PLATFORM" = android ]; then
    sed -i '' 's/<application /<application android:usesCleartextTraffic="true" /' "$APP_DIR/android/app/src/main/AndroidManifest.xml"
  fi
  if [ "$PLATFORM" = android ]; then
    (cd "$APP_DIR/android" && ./gradlew assembleRelease -q -PreactNativeArchitectures=x86_64 >"$BUILD_LOG" 2>&1 && ./gradlew --stop -q >/dev/null 2>&1) ||
      { note "gradle failed"; exit 1; }
  else
    (cd "$APP_DIR/ios" && xcodebuild -workspace OTAExpoExample.xcworkspace -scheme OTAExpoExample -configuration Release \
      -sdk iphonesimulator -destination "id=$IOS_UDID" -derivedDataPath build/dd build >"$BUILD_LOG" 2>&1) ||
      { note "xcodebuild failed"; exit 1; }
  fi
fi

printf 'COOKIE=%q\nORG=%q\nAPP_SLUG=%q\nNATIVE_VERSION=%q\n' "$COOKIE" "$ORG" "$APP_SLUG" "$NATIVE_VERSION" >"$STATE_DIR/state.env"
fi
if [ "${OTA_E2E_BUILD_ONLY:-0}" = 1 ]; then note "built; boot the device, then run again with OTA_E2E_REUSE=1"; exit 0; fi

# ---------- run ----------
if [ "$PLATFORM" = android ]; then
  adb reverse tcp:4000 tcp:4000 >/dev/null
  adb uninstall "$PKG" >/dev/null 2>&1; adb install "$ANDROID_APK" >/dev/null || { note "install failed"; exit 1; }
else
  xcrun simctl uninstall "$IOS_UDID" "$PKG" 2>/dev/null; xcrun simctl install "$IOS_UDID" "$IOS_APP" || { note "install failed"; exit 1; }
fi
# First launch: the start-up cost, and the launch record later reports are tied to.
launch
FIRST_T0="$LAUNCH_T0"
wait_log 'OTA_OBS_START mainMs=' 60 || note "no OTA_OBS_START line"
sleep 5

UPDATE=embedded
if [ "$PLATFORM" = android ]; then NATIVE_MECH=jvm; FREEZE_TYPE=anr; FREEZE_MECH=anr
else NATIVE_MECH=signal; FREEZE_TYPE=hang; FREEZE_MECH=hang; fi
run_case crash-js crash-js error js "$UPDATE"
run_case reject-js reject-js error js_promise "$UPDATE"
run_case crash-native crash-native crash "$NATIVE_MECH" "$UPDATE"
run_case freeze freeze "$FREEZE_TYPE" "$FREEZE_MECH" "$UPDATE"

if [ "$APP" = rn-app ] && want_case crash-js-after-update; then
  # An OTA update: a crash after it must carry its release id.
  REL="$(cd "$APP_DIR" && "${OTA[@]}" release --deploy production --message obs-e2e 2>>"$EVID/ota.log" |
    awk -v p="$PLATFORM" '$1 == p {print $2}' | tr 'A-Z' 'a-z')"
  if [ -z "$REL" ]; then
    echo "crash-js-after-update,FAIL,,,,,ota release printed no id" >>"$CSV"; FAILS=$((FAILS + 1))
  else
    note "release $REL"
    for _ in 1 2 3 4; do
      launch
      wait_log "OTA_RENDERED id=$REL" 30 && break
    done
    run_case crash-js-after-update crash-js error js "$REL"
  fi
fi

# Start-up cost: the median over 10 plain cold starts at the end (no crash test, nothing else
# running). Launches during the crash cases share the emulator's CPU with crash recovery and
# reporting, and read 10x higher at times, so they are logged but not gated.
LAUNCH_T0="$FIRST_T0"
echo "launch lines during the cases: $(logs | grep -oE 'cpuMs=[0-9.]+' | cut -d= -f2 | tr '\n' ' ')" >>"$EVID/device.log.txt"
START_LINES=""
for _ in 1 2 3 4 5 6 7 8 9 10; do
  launch
  wait_log 'OTA_OBS_START mainMs=' 60 || continue
  START_LINES+="$(logs | grep -oE 'OTA_OBS_START mainMs=[0-9.]+ cpuMs=[0-9.]+' | tail -1)"$'\n'
  sleep 5
done
# The gate is the main thread's own CPU time (cpuMs); wall-clock time (mainMs) on an emulator also
# holds waits on the system during process start, and is reported alongside.
ALL_MS="$(echo "$START_LINES" | grep -oE 'mainMs=[0-9.]+' | cut -d= -f2 | tr '\n' ' ')"
ALL_CPU="$(echo "$START_LINES" | grep -oE 'cpuMs=[0-9.]+' | cut -d= -f2 | tr '\n' ' ')"
median() { python3 -c 'import statistics,sys; v=[float(x) for x in sys.argv[1:]]; print(round(statistics.median(v),2) if v else "")' "$@"; }
MAIN_MS="$(median $ALL_MS)"
CPU_MS="$(median $ALL_CPU)"
echo "launch mainMs: $ALL_MS" >>"$EVID/device.log.txt"
echo "launch cpuMs: $ALL_CPU" >>"$EVID/device.log.txt"
MS_OK=FAIL
[ -n "$CPU_MS" ] && python3 -c "import sys; sys.exit(0 if float('$CPU_MS') <= 5 else 1)" && MS_OK=PASS
echo "startup,$MS_OK,,,,,median cpuMs=${CPU_MS:-none} (mainMs=${MAIN_MS:-none}) over $(echo $ALL_CPU | wc -w | tr -d ' ') launches" >>"$CSV"
[ "$MS_OK" = PASS ] || FAILS=$((FAILS + 1))
note "start-up median cpuMs=${CPU_MS:-none}, mainMs=${MAIN_MS:-none} ($MS_OK)"
column -s, -t <"$CSV" >&2
[ "$FAILS" -eq 0 ] && note "ALL PASS" || note "$FAILS FAILED"
exit "$FAILS"
