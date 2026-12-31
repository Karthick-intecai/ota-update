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

# Production: crash events (ClickHouse) are pinned and never published, not even on 127.0.0.1.
prod=$(OTA_DOMAIN=example.test OTA_PUBLIC_SCHEME=https docker compose -f prod/compose.yml --env-file /dev/null config --format json 2>/dev/null) ||
  { echo "prod compose config failed" >&2; exit 2; }
python3 - "$prod" <<'PY'
import json, sys
svc = json.loads(sys.argv[1])["services"].get("clickhouse")
errors = []
if not svc: errors.append("prod: no clickhouse service")
else:
    if svc.get("image") != "clickhouse/clickhouse-server:26.12":
        errors.append(f"prod clickhouse: image {svc.get('image')!r}, expected clickhouse/clickhouse-server:26.12")
    if svc.get("ports"): errors.append("prod clickhouse: publishes a port")
if errors:
    print("\n".join("✗ " + e for e in errors), file=sys.stderr); sys.exit(1)
print("✓ prod compose: clickhouse pinned, no published port")
PY
