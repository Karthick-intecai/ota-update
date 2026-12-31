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
if [ $i -ge ${#a[@]} ]; then                       # build, up, down, run: logged only
  echo "docker ${a[*]}" >>"$d/log"
  case " ${a[*]} " in *" up "*) [ -z "${STUB_FAIL_UP:-}" ] || exit 1 ;; esac; exit 0
fi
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

# 1. Token renewal happens whenever the safe is open, not only at backup time.
new_case 200
run bash unseal.sh </dev/null >/dev/null 2>&1
check "unseal.sh on an open safe renews both tokens" \
  'grep -qx "renew s.api" "$T/log" && grep -qx "renew s.backup" "$T/log"'
new_case 503
printf 'k1\nk2\n' | run bash unseal.sh >/dev/null 2>&1
check "unseal.sh renews both tokens after unsealing" \
  'grep -qx "renew s.api" "$T/log" && grep -qx "renew s.backup" "$T/log"'
new_case 200
run bash up.sh </dev/null >/dev/null 2>&1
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
run bash setup.sh </dev/null >/dev/null 2>&1
check "setup.sh generates OTA_BACKUP_PASSWORD (long, plain)" '[[ "$(val OTA_BACKUP_PASSWORD)" =~ ^[0-9a-f]{64}$ ]]'
check "setup.sh generates CLICKHOUSE_PASSWORD (long, plain)" '[[ "$(val CLICKHOUSE_PASSWORD)" =~ ^[0-9a-f]{48}$ ]]'

# 4. The VM is off part of every day: cron tries hourly, and each job runs only when due.
due_case() { # $1 OpenBao state; then "snap" for a recent backup with a key safe snapshot, "bare"
  new_case "$1"; mkdir -p "$T/backups"            # for one without, or nothing for no backup
  case "${2:-}" in snap) mkdir -p "$T/backups/20990101T000000Z"; : >"$T/backups/20990101T000000Z/openbao.snap" ;;
                   bare) mkdir -p "$T/backups/20990101T000000Z" ;; esac
  before=$(ls "$T/backups" | wc -l)
  OTA_BACKUP_DIR=$T/backups run bash backup.sh --if-due </dev/null >/dev/null 2>&1
  after=$(ls "$T/backups" | wc -l)
}
due_case 200 snap; check "backup --if-due: a recent full backup → skipped" '[ $after -eq $before ]'
due_case 503 bare; check "backup --if-due: recent backup without snapshot, safe still sealed → skipped" '[ $after -eq $before ]'
due_case 200 bare; check "backup --if-due: recent backup without snapshot, safe now open → runs" '[ $after -gt $before ]'
due_case 200;      check "backup --if-due: no backup → runs" '[ $after -gt $before ]'
new_case 200; mkdir -p "$T/backups"
STUB_FAIL_UP=1 OTA_BACKUP_DIR=$T/backups run bash restore-test.sh --latest --if-due </dev/null >/dev/null 2>&1; code=$?
check "restore-test --if-due: no backup yet → skipped quietly" '[ $code -eq 0 ] && [ ! -s "$T/log" ]'
mkdir -p "$T/backups/20990101T000000Z"; touch "$T/backups/.restore-test-ok"
STUB_FAIL_UP=1 OTA_BACKUP_DIR=$T/backups run bash restore-test.sh --latest --if-due </dev/null >/dev/null 2>&1; code=$?
check "restore-test --if-due: passed less than 7 days ago → skipped" '[ $code -eq 0 ] && [ ! -s "$T/log" ]'
touch -t 202001010000 "$T/backups/.restore-test-ok"
STUB_FAIL_UP=1 OTA_BACKUP_DIR=$T/backups run bash restore-test.sh --latest --if-due </dev/null >/dev/null 2>&1
check "restore-test --if-due: last pass over 7 days ago → runs" '[ -s "$T/log" ]'
check "crontab: both jobs are tried hourly with --if-due" \
  '[ "$(grep -cE "^[0-9]+ \* \* \* \* .*--if-due" ../vm/crontab)" -eq 2 ]'

echo "$pass passed, $fail failed"
[ $fail -eq 0 ]
