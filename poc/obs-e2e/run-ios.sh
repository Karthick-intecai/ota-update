#!/usr/bin/env bash
# Usage: poc/obs-e2e/run-ios.sh rn-app|expo-app (see run.sh)
exec "$(dirname "$0")/run.sh" ios "${1:?usage: run-ios.sh rn-app|expo-app}"
