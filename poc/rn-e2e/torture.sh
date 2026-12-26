#!/usr/bin/env bash
# Phase 2.5 shortened torture run: the hardened engine (fault-injection build of examples/rn-app) against
# the real server, publishing with `ota release --from` (a good and a crashing prebuilt bundle, a new
# release each run). Faults come from the device and from poc/rn-e2e/replay-proxy.ts switches, which
# stand in for POC 2's test-server switches. Same scoring as poc/rn-harness/torture.sh.
# Starts its own server on :4300 (same database) whose signed file URLs point at the proxy, so the
# throttle and corruption switches reach downloads; the proxy forwards to :4300.
# Needs what run.sh needs (Android emulator). Usage: poc/rn-e2e/torture.sh <runs>
set -uo pipefail

RUNS="${1:?usage: torture.sh <runs>}"
PLATFORM=android
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export OTA_EVIDENCE_DIR="$ROOT/docs/research/poc/phase-2-5-rn-e2e/torture" OTA_RUN_DIR="${TMPDIR:-/tmp}/ota-rn-torture"
# shellcheck source=../rn-harness/lib.sh
source "$ROOT/poc/rn-harness/lib.sh"
LOGS="$OTA_EVIDENCE_DIR"; mkdir -p "$LOGS"
CSV="$ROOT/docs/research/poc/phase-2-5-torture.csv"
OTA=(node "$ROOT/cli/dist/index.js")
SESSION=(node "$ROOT/poc/expo-e2e/session.ts")
APP_DIR="$ROOT/examples/rn-app"
LABEL_FILE="$APP_DIR/src/otaLabel.ts"
PROXY=http://localhost:4100
export XDG_CONFIG_HOME="$(mktemp -d "${TMPDIR:-/tmp}/ota-e2e-config.XXXXXX")"
echo "run,platform,device,fault,detail,launches_to_render,final_bundle,rolled_back,false_rollback,brick" >"$CSV"
note() { echo "[$(date +%H:%M:%S)] $*" >&2; }

cp "$LABEL_FILE" "$LABEL_FILE.e2e-orig"
cp "$APP_DIR/.gitignore" "$APP_DIR/.gitignore.e2e-orig"
PROXY_PID=""; SERVER_PID=""
cleanup() {
  [ -n "$PROXY_PID" ] && kill "$PROXY_PID" 2>/dev/null || true
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null || true
  [ -f "$LABEL_FILE.e2e-orig" ] && mv "$LABEL_FILE.e2e-orig" "$LABEL_FILE"
  [ -f "$APP_DIR/.gitignore.e2e-orig" ] && mv "$APP_DIR/.gitignore.e2e-orig" "$APP_DIR/.gitignore"
  rm -rf "$APP_DIR/keys" "$APP_DIR/ota.json" "$XDG_CONFIG_HOME"
}
trap cleanup EXIT
sw() { curl -sf "$PROXY/$1" >/dev/null || note "proxy switch $1 failed"; }

# ---- our server on :4300, files addressed through the proxy ----
API=http://localhost:4300
(cd "$ROOT/server" && OTA_SERVER_PORT=4300 OTA_PUBLIC_URL="$API" OTA_DELIVERY_URL="$PROXY" PATCH_WORKER=off \
  exec node --env-file-if-exists=../infra/.env -r @swc-node/register src/main.ts) >"$RUN_DIR/server.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 60); do curl -s -o /dev/null "$API/health" && break; sleep 1; done
curl -s -o /dev/null "$API/health" || { note "server on :4300 did not start (see $RUN_DIR/server.log)"; exit 1; }
export OTA_API="$API"

# ---- setup: throwaway user, ota login / init / keys init (as run.sh) ----
STAMP="$(date +%s)"; ORG="rn-torture-$STAMP"
COOKIE="$("${SESSION[@]}" signup "e2e-rn-torture-$STAMP@example.com")"
"${SESSION[@]}" org "$COOKIE" "$ORG" shop
"${OTA[@]}" login --server "$API" --no-browser 2>"$RUN_DIR/ota-login.log" &
LOGIN_PID=$!; CODE=""
for _ in $(seq 1 30); do
  CODE="$(grep -oE '[A-Z0-9]{4}-[A-Z0-9]{4}' "$RUN_DIR/ota-login.log" | head -1 || true)"; [ -n "$CODE" ] && break; sleep 1
