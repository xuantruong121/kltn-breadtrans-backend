#!/usr/bin/env bash
# Kiểm thử deploy.sh: repo git thật trong thư mục tạm, `docker` và `flock` giả trên PATH.
# Không chạm Docker, VPS hay cơ sở dữ liệu nào.  Chạy:  bash scripts/deploy/deploy.test.sh
set -euo pipefail
script="$(cd "$(dirname "$0")" && pwd)/deploy.sh"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid
export GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid

mkdir -p "$tmp/bin"
cat > "$tmp/bin/docker" <<'FAKE'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"
case "$*" in
  *pg_dump*) echo dump ;;
  *"pg_restore -l"*) cat > /dev/null ;;
  *" build api speaking-worker") if [ "${FAKE_BUILD_FAIL:-0}" = 1 ]; then exit 1; fi ;;
  "inspect "*) echo "${FAKE_HEALTH:-healthy}" ;;
esac
FAKE
printf '#!/usr/bin/env bash\nexit 0\n' > "$tmp/bin/flock"
chmod +x "$tmp/bin/docker" "$tmp/bin/flock"

git init -q -b main "$tmp/origin"
mkdir -p "$tmp/origin/scripts/deploy"
cp "$script" "$tmp/origin/scripts/deploy/deploy.sh"
git -C "$tmp/origin" add -A
git -C "$tmp/origin" commit -qm first
git clone -q "$tmp/origin" "$tmp/vps"
touch "$tmp/vps/.env.production"
printf '.env.production\n' >> "$tmp/vps/.git/info/exclude"

push_commit() { git -C "$tmp/origin" commit -q --allow-empty -m "$1"; git -C "$tmp/origin" rev-parse HEAD; }

# run_deploy [BIẾN=giá trị ...]: đặt $code, $out và $log cho các kiểm tra bên dưới.
run_deploy() {
  : > "$tmp/docker.log"
  code=0
  out=$(env "$@" PATH="$tmp/bin:$PATH" FAKE_LOG="$tmp/docker.log" TMPDIR="$tmp" \
    PRE_DEPLOY_BACKUP_DIR="$tmp/backups" DEPLOY_HEALTH_TRIES=1 DEPLOY_HEALTH_SLEEP=0 \
    bash "$tmp/vps/scripts/deploy/deploy.sh" 2>&1) || code=$?
  log=$(cat "$tmp/docker.log")
}
marker() { cat "$tmp/backups/deployed-sha" 2>/dev/null || true; }
failures=0
check() {
  local name=$1
  shift
  if "$@"; then
    echo "ok   - $name"
  else
    echo "FAIL - $name (exit=$code)"
    printf '%s\n' "$out" | sed 's/^/       /'
    failures=$((failures + 1))
  fi
}
built() { [[ $log == *"build api speaking-worker"* ]]; }
says() { [[ $out == *"$1"* ]]; }
not_built() { ! built; }

second=$(push_commit second)
run_deploy FAKE_BUILD_FAIL=1
check "a failed build fails the run" [ "$code" -ne 0 ]
check "a failed build records nothing" [ -z "$(marker)" ]

run_deploy
check "the next run builds again although the code was already merged" built
check "a healthy deploy records its commit" [ "$(marker)" = "$second" ]

run_deploy
check "nothing new: exits 0" [ "$code" -eq 0 ]
check "nothing new: does not build" not_built

third=$(push_commit third)
run_deploy FAKE_HEALTH=unhealthy
check "an unhealthy service fails the run" [ "$code" -ne 0 ]
check "an unhealthy service keeps the old record" [ "$(marker)" = "$second" ]

run_deploy
check "the rerun names the backup after the commit last seen healthy" says "_${second:0:7}.dump"
check "the rerun records the new commit" [ "$(marker)" = "$third" ]

echo "failures=$failures"
[ "$failures" -eq 0 ]
