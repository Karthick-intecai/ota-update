#!/usr/bin/env bash
# Prints the UDID of an available iPhone simulator for `xcodebuild -destination id=...`.
# Picks the newest iOS runtime that the active Xcode's simulator SDK supports (runtimes
# installed for a newer Xcode are skipped), comparing versions numerically.
# Test overrides: IOS_SIM_JSON (simctl JSON), IOS_SDK_VERSION (e.g. 26.5).
set -euo pipefail
json=${IOS_SIM_JSON:-$(xcrun simctl list devices available -j)}
sdk=${IOS_SDK_VERSION:-$(xcrun --sdk iphonesimulator --show-sdk-version)}
SIM_JSON="$json" python3 - "$sdk" <<'PY'
import json, os, re, sys

def ver(s):
    return tuple(int(x) for x in re.findall(r"\d+", s))

sdk = ver(sys.argv[1])
devices = json.loads(os.environ["SIM_JSON"])["devices"]
runtimes = []
for rt, devs in devices.items():
    m = re.search(r"\.iOS-([\d-]+)$", rt)
    if m and ver(m.group(1)) <= sdk:
        runtimes.append((ver(m.group(1)), devs))
for _, devs in sorted(runtimes, key=lambda r: r[0], reverse=True):
    for dev in devs:
        if dev["name"].startswith("iPhone"):
            print(dev["udid"])
            sys.exit(0)
sys.exit(f"no available iPhone simulator for iOS SDK {sys.argv[1]}")
PY