done
"${SESSION[@]}" approve "$COOKIE" "$CODE"; wait "$LOGIN_PID" || { note "ota login failed"; exit 1; }
(cd "$APP_DIR" && "${OTA[@]}" init --org "$ORG" --project shop --app rn-torture --create --platforms android \
  >"$RUN_DIR/init.out" 2>"$RUN_DIR/init.log") || { note "ota init failed"; exit 1; }
python3 - "$APP_DIR/ota.json" <<'PY'
import json, sys
p = sys.argv[1]; c = json.load(open(p)); c["runtimeVersion"] = "1.0.0"
open(p, "w").write(json.dumps(c, indent=2) + "\n")
PY
(cd "$APP_DIR" && "${OTA[@]}" keys init >"$RUN_DIR/keys.out" 2>"$RUN_DIR/keys.log") || { note "ota keys init failed"; exit 1; }
APP_ID="$(grep -oE 'dev\.ota\.appId" android:value="app_[^"]+' "$RUN_DIR/init.out" | sed 's/.*value="//')"
PUBKEY="$(grep -oE 'dev\.ota\.publicKey" android:value="[^"]+' "$RUN_DIR/keys.out" | sed 's/.*value="//')"
OTA_TARGET="$API" node "$ROOT/poc/rn-e2e/replay-proxy.ts" >"$RUN_DIR/proxy.log" 2>&1 &
PROXY_PID=$!
for _ in $(seq 1 25); do curl -s -o /dev/null "$PROXY/__replay/off" && break; sleep 0.2; done

# ---- two prebuilt bundles (the CLI's own steps: react-native bundle, then hermesc) ----
HERMESC="$(cd "$APP_DIR" && node -e "const {createRequire}=require('module');const p=require('path');const r=createRequire(p.resolve('package.json'));const rn=r.resolve('react-native/package.json');console.log(p.join(p.dirname(createRequire(rn).resolve('hermes-compiler/package.json')),'hermesc','osx-bin','hermesc'))")"
bundle() { # bundle <dir> <label> <crash true|false>
  rm -rf "$1"; mkdir -p "$1"
  sed -i '' -e "s/^export const LABEL: string = '[^']*';/export const LABEL: string = '$2';/" \
    -e "s/^export const CRASH: boolean = [a-z]*;/export const CRASH: boolean = $3;/" "$LABEL_FILE"
  (cd "$APP_DIR" && npx react-native bundle --platform android --dev false --minify false --entry-file index.js \
    --bundle-output "$1.js" --assets-dest "$1" >"$RUN_DIR/bundle.log" 2>&1) || { note "bundle $2 failed"; exit 1; }
  "$HERMESC" -emit-binary -O -out "$1/index.android.bundle" "$1.js" || { note "hermesc $2 failed"; exit 1; }
  cp "$LABEL_FILE.e2e-orig" "$LABEL_FILE"
}
GOOD="$RUN_DIR/good"; CRASHB="$RUN_DIR/crash"
bundle "$GOOD" torture-good false; bundle "$CRASHB" torture-crash true
publish() { # publish <dir>: a new release of that bundle, deployed to production; prints its id
  (cd "$APP_DIR" && "${OTA[@]}" release --from "$1" --platform android --deploy production 2>>"$RUN_DIR/ota.log") \
    | awk '$1 == "android" {print $2}' | tr 'A-Z' 'a-z'
}

note "building the fault-injection app for $APP_ID"
(cd "$APP_DIR/android" && ./gradlew assembleRelease -q -PotaFaultInjection=true -PotaServerUrl="$PROXY" -PotaAppId="$APP_ID" \
  -PotaPublicKey="$PUBKEY" -PotaRuntimeVersion=1.0.0 >"$RUN_DIR/build.log" 2>&1) || { note "gradle failed"; exit 1; }
adb reverse tcp:4100 tcp:4100 >/dev/null
OSV="api$(adb shell getprop ro.build.version.sdk | tr -d '\r')"; TAG="android-$OSV"

