#!/usr/bin/env bash
# POC 2 goal experiments G1–G7 on one platform. Usage: experiments.sh <android|ios>
# Prereqs (README.md): release build of examples/rn-app pointed at http://<mac-ip>:4200, emulator/simulator booted.
set -uo pipefail
PLATFORM="${1:?usage: experiments.sh android|ios}"
. "$(dirname "$0")/lib.sh"
RESULTS="$ROOT/docs/research/poc/poc-2-results.csv"
[ -f "$RESULTS" ] || echo "sdk,platform,goal,result,evidence" >"$RESULTS"
grep -v ",$PLATFORM," "$RESULTS" >"$RESULTS.tmp"; mv "$RESULTS.tmp" "$RESULTS"

LOG=""
step_log() { launch_logs >>"$LOG"; }
record() { # record <goal> <PASS|FAIL> <detail>
  echo "rn-0.89.1,$PLATFORM,$1,$2,poc-2-evidence/$PLATFORM-$1.log" >>"$RESULTS"
  echo "== $1 $2: $3"
}
begin() { LOG="$EVIDENCE/$PLATFORM-$1.log"; : >"$LOG"; echo "-- $1: $2"; }
# launch_expect <expected-id>: one cold launch, logs appended; prints the rendered id
launch_render() { app_launch; local id; id="$(rendered_id 30)"; step_log; echo "$id"; }
# run the background check to completion on this launch
launch_and_check() { app_launch; wait_log 'OTA_CHECK result=' 60; rendered_id 5 >/dev/null; step_log; }
wait_healthy() { wait_log 'OTA_HEALTHY' 25; step_log; }

updates_wipe; server_start; app_install_fresh

# G1: install
begin G1 "publish v2, expect it on the next cold start"
V2="$(publish v2)"; echo "v2=$V2" >>"$LOG"
launch_and_check
got="$(launch_render)"; screenshot "$EVIDENCE/$PLATFORM-G1.png"; wait_healthy
[ "$got" = "$V2" ] && record G1 PASS "rendered $got" || record G1 FAIL "rendered '$got', wanted $V2"

# G2: assets
begin G2 "publish v3 with logo B"
V3="$(publish v3 --logo b)"; echo "v3=$V3" >>"$LOG"
launch_and_check
got="$(launch_render)"; screenshot "$EVIDENCE/$PLATFORM-G2.png"; wait_healthy
[ "$got" = "$V3" ] && record G2 PASS "rendered $got (check logo B in screenshot)" || record G2 FAIL "rendered '$got', wanted $V3"

# G3a: bad signature
begin G3a "tampered manifest signature is rejected"
switch_set tamperSignature true
V4="$(publish v4)"; echo "v4=$V4" >>"$LOG"
launch_and_check; rej=$(grep -c 'OTA_CHECK result=.*[Rr]ejected' "$LOG")
got="$(launch_render)"; screenshot "$EVIDENCE/$PLATFORM-G3a.png"
switch_set tamperSignature null
[ "$got" = "$V3" ] && [ "$rej" -ge 1 ] && record G3a PASS "stayed on v3, check rejected" || record G3a FAIL "rendered '$got', rejected=$rej"

# G3b: bad file hash
begin G3b "file whose SHA-256 doesn't match is rejected"
switch_set tamperFileHash true
V4B="$(publish v4b)"; echo "v4b=$V4B" >>"$LOG"
launch_and_check; rej=$(grep -ci 'OTA_CHECK result=.*rejected.*\(sha256\|hash\)' "$LOG")
got="$(launch_render)"; screenshot "$EVIDENCE/$PLATFORM-G3b.png"
switch_set tamperFileHash null
[ "$got" = "$V3" ] && [ "$rej" -ge 1 ] && record G3b PASS "stayed on v3, hash mismatch rejected" || record G3b FAIL "rendered '$got', rejected=$rej"

# G4: crashing update rolls back
begin G4 "an update that crashes on launch is undone within 3 launches"
V5="$(publish v5 --crash)"; echo "v5=$V5" >>"$LOG"
launch_and_check
got=""; n=0
for n in 1 2 3; do
  app_launch; got="$(rendered_id 20)"; step_log
  [ -n "$got" ] && break
done
screenshot "$EVIDENCE/$PLATFORM-G4.png"
crashed=$(grep -c "OTA_LAUNCH id=$V5" "$LOG")
[ "$got" = "$V3" ] && [ "$crashed" -ge 1 ] && record G4 PASS "v5 launched $crashed time(s), back on v3 after $n launch(es)" || record G4 FAIL "rendered '$got' after $n launches, v5 launches=$crashed"

# G5: server rollback directive
begin G5 "signed rollBackToEmbedded returns to the built-in bundle"
switch_set rollBackToEmbedded true
launch_and_check
got="$(launch_render)"; screenshot "$EVIDENCE/$PLATFORM-G5.png"
switch_set rollBackToEmbedded null
[ "$got" = "embedded" ] && record G5 PASS "rendered embedded" || record G5 FAIL "rendered '$got'"

# G6: server down
begin G6 "app starts normally with the server down"
server_stop || { record G6 FAIL "could not stop the server"; }
got="$(launch_render)"; wait_log 'OTA_CHECK result=' 30; step_log; screenshot "$EVIDENCE/$PLATFORM-G6.png"
failed=$(grep -c 'OTA_CHECK result=.*[Ff]ailed' "$LOG")
[ "$got" = "embedded" ] && [ "$failed" -ge 1 ] && record G6 PASS "rendered embedded, check failed (server down)" || record G6 FAIL "rendered '$got', failed checks=$failed"
server_start

# G7: killed mid-download
begin G7 "killed mid-download: app still starts, update applied later"
switch_set throttleBytesPerSec 20000
V6="$(publish v6)"; echo "v6=$V6" >>"$LOG"
app_launch; sleep 6; step_log; app_stop; echo "killed during throttled download" >>"$LOG"
switch_set throttleBytesPerSec null
got1="$(launch_render)"; wait_log 'OTA_CHECK result=' 90; step_log
got2="$(launch_render)"; screenshot "$EVIDENCE/$PLATFORM-G7.png"
[ "$got1" = "embedded" ] && [ "$got2" = "$V6" ] && record G7 PASS "started on embedded after kill, then v6" || record G7 FAIL "after kill '$got1', then '$got2' (wanted $V6)"

server_stop
grep ",$PLATFORM," "$RESULTS"
