#!/usr/bin/env bash
# Installs @ota/react-native and @ota/observability from their packed tarballs into a fresh React Native
# 0.89.1 app (no repo paths) and builds it three ways: iOS with CocoaPods, iOS with Swift Package Manager,
# and Android release. Prints one ✓/✗ line per check and exits non-zero on any ✗.
#
# Local only: it takes 30–60 minutes and needs Xcode, CocoaPods, the Android SDK and network access the
# first time (the base app is created once and cached in $OTA_PACKED_APP_CACHE).
set -uo pipefail

REPO=$(cd "$(dirname "$0")/.." && pwd)
RN_VERSION=0.89.1
WORK=${OTA_PACKED_WORK:-${TMPDIR:-/tmp}/ota-packed-install}
CACHE=${OTA_PACKED_APP_CACHE:-$HOME/.cache/ota-packed-install/base-app}
LOGS=$WORK/logs
fails=0

ok() { printf '✓ %s\n' "$1"; }
bad() { printf '✗ %s (log: %s)\n' "$1" "$2"; fails=$((fails + 1)); }
run() { # run <label> <log> <command...>
  local label=$1 log=$2; shift 2
  if "$@" >"$log" 2>&1; then ok "$label"; else bad "$label" "$log"; return 1; fi
}

rm -rf "$WORK" && mkdir -p "$WORK/tarballs" "$LOGS"

# 1. Pack both packages exactly as they would be published.
for pkg in react-native observability; do
  run "pack @ota/$pkg" "$LOGS/pack-$pkg.log" \
    bash -c "cd '$REPO/sdk/$pkg' && npm pack --pack-destination '$WORK/tarballs'" || exit 1
done
RN_TGZ=$WORK/tarballs/ota-react-native-0.0.0.tgz
OBS_TGZ=$WORK/tarballs/ota-observability-0.0.0.tgz

# 2. A fresh app, created once (React Native's template starts CocoaPods-integrated).
if [ ! -f "$CACHE/package.json" ]; then
  mkdir -p "$(dirname "$CACHE")"
  run "create a React Native $RN_VERSION app (cached)" "$LOGS/init.log" \
    bash -c "cd '$(dirname "$CACHE")' && npx --yes @react-native-community/cli@latest init PackedApp \
      --version $RN_VERSION --skip-git-init --install-pods false && mv PackedApp '$(basename "$CACHE")'" || exit 1
fi

# 3. One copy per iOS mode; each installs the tarballs with npm (no workspace links).
for mode in pods spm; do
  app=$WORK/app-$mode
  rsync -a --exclude node_modules --exclude ios/Pods --exclude ios/build --exclude android/build \
    --exclude android/app/build --exclude build "$CACHE/" "$app/"
  run "install the tarballs ($mode)" "$LOGS/install-$mode.log" \
    bash -c "cd '$app' && npm install --no-audit --no-fund && npm install --no-audit --no-fund '$RN_TGZ' '$OBS_TGZ'" || continue
  if grep -rq "sdk/ios\|ota-update/sdk" "$app/ios/Podfile" "$app/package.json" 2>/dev/null; then
    bad "no repo paths in the app ($mode)" "$app/package.json"
  fi
done

# 4. iOS with CocoaPods.
app=$WORK/app-pods
if [ -d "$app/node_modules/@ota/react-native" ]; then
  if run "iOS CocoaPods: pod install" "$LOGS/pod-install.log" bash -c "cd '$app/ios' && pod install"; then
    if grep -q "OTASDK" "$app/ios/Podfile.lock"; then bad "iOS CocoaPods: no OTASDK pod" "$app/ios/Podfile.lock"
    else ok "iOS CocoaPods: no OTASDK pod"; fi
    ws=$(ls -d "$app"/ios/*.xcworkspace | head -1)
    run "iOS CocoaPods: simulator build" "$LOGS/ios-pods-build.log" \
      xcodebuild -workspace "$ws" -scheme PackedApp -configuration Release \
        -destination 'generic/platform=iOS Simulator' -derivedDataPath "$app/ios/build/dd" build -quiet
  fi
fi

# 5. iOS with Swift Package Manager.
app=$WORK/app-spm
if [ -d "$app/node_modules/@ota/react-native" ]; then
  # Switch this copy to Swift Package Manager (as a new SPM app would be); this also runs autolinking.
  if run "iOS SPM: switch the app to SPM and autolink" "$LOGS/spm-add.log" bash -c "cd '$app' && npx react-native spm add --deintegrate --yes"; then
    proj=$(ls -d "$app"/ios/*.xcodeproj | head -1)
    run "iOS SPM: simulator build" "$LOGS/ios-spm-build.log" \
      xcodebuild -project "$proj" -scheme PackedApp -configuration Release \
        -destination 'generic/platform=iOS Simulator' -derivedDataPath "$app/ios/build/dd" build -quiet
  fi
fi

# 6. Android release with R8, from the CocoaPods copy (the Android side is the same in both).
# The template ships with minification off, so turn it on: a shrunk release is what customers ship.
app=$WORK/app-pods
if [ -d "$app/node_modules/@ota/react-native" ]; then
  gradle_file=$app/android/app/build.gradle
  sed -i '' 's/enableProguardInReleaseBuilds = false/enableProguardInReleaseBuilds = true/' "$gradle_file"
  run "Android: R8 turned on" "$LOGS/android-r8-flag.log" grep -q "enableProguardInReleaseBuilds = true" "$gradle_file"
  run "Android: assembleRelease (R8)" "$LOGS/android.log" \
    bash -c "cd '$app/android' && ./gradlew assembleRelease --console=plain"
  run "Android: R8 step ran" "$LOGS/android-r8-ran.log" grep -q ":app:minifyReleaseWithR8" "$LOGS/android.log"
fi

if [ "$fails" -eq 0 ]; then echo "All packed-install checks passed."; else echo "$fails check(s) failed."; fi
exit $((fails > 0))
