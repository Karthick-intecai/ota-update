#!/usr/bin/env bash
# signing.sh <outDir>: POC 3 signing measurements on the booted Android emulator (API 30 expected).
#   A: R8 on, Ed25519 with BouncyCastle (the engine as shipped)
#   B: R8 on, BouncyCastle never reached (-PotaNoBouncyCastle=true), so R8 can drop it
#   C: no R8, signing bench on (-PotaBench=true)
# A and B must launch (OTA_RENDERED) before their sizes count. Writes <outDir>/signing.csv and APKs.
set -uo pipefail
OUT="$1"; mkdir -p "$OUT"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
APP="$ROOT/examples/rn-app/android"
A=~/Library/Android/sdk/cmdline-tools/latest/bin/apkanalyzer
PKG=dev.ota.example.rn
COMMON=(-PreactNativeArchitectures=x86_64 -PotaServerUrl=http://10.0.2.2:4200)
log() { echo "[$(date '+%H:%M:%S')] $*"; }

build() { # build <name> <gradle props...>; SKIP_BUILD=1 reuses an existing <outDir>/app-<name>.apk
  local name="$1"; shift
  if [ -n "${SKIP_BUILD:-}" ] && [ -f "$OUT/app-$name.apk" ]; then log "reuse app-$name.apk"; return; fi
  log "build $name: $*"
  (cd "$APP" && ./gradlew assembleRelease -q "${COMMON[@]}" "$@") >"$OUT/build-$name.log" 2>&1 || { log "FAIL build $name"; exit 1; }
  cp "$APP/app/build/outputs/apk/release/app-release.apk" "$OUT/app-$name.apk"
}

launch() { # launch <apk> <wait regex> <seconds> -> prints matching log lines
  adb uninstall "$PKG" >/dev/null 2>&1; adb install "$1" >/dev/null || { log "FAIL install $1"; exit 1; }
  adb logcat -c; adb shell am start -n "$PKG/.MainActivity" >/dev/null
  local end=$((SECONDS + $3))
  while [ $SECONDS -lt $end ]; do
    if adb logcat -d -s 'OTA:*' | grep -E "$2" >/dev/null; then adb logcat -d -s 'OTA:*' | grep -E "$2"; return 0; fi
    sleep 2
  done
  return 1
}

dex() { local b; b=$("$A" dex packages --defined-only "$1" 2>/dev/null | awk -F'\t' -v p="$2" '$4==p{print $3}'); echo "${b:-0}"; }

build A -PotaMeasureR8=true
build B -PotaMeasureR8=true -PotaNoBouncyCastle=true
build C -PotaBench=true

API=$(adb shell getprop ro.build.version.sdk | tr -d '\r')
echo "metric,variant,value,unit,method" >"$OUT/signing.csv"
for v in A B; do
  launch "$OUT/app-$v.apk" 'OTA_RENDERED' 60 >"$OUT/launch-$v.log" || { log "FAIL $v did not render on API $API"; exit 1; }
  log "$v rendered: $(cat "$OUT/launch-$v.log")"
  {
    echo "apk_file_size,$v,$("$A" apk file-size "$OUT/app-$v.apk"),bytes,apkanalyzer apk file-size (R8 on; -dontobfuscate)"
    echo "apk_download_size,$v,$("$A" apk download-size "$OUT/app-$v.apk"),bytes,apkanalyzer apk download-size"
    echo "dex_org.bouncycastle,$v,$(dex "$OUT/app-$v.apk" org.bouncycastle),bytes,apkanalyzer dex packages --defined-only"
    echo "dex_dev.ota.sdk,$v,$(dex "$OUT/app-$v.apk" dev.ota.sdk),bytes,apkanalyzer dex packages --defined-only"
    echo "dex_total,$v,$(dex "$OUT/app-$v.apk" '<TOTAL>'),bytes,apkanalyzer dex packages --defined-only"
  } >>"$OUT/signing.csv"
done
# The bench is noisy on an emulator (one run right after boot was 10x slower), so it runs BENCH_RUNS times;
# the decision uses the median of the per-run medians (poc/measure decide.ts).
: >"$OUT/bench.log"
for r in $(seq 1 "${BENCH_RUNS:-5}"); do
  launch "$OUT/app-C.apk" 'OTA_BENCH alg=p256' 300 >/dev/null || { log "FAIL bench run $r did not finish"; exit 1; }
  adb logcat -d -s 'OTA:*' | grep -o 'OTA_BENCH.*' | sed "s/^/run=$r /" >>"$OUT/bench.log"
done
log "bench:"; cat "$OUT/bench.log"
while read -r run _ alg med p95 ok; do
  echo "verify_median_us,${alg#alg=},${med#median_us=},us,SigningBench API $API emulator ${run}: 1000 verifies after 100 warm-up (${ok})" >>"$OUT/signing.csv"
  echo "verify_p95_us,${alg#alg=},${p95#p95_us=},us,same (${run})" >>"$OUT/signing.csv"
done <"$OUT/bench.log"
log "done"; cat "$OUT/signing.csv"
