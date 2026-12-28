#!/usr/bin/env bash
# Phase 2.5 device run: the bare React Native demo app (examples/rn-app) against the real server, driven
# by the `ota` CLI. Rows: R0 embedded, R1 release installs, R2 rollback to embedded, R3 a newer release
# installs, R4 a replayed (correctly signed, older) release reply is refused and R3 stays.
# The app talks to poc/rn-e2e/replay-proxy.ts on :4100, which passes everything to the server on :4000
# until R4 arms a replay of R1's recorded reply.
# Needs: infra up, the server on :4000, the CLI built (pnpm --filter @ota/cli build), and a booted
# Android emulator (android) or the iPhone 17 Pro simulator, IOS_UDID (ios).
# Usage: poc/rn-e2e/run.sh android|ios
set -uo pipefail   # no -e: the POC 2 helpers (lib.sh) expect failing commands; critical steps check themselves

PLATFORM="${1:?usage: run.sh android|ios}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# OTA_E2E_API: the server to run against (default the dev server :4000; the Phase 2.7a production
# stack passes http://api.ota.localhost:8080). OTA_E2E_DEVICE_PORT: the port the signed file URLs
# use on the device, reversed with adb (default 4000; the production stack serves them on 8080).
# OTA_E2E_EVIDENCE: evidence folder under docs/research/poc (default phase-2-5-rn-e2e).
E2E_API="${OTA_E2E_API:-http://localhost:4000}"
DEVICE_PORT="${OTA_E2E_DEVICE_PORT:-4000}"
EVID_NAME="${OTA_E2E_EVIDENCE:-phase-2-5-rn-e2e}"
EVID="$ROOT/docs/research/poc/$EVID_NAME/$PLATFORM"
mkdir -p "$EVID"
export OTA_EVIDENCE_DIR="$EVID" OTA_RUN_DIR="${TMPDIR:-/tmp}/ota-rn-e2e-$PLATFORM"
# shellcheck source=../rn-harness/lib.sh
source "$ROOT/poc/rn-harness/lib.sh"

OTA=(node "$ROOT/cli/dist/index.js")
SESSION=(node "$ROOT/poc/expo-e2e/session.ts")
APP_DIR="$ROOT/examples/rn-app"
LABEL_FILE="$APP_DIR/src/otaLabel.ts"
PROXY=http://localhost:4100
MAX_LAUNCHES="${MAX_LAUNCHES:-3}"
CSV="$EVID/results.csv"
export XDG_CONFIG_HOME="$(mktemp -d "${TMPDIR:-/tmp}/ota-e2e-config.XXXXXX")"
echo "experiment,result,launches,release_id,rendered,evidence" >"$CSV"
note() { echo "[$(date +%H:%M:%S)] $*" >&2; }

cp "$LABEL_FILE" "$LABEL_FILE.e2e-orig"
cp "$APP_DIR/.gitignore" "$APP_DIR/.gitignore.e2e-orig"
PROXY_PID=""
cleanup() {
  [ -n "$PROXY_PID" ] && kill "$PROXY_PID" 2>/dev/null || true
  [ -f "$LABEL_FILE.e2e-orig" ] && mv "$LABEL_FILE.e2e-orig" "$LABEL_FILE"
  [ -f "$APP_DIR/.gitignore.e2e-orig" ] && mv "$APP_DIR/.gitignore.e2e-orig" "$APP_DIR/.gitignore"
  rm -rf "$APP_DIR/keys" "$APP_DIR/ota.json" "$XDG_CONFIG_HOME"
}
trap cleanup EXIT

# release <label>: commits and deploys a release whose screen shows BUNDLE: <label>; prints its id.
release() {
  sed -i '' "s/^export const LABEL: string = '[^']*';/export const LABEL: string = '$1';/" "$LABEL_FILE"
  grep -q "'$1'" "$LABEL_FILE" || { note "label edit failed"; exit 1; }
  local id
  id="$(cd "$APP_DIR" && "${OTA[@]}" release --deploy production --message "$1" 2>>"$EVID/ota.log" \
    | awk -v p="$PLATFORM" '$1 == p {print $2}')" || { note "ota release $1 failed (see ota.log)"; exit 1; }
  cp "$LABEL_FILE.e2e-orig" "$LABEL_FILE"
  [ -n "$id" ] || { note "ota release $1 printed no release id (see ota.log)"; exit 1; }
  echo "$id" | tr 'A-Z' 'a-z'
}

# launch_once <exp> <n>: cold launch, wait for the render and this launch's update check; prints the id rendered.
launch_once() {
  local got
  app_launch
  got="$(rendered_id 60)"
  wait_log 'OTA_CHECK result=' 60 || note "$1: no OTA_CHECK line within 60 s"
  { echo "--- launch $2"; launch_logs; } >>"$EVID/$1.log.txt"
  echo "$got" | tr 'A-Z' 'a-z'
}

# expect <exp> <id or embedded>: relaunch (up to MAX_LAUNCHES) until that id renders.
expect() {
  local exp="$1" want="$2" n=0 got=""
  : >"$EVID/$exp.log.txt"
  while [ "$n" -lt "$MAX_LAUNCHES" ]; do
    n=$((n + 1))
    got="$(launch_once "$exp" "$n")"
    [ "$got" = "$want" ] && break
    note "$exp launch $n: rendered ${got:-nothing}"
  done
  screenshot "$EVID/$exp.png"
  local result=FAIL
  [ "$got" = "$want" ] && result=PASS
  echo "$exp,$result,$n,$want,${got:-none},docs/research/poc/$EVID_NAME/$PLATFORM/$exp.png" >>"$CSV"
  note "$exp: $result after $n launch(es) (rendered ${got:-nothing}, want $want)"
}

