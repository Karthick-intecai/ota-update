#!/usr/bin/env bash
# Tests scripts/ios-sim-id.sh against fixture simulator lists (no Xcode needed).
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
fail=0

check() { # name, sdk version, json, expected udid (or "ERROR")
  local name=$1 sdk=$2 json=$3 want=$4 got
  got=$(IOS_SIM_JSON="$json" IOS_SDK_VERSION="$sdk" bash "$here/ios-sim-id.sh" 2>/dev/null) || got=ERROR
  if [ "$got" = "$want" ]; then echo "✓ $name"; else echo "✗ $name: want $want, got $got"; fail=1; fi
}

R=com.apple.CoreSimulator.SimRuntime
check "numeric runtime order: iOS 26.10 beats 26.5" 26.10 \
  "{\"devices\":{\"$R.iOS-26-5\":[{\"name\":\"iPhone 17\",\"udid\":\"A\"}],\"$R.iOS-26-10\":[{\"name\":\"iPhone 17\",\"udid\":\"B\"}]}}" B
check "skips runtimes newer than the active Xcode SDK" 26.5 \
  "{\"devices\":{\"$R.iOS-26-5\":[{\"name\":\"iPhone 17\",\"udid\":\"A\"}],\"$R.iOS-27-0\":[{\"name\":\"iPhone 18\",\"udid\":\"C\"}]}}" A
check "ignores non-iPhone and non-iOS runtimes" 26.5 \
  "{\"devices\":{\"$R.watchOS-26-5\":[{\"name\":\"Apple Watch\",\"udid\":\"W\"}],\"$R.iOS-26-5\":[{\"name\":\"iPad Air\",\"udid\":\"P\"},{\"name\":\"iPhone 17\",\"udid\":\"A\"}]}}" A
check "errors when no eligible iPhone" 18.0 \
  "{\"devices\":{\"$R.iOS-26-5\":[{\"name\":\"iPhone 17\",\"udid\":\"A\"}]}}" ERROR
exit $fail
