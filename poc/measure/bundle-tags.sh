#!/usr/bin/env bash
# bundle-tags.sh <platform> <workDir> <hbcDir> <tag...>
# For each tag (oldest first) of Bluesky's social-app: check out, install, export plain JS with Expo,
# compile it with THAT tag's hermesc to <tag>.hbc (and <tag>.base.hbc against the previous tag),
# record its assets, and append the tag to <hbcDir>/tags.txt. Throwaway POC 3 tooling.
set -uo pipefail
PLATFORM="$1"; WORK="$2"; OUT="$3"; shift 3
REPO=https://github.com/bluesky-social/social-app.git
TAG_LIMIT_S=1200          # 20 minutes per tag
MIN_FREE_GB=3

log() { echo "[$(date '+%H:%M:%S')] $*"; }
free_gb() { df -g "$WORK" | awk 'NR==2{print $4}'; }
bcver() { od -An -t u4 -j 8 -N 4 "$1" | tr -d ' '; }   # Hermes bytecode version (bytes 8-11, little-endian)
limit() { perl -e 'alarm shift; exec @ARGV or die "exec: $!"' "$TAG_LIMIT_S" "$@"; }

mkdir -p "$WORK" "$OUT"
[ -d "$WORK/app/.git" ] || git clone --quiet --filter=blob:none --no-checkout "$REPO" "$WORK/app"
cd "$WORK/app" || exit 1
prev="${PREV:-}"   # PREV=<tag> resumes a run: the base for the first tag given
for tag in "$@"; do
  if [ "$(free_gb)" -lt "$MIN_FREE_GB" ]; then log "ABORT: under ${MIN_FREE_GB} GB free"; exit 1; fi
  log "== $tag ($PLATFORM) free=$(free_gb)G"
  { git fetch --quiet --depth 1 origin tag "$tag" || git rev-parse -q --verify "refs/tags/$tag" >/dev/null; } && git checkout --quiet --force "$tag" && git clean -fdxq -e node_modules || { log "SKIP $tag: checkout failed"; continue; }
  # FRESH=1: wipe node_modules first (installing an older tag over a newer one left a bin without its exec bit)
  [ -n "${FRESH:-}" ] && rm -rf node_modules
  log "install"
  CI=1 limit pnpm install --frozen-lockfile --config.engine-strict=false >"$OUT/$tag.$PLATFORM.install.log" 2>&1 || { log "SKIP $tag: install failed (see $tag.$PLATFORM.install.log)"; continue; }
  # The app's postinstall skips compiling translations when CI is set (is-ci); compile them explicitly.
  if grep -q '"intl:compile"' package.json; then
    limit pnpm intl:compile >>"$OUT/$tag.$PLATFORM.install.log" 2>&1 || { log "SKIP $tag: intl:compile failed"; continue; }
  fi
  exp="$WORK/export-$tag-$PLATFORM"; rm -rf "$exp"
  log "export"
  CI=1 limit npx expo export --clear --platform "$PLATFORM" --no-bytecode --output-dir "$exp" >"$OUT/$tag.$PLATFORM.export.log" 2>&1 || { log "SKIP $tag: export failed (see $tag.$PLATFORM.export.log)"; continue; }
  js=$(find "$exp/_expo/static/js/$PLATFORM" -name '*.js' -type f | head -1)
  njs=$(find "$exp/_expo/static/js/$PLATFORM" -name '*.js' -type f | wc -l | tr -d ' ')
  [ -n "$js" ] || { log "SKIP $tag: no JS bundle in export"; continue; }
  [ "$njs" = 1 ] || log "WARN $tag: $njs JS files in export; measuring the first ($js)"
  hermesc=""
  for c in node_modules/hermes-compiler/hermesc/osx-bin/hermesc node_modules/react-native/sdks/hermesc/osx-bin/hermesc; do
    [ -x "$c" ] && { hermesc="$c"; break; }
  done
  [ -n "$hermesc" ] || { log "FAIL $tag: this tag's hermesc not found (refusing to use another)"; exit 1; }
  log "hermesc $($hermesc -version 2>&1 | grep -m1 -i 'version' | tr -s ' ')"
  "$hermesc" -emit-binary -O -out "$OUT/$tag.hbc" "$js" >/dev/null 2>"$OUT/$tag.$PLATFORM.hermesc.log" || { log "SKIP $tag: hermesc failed"; continue; }
  if [ -n "$prev" ]; then
    va=$(bcver "$OUT/$prev.hbc"); vb=$(bcver "$OUT/$tag.hbc")
    if [ "$va" != "$vb" ]; then
      # A Hermes bytecode version change means a new React Native, i.e. a new store build: never an OTA pair.
      echo "native boundary: hermes bytecode $va->$vb" >"$OUT/$tag.boundary"
      log "BOUNDARY $prev->$tag: hermes bytecode $va->$vb (no base patch; pair not update-eligible)"
    else
      "$hermesc" -emit-binary -O -base-bytecode="$OUT/$prev.hbc" -out "$OUT/$tag.base.hbc" "$js" >/dev/null 2>>"$OUT/$tag.$PLATFORM.hermesc.log" || { log "SKIP $tag: hermesc -base-bytecode failed"; continue; }
    fi
  fi
  ( cd "$exp" && find assets -type f 2>/dev/null | sort | while read -r f; do
      printf '%s\t%s\t%s\n' "$(shasum -a 256 "$f" | cut -d' ' -f1)" "$(stat -f %z "$f")" "$f"
    done ) >"$OUT/$tag.assets.tsv"
  log "ok $tag: js=$(stat -f %z "$js") hbc=$(stat -f %z "$OUT/$tag.hbc") assets=$(wc -l <"$OUT/$tag.assets.tsv" | tr -d ' ')"
  echo "$tag" >>"$OUT/tags.txt"
  rm -rf "$exp"
  prev="$tag"
done
log "done"