# A throwaway user approves `ota login` (the browser half); everything else is the CLI.
STAMP="$(date +%s)"
ORG="rn-$PLATFORM-$STAMP"
COOKIE="$("${SESSION[@]}" signup "e2e-rn-$PLATFORM-$STAMP@example.com")"
"${SESSION[@]}" org "$COOKIE" "$ORG" shop
"${OTA[@]}" login --server "$E2E_API" --no-browser 2>"$EVID/ota-login.log" &
LOGIN_PID=$!
CODE=""
for _ in $(seq 1 30); do
  CODE="$(grep -oE '[A-Z0-9]{4}-[A-Z0-9]{4}' "$EVID/ota-login.log" | head -1 || true)"
  [ -n "$CODE" ] && break
  sleep 1
done
[ -n "$CODE" ] || { note "ota login printed no code"; exit 1; }
"${SESSION[@]}" approve "$COOKIE" "$CODE"
wait "$LOGIN_PID" || { note "ota login failed (see ota-login.log)"; exit 1; }

(cd "$APP_DIR" && "${OTA[@]}" init --org "$ORG" --project shop --app "rn-$PLATFORM" --create --platforms "$PLATFORM" \
  >"$EVID/ota-init.out" 2>"$EVID/ota-init.log") || { note "ota init failed"; exit 1; }
# The demo app's native files hold build-time placeholders, so the runtime goes in ota.json.
python3 - "$APP_DIR/ota.json" <<'PY'
import json, sys
p = sys.argv[1]; c = json.load(open(p)); c["runtimeVersion"] = "1.0.0"
open(p, "w").write(json.dumps(c, indent=2) + "\n")
PY
(cd "$APP_DIR" && "${OTA[@]}" keys init >"$EVID/ota-keys.out" 2>"$EVID/ota-keys.log") || { note "ota keys init failed"; exit 1; }
APP_ID="$(grep -oE 'dev\.ota\.appId" android:value="app_[^"]+' "$EVID/ota-init.out" | sed 's/.*value="//')"
PUBKEY="$(grep -oE 'dev\.ota\.publicKey" android:value="[^"]+' "$EVID/ota-keys.out" | sed 's/.*value="//')"
[ -n "$APP_ID" ] && [ -n "$PUBKEY" ] || { note "no app id or public key in the ota output"; exit 1; }
note "app $APP_ID"
(cd "$APP_DIR" && "${OTA[@]}" doctor >"$EVID/ota-doctor.out" 2>&1) || note "ota doctor reported problems (see ota-doctor.out)"

OTA_TARGET="$E2E_API" node "$ROOT/poc/rn-e2e/replay-proxy.ts" >"$EVID/proxy.log" 2>&1 &
PROXY_PID=$!
for _ in $(seq 1 25); do curl -s -o /dev/null "$PROXY/__replay/off" && break; sleep 0.2; done

note "building the $PLATFORM release app for $APP_ID"
if [ "$PLATFORM" = android ]; then
  (cd "$APP_DIR/android" && ./gradlew assembleRelease -q -PotaServerUrl="$PROXY" -PotaAppId="$APP_ID" \
    -PotaPublicKey="$PUBKEY" -PotaRuntimeVersion=1.0.0 >"$EVID/build.log" 2>&1) || { note "gradle failed"; exit 1; }
  # The app checks through the proxy (:4100); the signed file URLs point at the server itself (:4000).
  adb reverse tcp:4100 tcp:4100 >/dev/null
  adb reverse tcp:"$DEVICE_PORT" tcp:"$DEVICE_PORT" >/dev/null
else
  (cd "$APP_DIR/ios" && xcodebuild -workspace OtaRnExample.xcworkspace -scheme OtaRnExample -configuration Release \
    -sdk iphonesimulator -destination "id=$IOS_UDID" -derivedDataPath build/dd OTA_SERVER_URL="$PROXY" \
    OTA_APP_ID="$APP_ID" OTA_PUBLIC_KEY="$PUBKEY" OTA_RUNTIME_VERSION=1.0.0 build >"$EVID/build.log" 2>&1) \
    || { note "xcodebuild failed"; exit 1; }
fi
app_install_fresh
expect R0-embedded embedded

ID1="$(release e2e-v1)"; note "R1 release $ID1"
expect R1-release "$ID1"

(cd "$APP_DIR" && "${OTA[@]}" rollback >>"$EVID/ota.out" 2>>"$EVID/ota.log")
note "R2 rollback"
expect R2-rollback embedded

ID3="$(release e2e-v3)"; note "R3 release $ID3"
expect R3-release "$ID3"

# R4: the proxy now answers every check with R1's recorded (signed) reply.
curl -sf "$PROXY/__replay/arm?release=$ID1" >/dev/null || { note "proxy has no recorded reply for $ID1"; exit 1; }
: >"$EVID/R4-replay.log.txt"
got="$(launch_once R4-replay 1)"
replayed=no
grep -q 'OTA_CHECK result=.*replay' "$EVID/R4-replay.log.txt" && replayed=yes
again="$(launch_once R4-replay 2)"
screenshot "$EVID/R4-replay.png"
result=FAIL
[ "$replayed" = yes ] && [ "$got" = "$ID3" ] && [ "$again" = "$ID3" ] && result=PASS
echo "R4-replay,$result,2,$ID3,$again (replay rejected: $replayed),docs/research/poc/$EVID_NAME/$PLATFORM/R4-replay.png" >>"$CSV"
note "R4: $result (replay rejected: $replayed, rendered $got then $again)"
grep -c REPLAY "$EVID/proxy.log" | xargs -I{} note "proxy served {} replayed replies"
cat "$CSV"
