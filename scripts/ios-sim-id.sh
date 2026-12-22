#!/usr/bin/env bash
# Prints the UDID of an available iPhone simulator (newest runtime first), for xcodebuild -destination id=...
set -euo pipefail
xcrun simctl list devices available -j | python3 -c '
import json, sys
d = json.load(sys.stdin)["devices"]
for rt in sorted(d, reverse=True):
    if "iOS" not in rt:
        continue
    for dev in d[rt]:
        if dev["name"].startswith("iPhone"):
            print(dev["udid"]); sys.exit(0)
sys.exit("no available iPhone simulator")
'
