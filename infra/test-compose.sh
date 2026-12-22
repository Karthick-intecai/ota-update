#!/usr/bin/env bash
# Static checks on the compose file (no containers started):
#  - every image is pinned to an explicit tag (no implicit :latest)
#  - every published port binds 127.0.0.1 only (local credentials must not reach the LAN)
set -uo pipefail
cd "$(dirname "$0")"
cfg=$(docker compose config --format json) || { echo "compose config failed" >&2; exit 2; }
python3 - "$cfg" <<'PY'
import json, sys
cfg = json.loads(sys.argv[1]); errors = []
for name, svc in cfg["services"].items():
    image = svc.get("image", "")
    tag = image.rsplit("/", 1)[-1].partition(":")[2]
    if not tag or tag == "latest":
        errors.append(f"{name}: image '{image}' is not pinned to a version tag")
    for p in svc.get("ports", []):
        if p.get("host_ip") != "127.0.0.1":
            errors.append(f"{name}: port {p.get('published')} binds {p.get('host_ip') or '0.0.0.0'}, expected 127.0.0.1")
if errors:
    print("\n".join("✗ " + e for e in errors), file=sys.stderr); sys.exit(1)
print("✓ compose: all images pinned, all ports bound to 127.0.0.1")
PY