# ---- faults (proxy switches instead of POC 2 server switches) ----
FAULT_TYPES=(kill_download exact_step corrupt crash quick_kill)
FAULT_POINTS=(AFTER_DOWNLOAD AFTER_HASH_CHECK BEFORE_RENAME AFTER_RENAME_BEFORE_STATE AFTER_STATE_WRITE DURING_LAUNCH_DECISION BEFORE_HEALTHY)
pick() { local a=("$@"); echo "${a[$((RANDOM % ${#a[@]}))]}"; }
fault_kill_download() {
  local after=$((RANDOM % 6 + 1)); FAULT_DETAIL="kill after ${after}s"
  sw "__throttle?bps=30000"; app_launch; sleep "$after"; step_log; app_stop; sw "__throttle?bps=0"
}
fault_exact_step() {
  local point; point="$(pick "${FAULT_POINTS[@]}")"; FAULT_DETAIL="$point"
  sw "__fault?point=$point"; app_launch; wait_log "FAULT_POINT hit=$point" 20; step_log; sw "__fault?point="; app_stop
}
fault_corrupt() {
  FAULT_DETAIL="flipped byte"
  sw "__corrupt?on=1"; app_launch; wait_log 'OTA_CHECK result=' 60; step_log; app_stop; sw "__corrupt?on=0"
}
fault_crash() { FAULT_DETAIL="crashing update"; app_launch; wait_log 'OTA_CHECK result=' 60; step_log; app_stop; }
fault_quick_kill() {
  local after=$((RANDOM % 5 + 2)); FAULT_DETAIL="kill ${after}s after cold start"
  app_launch; wait_log 'OTA_CHECK result=' 60; step_log
  app_launch; sleep "$after"; step_log; app_stop
}

# ---- runs (scoring as poc/rn-harness/torture.sh) ----
: >"$RUN_DIR/published"
app_install_fresh
order=()
for run in $(seq 1 "$RUNS"); do
  if [ ${#order[@]} -eq 0 ]; then order=($(printf '%s\n' "${FAULT_TYPES[@]}" | awk 'BEGIN{srand()}{print rand()"\t"$0}' | sort | cut -f2)); fi
  fault="${order[0]}"; order=("${order[@]:1}")
  LOG="$RUN_DIR/iter.log"; : >"$LOG"
  step_log() { launch_logs >>"$LOG"; }
  if [ "$fault" = crash ]; then P="$(publish "$CRASHB")"; kind=crash; else P="$(publish "$GOOD")"; kind=good; fi
  [ -n "$P" ] || { note "run $run: publish failed (see $RUN_DIR/ota.log)"; exit 1; }
  echo "$P $kind" >>"$RUN_DIR/published"
  echo "== run $run fault=$fault P=$P ($kind)" >>"$LOG"
  FAULT_DETAIL=""; "fault_$fault"; echo "-- fault done: $FAULT_DETAIL" >>"$LOG"

  got=""; n=0
  for n in 1 2 3; do
    app_launch; got="$(rendered_id 45 | tr 'A-Z' 'a-z')"; step_log
    [ -n "$got" ] && break
  done
  echo "-- rendered '$got' after $n launch(es)" >>"$LOG"
  brick=no
  if [ -z "$got" ]; then brick=yes
  elif [ "$got" != embedded ] && ! cut -d' ' -f1 "$RUN_DIR/published" | grep -qx "$got"; then brick=yes; fi
  final=embedded; [ "$got" = "$P" ] && final=new
  [ -n "$got" ] && [ "$got" != embedded ] && [ "$got" != "$P" ] && final=older
  [ -z "$got" ] && final=none
  rolled=no; false_rb=no
  if [ -n "$got" ] && grep -qi "OTA_LAUNCH id=$P" "$LOG" && [ "$got" != "$P" ]; then
    rolled=yes; [ "$kind" = good ] && false_rb=yes
  fi
  [ "$kind" = crash ] && [ "$got" = "$P" ] && brick=yes
  echo "$run,$PLATFORM,$TAG,$fault,$FAULT_DETAIL,$([ -n "$got" ] && echo "$n" || echo -),$final,$rolled,$false_rb,$brick" >>"$CSV"
  note "run $run/$RUNS $fault ($FAULT_DETAIL): rendered=$final launches=$n rolled=$rolled false=$false_rb brick=$brick"
  if [ "$brick" = yes ] || [ "$false_rb" = yes ] || [ "$n" -gt 1 ] || [ $((run % 10)) -eq 0 ]; then cp "$LOG" "$LOGS/run$run.log"; fi
  if [ -n "$got" ] && launch_logs | grep -Eq 'OTA_LAUNCH id=[^ ]+ pending=Pending'; then wait_log 'OTA_HEALTHY' 15; fi
done
note "done: $(grep -c ',yes$' "$CSV") bricks, $(awk -F, '$9=="yes"' "$CSV" | wc -l | tr -d ' ') false rollbacks"
