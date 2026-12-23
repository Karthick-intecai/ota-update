#!/usr/bin/env bash
# Usage: scripts/publish.sh <app-dir> [runtimeVersion=poc-1]
# Exports the Expo app and stores it as a new update in poc/expo-server/updates.
# Prints the new update id.
set -euo pipefail
server="$(cd "$(dirname "$0")/.." && pwd)"
app="$(cd "$1" && pwd)"
rv="${2:-poc-1}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
(
  cd "$app"
  npx expo export --platform android --platform ios --output-dir "$tmp/dist" >&2
  npx expo config --json --type public > "$tmp/expoConfig.json"
)
node "$server/src/publish.ts" "$tmp/dist" "$tmp/expoConfig.json" "$server/updates" "$rv"
