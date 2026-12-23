#!/usr/bin/env bash
# POC 2 torture faults: one function per fault type (spec "Fault model for the torture test").
# Each runs the *fault launch* phase for the freshly published update $P and leaves the server
# switches cleared and the server up. Sourced by torture.sh after lib.sh; appends logs via step_log.
# Each sets FAULT_DETAIL.

FAULT_TYPES=(kill_download exact_step corrupt bad_sig_hash crash server_down quick_kill)
FAULT_POINTS=(AFTER_DOWNLOAD AFTER_HASH_CHECK BEFORE_RENAME AFTER_RENAME_BEFORE_STATE AFTER_STATE_WRITE DURING_LAUNCH_DECISION BEFORE_HEALTHY)

pick() { local a=("$@"); echo "${a[$((RANDOM % ${#a[@]}))]}"; }

# Server throttled; the app is killed 1–6 s into the launch, usually mid-download.
fault_kill_download() {
  local after=$((RANDOM % 6 + 1)); FAULT_DETAIL="kill after ${after}s"
  switch_set throttleBytesPerSec 30000
  app_launch; sleep "$after"; step_log; app_stop
  switch_set throttleBytesPerSec null
}

# The engine kills itself at a named step. Points hit during install fire in this launch; BEFORE_HEALTHY
# fires at the 10 s health mark; DURING_LAUNCH_DECISION fires at the next launch's decision.
fault_exact_step() {
  local point; point="$(pick "${FAULT_POINTS[@]}")"; FAULT_DETAIL="$point"
  switch_set faultPoint "\"$point\""
  app_launch; wait_log "FAULT_POINT hit=$point" 20; step_log
  switch_set faultPoint null
  app_stop
}

# Truncated body, or one flipped byte (fails its SHA-256).
fault_corrupt() {
  local sw; sw="$(pick truncateDownloads tamperFileHash)"; FAULT_DETAIL="$sw"
  switch_set "$sw" true
  app_launch; wait_log 'OTA_CHECK result=' 60; step_log; app_stop
  switch_set "$sw" null
}

fault_bad_sig_hash() {
  local sw; sw="$(pick tamperSignature tamperFileHash)"; FAULT_DETAIL="$sw"
  switch_set "$sw" true
  app_launch; wait_log 'OTA_CHECK result=' 60; step_log; app_stop
  switch_set "$sw" null
}

# $P is a bundle that throws at load: this launch installs it; the recovery launches run it.
fault_crash() {
  FAULT_DETAIL="crashing update"
  app_launch; wait_log 'OTA_CHECK result=' 60; step_log; app_stop
}

# Server stopped 0–2 s into the launch, while the check may be in flight; restarted afterwards.
fault_server_down() {
  local after=$((RANDOM % 3)); FAULT_DETAIL="server stopped after ${after}s"
  app_launch; sleep "$after"; server_stop; sleep 4; step_log; app_stop
  server_start
}

# The update installs, then the user kills the app 2–6 s after the next cold start (before the 10 s health mark).
fault_quick_kill() {
  local after=$((RANDOM % 5 + 2)); FAULT_DETAIL="kill ${after}s after cold start"
  app_launch; wait_log 'OTA_CHECK result=' 60; step_log
  app_launch; sleep "$after"; step_log; app_stop
}
