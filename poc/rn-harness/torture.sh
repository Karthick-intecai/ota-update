#!/usr/bin/env bash
# POC 2 goal 8: fault-injection torture test. Usage: torture.sh <android|ios> <runs> <device-id>
# Needs a fault-injection build (README.md). State carries over between runs; app data is wiped every 25 runs.
set -uo pipefail
PLATFORM="${1:?usage: torture.sh android|ios <runs> <device>}"; RUNS="${2:?runs}"; DEVICE="${3:?device}"
if [ "$PLATFORM" = android ]; then export ANDROID_SERIAL="$DEVICE"; else export IOS_UDID="$DEVICE"; fi
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/lib.sh"; . "$HERE/faults.sh"
CSV="$ROOT/docs/research/poc/poc-2-torture.csv"
LOGS="$ROOT/docs/research/poc/poc-2-torture-logs"; mkdir -p "$LOGS"
[ -f "$CSV" ] || echo "run,platform,device,fault,detail,launches_to_render,final_bundle,rolled_back,false_rollback,brick" >"$CSV"
# Tag names the OS too (Android API level / iOS version), so two emulators on the same serial don't collide.
if [ "$PLATFORM" = android ]; then OSV="api$(adb -s "$DEVICE" shell getprop ro.build.version.sdk | tr -d '\r')"; else OSV="ios$(xcrun simctl list devices | grep "$DEVICE" >/dev/null && xcrun simctl getenv "$DEVICE" SIMULATOR_RUNTIME_VERSION 2>/dev/null)"; fi
TAG="$PLATFORM-$OSV-$(echo "$DEVICE" | tr -c 'A-Za-z0-9\n' '-' | cut -c1-12)"

updates_wipe; server_start
log_note "building source bundles (good, crashing)"
GOOD_SRC="$(publish torture-good)"; CRASH_SRC="$(publish torture-crash --crash)"
: >"$RUN_DIR/published"   # "<id> <good|crash>" for every update this run published
echo "$GOOD_SRC good" >>"$RUN_DIR/published"; echo "$CRASH_SRC crash" >>"$RUN_DIR/published"
republish() { (cd "$SERVER_DIR" && node src/publish.ts --republish "$UPDATES" poc-2 "$1"); }
prune() { # keep the two sources and the last 3 republished ids on the server
  local keep; keep="$(tail -3 "$RUN_DIR/published" | cut -d' ' -f1; echo "$GOOD_SRC"; echo "$CRASH_SRC")"
  for d in "$UPDATES"/poc-2/*/; do
    [ -d "$d" ] || continue
    echo "$keep" | grep -qx "$(basename "$d")" || rm -rf "$d"
  done
}

app_install_fresh
order=()
for run in $(seq 1 "$RUNS"); do
  if [ $(((run - 1) % 25)) -eq 0 ] && [ "$run" -gt 1 ]; then
    log_note "wiping app data"
    if [ "$PLATFORM" = android ]; then adb shell pm clear "$PKG" >/dev/null; else app_install_fresh; fi
  fi
  # Shuffled round-robin: each block of 7 runs covers every fault type once, in random order.
  if [ ${#order[@]} -eq 0 ]; then order=($(printf '%s\n' "${FAULT_TYPES[@]}" | awk 'BEGIN{srand()}{print rand()"\t"$0}' | sort | cut -f2)); fi
  fault="${order[0]}"; order=("${order[@]:1}")

  LOG="$RUN_DIR/iter.log"; : >"$LOG"
  step_log() { launch_logs >>"$LOG"; }
  if [ "$fault" = crash ]; then P="$(republish "$CRASH_SRC")"; kind=crash; else P="$(republish "$GOOD_SRC")"; kind=good; fi
  echo "$P $kind" >>"$RUN_DIR/published"; prune
  echo "== run $run fault=$fault P=$P ($kind)" >>"$LOG"

  FAULT_DETAIL=""
  "fault_$fault"
  echo "-- fault done: $FAULT_DETAIL" >>"$LOG"

  got=""; n=0
  for n in 1 2 3; do
    # 45 s per launch: under host load an Intel-Mac emulator can take >20 s just to start the process.
    app_launch; got="$(rendered_id 45)"; step_log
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
  if [ -n "$got" ] && grep -q "OTA_LAUNCH id=$P" "$LOG" && [ "$got" != "$P" ]; then
    rolled=yes; [ "$kind" = good ] && false_rb=yes
  fi
  [ "$kind" = crash ] && [ "$got" = "$P" ] && brick=yes   # a crashing bundle can't legitimately render

  echo "$run,$PLATFORM,$TAG,$fault,$FAULT_DETAIL,$([ -n "$got" ] && echo "$n" || echo -),$final,$rolled,$false_rb,$brick" >>"$CSV"
  log_note "run $run/$RUNS $fault ($FAULT_DETAIL): rendered=$final launches=$n rolled=$rolled false=$false_rb brick=$brick"
  # Logs kept: every brick, false rollback or slow recovery (>1 launch), a 1-in-25 sample, or all with KEEP_ALL_LOGS=1.
  if [ "$brick" = yes ] || [ "$false_rb" = yes ] || [ "$n" -gt 1 ] || [ $((run % 25)) -eq 0 ] || [ -n "${KEEP_ALL_LOGS:-}" ]; then cp "$LOG" "$LOGS/$TAG-run$run.log"; fi

  # A user who keeps using the app: let a pending update reach the 10 s health mark before the next fault.
  if [ -n "$got" ] && launch_logs | grep -Eq 'OTA_LAUNCH id=[^ ]+ pending=(Pending|Optional)'; then wait_log 'OTA_HEALTHY' 15; fi
done
server_stop
