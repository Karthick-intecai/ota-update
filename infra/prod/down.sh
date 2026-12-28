#!/usr/bin/env bash
# Stops the production stack. Keeps its volumes (database and release files).
set -euo pipefail
. "$(dirname "$0")/lib.sh"
dc down "$@"
