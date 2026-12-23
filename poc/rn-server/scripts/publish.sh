#!/usr/bin/env bash
# Builds and publishes one POC 2 update from examples/rn-app.
# Usage: publish.sh <label> [--crash] [--logo a|b] [--platform android|ios|both]
# Env: OTA_POC_UPDATES_DIR (default poc/rn-server/updates), OTA_RUNTIME_VERSION (default poc-2)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
APP="$ROOT/examples/rn-app"
SERVER="$ROOT/poc/rn-server"
UPDATES="${OTA_POC_UPDATES_DIR:-$SERVER/updates}"
RV="${OTA_RUNTIME_VERSION:-poc-2}"

LABEL="$1"; shift
CRASH=false; LOGO=a; PLATFORMS="android ios"
while [ $# -gt 0 ]; do
  case "$1" in
    --crash) CRASH=true ;;
    --logo) LOGO="$2"; shift ;;
    --platform) [ "$2" = both ] && PLATFORMS="android ios" || PLATFORMS="$2"; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

LABEL_FILE="$APP/src/otaLabel.ts"
restore() { git -C "$ROOT" checkout -- examples/rn-app/src/otaLabel.ts; }
trap restore EXIT
cat > "$LABEL_FILE" <<TS
// Rewritten by poc/rn-server/scripts/publish.sh for each POC 2 update; restored afterwards.
export const LABEL: string = '$LABEL';
export const CRASH: boolean = $CRASH;
export const LOGO: 'a' | 'b' = '$LOGO';
TS

# The Hermes compiler must be the one this app's react-native resolves (bytecode version match).
HERMESC_PKG="$(cd "$APP" && node -p "require('path').dirname(require.resolve('hermes-compiler/package.json',{paths:[require.resolve('react-native/package.json')]}))")"
case "$(uname -s)" in Darwin) HERMESC="$HERMESC_PKG/hermesc/osx-bin/hermesc" ;; *) HERMESC="$HERMESC_PKG/hermesc/linux64-bin/hermesc" ;; esac
[ -x "$HERMESC" ] || { echo "hermesc not found at $HERMESC" >&2; exit 1; }

ID="$(node -p 'crypto.randomUUID()')"
for P in $PLATFORMS; do
  BUNDLE=$([ "$P" = ios ] && echo main.jsbundle || echo index.android.bundle)
  OUT="$(mktemp -d)"; JS="$(mktemp -d)/bundle.js"
  (cd "$APP" && npx react-native bundle --platform "$P" --dev false --minify false \
      --entry-file index.js --bundle-output "$JS" --assets-dest "$OUT" >/dev/null)
  "$HERMESC" -emit-binary -O -out "$OUT/$BUNDLE" "$JS"
  node "$SERVER/src/publish.ts" "$OUT" "$P" "$UPDATES" "$RV" "$ID" >/dev/null
done
echo "$ID"
