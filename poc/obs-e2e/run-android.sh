#!/usr/bin/env bash
# Usage: poc/obs-e2e/run-android.sh rn-app|expo-app (see run.sh)
exec "$(dirname "$0")/run.sh" android "${1:?usage: run-android.sh rn-app|expo-app}"
