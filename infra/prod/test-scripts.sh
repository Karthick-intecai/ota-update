#!/usr/bin/env bash
# Tests for the stack scripts' key-safe and settings handling, without Docker: a fake `docker`
# on PATH plays OpenBao and logs what the scripts asked it to do.
# Usage: bash infra/prod/test-scripts.sh
set -uo pipefail
cd "$(dirname "$0")"
here=$PWD
pass=0; fail=0
ok() { echo "✓ $1"; pass=$((pass+1)); }
no() { echo "✗ $1" >&2; fail=$((fail+1)); }
check() { if eval "$2"; then ok "$1"; else no "$1"; fi; }

new_case() { # a fresh temp dir with an env file, the fake docker, and OpenBao in state $1 (HTTP code)
  T=$(mktemp -d); mkdir "$T/bin"
  cp .env.prod.example "$T/env"
  printf 'OTA_KEY_SAFE_TOKEN=s.api\nOTA_BAO_BACKUP_TOKEN=s.backup\n' >>"$T/env"
  echo "$1" >"$T/state"; : >"$T/log"
  cat >"$T/bin/docker" <<'STUB'
#!/usr/bin/env bash
d=$STUB_DIR; a=("$@"); i=0
while [ $i -lt ${#a[@]} ] && [ "${a[$i]}" != exec ]; do i=$((i+1)); done
[ $i -lt ${#a[@]} ] || exit 0                      # build, up: nothing to do
r=("${a[@]:$((i+3))}")                             # after: exec -T <service>
if [ "${r[0]}" = bao ]; then                       # bao operator init
  echo 503 >"$d/state"; echo '{"unseal_keys_b64":["k1","k2","k3"],"root_token":"s.root"}'; exit 0
fi
s=${r[2]:-}
case "$s" in
  *sys/health*) cat "$d/state"; exit 0 ;;
  *sys/unseal*) IFS= read -r k; echo "unseal $k" >>"$d/log"; n=$(grep -c '^unseal ' "$d/log")
    if [ "$n" -ge 2 ]; then echo 200 >"$d/state"; echo '{"sealed":false}'; else echo '{"sealed":true}'; fi; exit 0 ;;
  *"policy write"*) IFS= read -r t; cat >/dev/null; echo "policy" >>"$d/log"; exit 0 ;;
esac
IFS= read -r tok; b=("${r[@]:4}")
case "${b[*]}" in
  "token renew") echo "renew $tok" >>"$d/log" ;;
  "token create"*) p=; for x in "${b[@]}"; do case "$x" in -policy=*) p=${x#-policy=} ;; esac; done
    [ "${STUB_CREATE_FAIL:-}" = "$p" ] && exit 1
    [ "${STUB_CREATE_EMPTY:-}" = "$p" ] && exit 0
    echo "create $p" >>"$d/log"; echo "s.new-$p" ;;
  "token revoke -self") echo "revoke $tok" >>"$d/log" ;;
  "secrets list"*) cat "$d/secrets" 2>/dev/null; echo '{"cubbyhole/":{}}' ;;
  "secrets enable transit") echo '{"transit/":{}}' >"$d/secrets"; echo "enable transit" >>"$d/log" ;;
  *) echo "bao ${b[*]}" >>"$d/log" ;;
esac
STUB
  chmod +x "$T/bin/docker"
}
run() { STUB_DIR=$T OTA_ENV_FILE=$T/env PATH="$T/bin:$PATH" "$@"; }
val() { (set -a; . "$T/env"; eval "printf '%s' \"\${$1:-}\""); }

# 1. Token renewal happens whenever the safe is open, not only at the 03:00 backup.
new_case 200
run bash unseal.sh </dev/null >/dev/null 2>&1
check "unseal.sh on an open safe renews both tokens" \
  'grep -qx "renew s.api" "$T/log" && grep -qx "renew s.backup" "$T/log"'
new_case 503
printf 'k1\nk2\n' | run bash unseal.sh >/dev/null 2>&1
check "unseal.sh renews both tokens after unsealing" \
  'grep -qx "renew s.api" "$T/log" && grep -qx "renew s.backup" "$T/log"'
new_case 200
run bash up.sh >/dev/null 2>&1
check "up.sh renews both tokens when the safe is open" \
  'grep -qx "renew s.api" "$T/log" && grep -qx "renew s.backup" "$T/log"'

# 2. bao-init never revokes root or writes an empty token when token creation fails.
for mode in FAIL EMPTY; do
  new_case 501; sed -i.bak '/^OTA_KEY_SAFE_TOKEN=/d;/^OTA_BAO_BACKUP_TOKEN=/d' "$T/env"
  echo stored | env "STUB_CREATE_$mode=ota-backup" STUB_DIR=$T OTA_ENV_FILE=$T/env PATH="$T/bin:$PATH" \
    bash bao-init.sh >"$T/out" 2>&1; code=$?
  check "bao-init: token creation $mode → fails, root kept, no token written" \
    '[ $code -ne 0 ] && ! grep -q "^revoke" "$T/log" && ! grep -q "^OTA_KEY_SAFE_TOKEN=" "$T/env" && ! grep -q "✓ OpenBao initialized" "$T/out"'
done
# ...and --tokens finishes the job with the root token (transit already on: not enabled twice).
printf 's.root\n' | run bash bao-init.sh --tokens >"$T/out" 2>&1; code=$?
check "bao-init --tokens writes both tokens, then revokes root" \
  '[ $code -eq 0 ] && [ "$(val OTA_KEY_SAFE_TOKEN)" = s.new-ota-server ] && [ "$(val OTA_BAO_BACKUP_TOKEN)" = s.new-ota-backup ] && grep -qx "revoke s.root" "$T/log" && [ "$(grep -c "^enable transit" "$T/log")" -eq 1 ]'

# 3. setup.sh --set stores exactly what was typed, or refuses it (the file is read as shell).
for v in 'pa$word' 'a&b' "it's" 'x"y' 'a`b' 'a\b' 'a;b' 'a|b' 'a<b' 'a(b' '~x'; do
  new_case 200; before=$(cat "$T/env")
  printf '%s\n' "$v" | run bash setup.sh --set OTA_BACKUP_PASSWORD >/dev/null 2>&1; code=$?
  check "setup.sh --set refuses $v" '[ $code -ne 0 ] && [ "$before" = "$(cat "$T/env")" ]'
done
new_case 200
printf '%s\n' 'Ab-9_x.Q%40z+/=:@,' | run bash setup.sh --set OTA_BACKUP_PASSWORD >/dev/null 2>&1
check "setup.sh --set keeps a plain value exactly" '[ "$(val OTA_BACKUP_PASSWORD)" = "Ab-9_x.Q%40z+/=:@," ]'
new_case 200
run bash setup.sh >/dev/null 2>&1
check "setup.sh generates OTA_BACKUP_PASSWORD (long, plain)" '[[ "$(val OTA_BACKUP_PASSWORD)" =~ ^[0-9a-f]{64}$ ]]'

echo "$pass passed, $fail failed"
[ $fail -eq 0 ]
