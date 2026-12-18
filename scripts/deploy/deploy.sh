#!/usr/bin/env bash
# Chạy TRÊN VPS bởi CI/CD (GitHub Actions, khoá SSH bị ép chạy đúng script này) hoặc bằng tay:
#   bash scripts/deploy/deploy.sh
#
# Việc làm, theo thứ tự (dừng ngay ở bước lỗi đầu tiên):
#   1. giữ khoá chạy một lần (không hai lần triển khai song song);
#   2. lấy nhánh DEPLOY_BRANCH (mặc định main, nhánh production của dự án); thoát nếu bản đó đã được
#      triển khai thành công (ghi trong ~/pre-deploy-backups/deployed-sha). Mã đã lấy về mà dựng lỗi thì
#      lần sau dựng lại, không báo "không có gì để triển khai";
#   3. sao lưu DB (pg_dump, kiểm đọc được bằng pg_restore -l) TRƯỚC khi đổi mã, giữ 5 bản gần nhất
#      trong ~/pre-deploy-backups (ngoài thư mục repo);
#   4. git merge --ff-only, dựng lại ảnh api và speaking-worker, bật lại CHỈ hai dịch vụ đó;
#   5. đợi api và speaking-worker healthy, gọi /api/health, rồi ghi mã vào deployed-sha.
#
# Không bao giờ: chạm Postgres/Redis/Caddy/volume, `down`, `-v`, `git reset --hard`, in nhật ký dịch vụ
# hay biến môi trường (đầu ra của CI trên repo công khai là công khai).
# Migration chạy khi api khởi động (scripts/entrypoint.sh: prisma migrate deploy); bản sao lưu ở bước 3
# là đường lùi nếu một migration hỏng: xem docs/deploy-vps.md, mục CI/CD.
set -euo pipefail
trap '' HUP   # mất kết nối SSH giữa chừng không được giết lệnh đang dựng ảnh
cd "$(dirname "$0")/../.."

BRANCH="${DEPLOY_BRANCH:-main}"
BACKUP_DIR="${PRE_DEPLOY_BACKUP_DIR:-$HOME/pre-deploy-backups}"
COMPOSE=(docker compose -f docker-compose.production.yml --env-file .env.production)

fail() { echo "DEPLOY_FAILED: $*" >&2; exit 1; }

[ -f .env.production ] || fail "thiếu .env.production"
command -v flock >/dev/null || fail "thiếu lệnh flock (gói util-linux)"
exec 9>"${TMPDIR:-/tmp}/breadtrans-deploy.lock"
flock -n 9 || fail "một lần triển khai khác đang chạy"

[ "$(git rev-parse --abbrev-ref HEAD)" = "$BRANCH" ] || fail "VPS không ở nhánh $BRANCH"
git diff --quiet && git diff --cached --quiet || fail "có sửa đổi chưa commit trong thư mục repo trên VPS"

git fetch --quiet origin "$BRANCH"
prev=$(git rev-parse HEAD)
target=$(git rev-parse "origin/$BRANCH")
marker="$BACKUP_DIR/deployed-sha"
deployed=$(cat "$marker" 2>/dev/null || true)
if [ "$prev" = "$target" ] && [ "$deployed" = "$target" ]; then
  echo "Đã ở ${prev:0:7}; không có gì để triển khai."
  exit 0
fi
git merge-base --is-ancestor "$prev" "$target" || fail "origin/$BRANCH không phải bản tiếp nối của ${prev:0:7} (cần fast-forward)"
# Bản đang chạy (lần triển khai thành công gần nhất): dùng để đặt tên bản sao lưu và gợi ý lùi mã.
if [ -n "$deployed" ] && git cat-file -e "$deployed^{commit}" 2>/dev/null; then prev=$deployed; fi
echo "Triển khai ${prev:0:7} -> ${target:0:7}"

# 3. Sao lưu trước khi đổi mã.
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
out="$BACKUP_DIR/pre-deploy_$(date +%Y%m%d_%H%M%S)_${prev:0:7}.dump"
"${COMPOSE[@]}" exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner --no-privileges' > "$out" \
  || { rm -f -- "$out"; fail "pg_dump lỗi"; }
[ -s "$out" ] || { rm -f -- "$out"; fail "bản sao lưu rỗng"; }
"${COMPOSE[@]}" exec -T postgres pg_restore -l < "$out" > /dev/null || fail "bản sao lưu không đọc được: $out"
chmod 600 "$out"
echo "Sao lưu trước triển khai: $out ($(wc -c < "$out") byte)"
ls -1t "$BACKUP_DIR"/pre-deploy_*.dump | tail -n +6 | xargs -r rm -f --

# 4. Đổi mã, dựng lại, bật lại chỉ api và worker.
git merge --ff-only "origin/$BRANCH"
"${COMPOSE[@]}" build api speaking-worker
"${COMPOSE[@]}" up -d --no-deps api speaking-worker

# 5. Đợi healthy.
wait_healthy() {
  local name=$1 s=none i
  for i in $(seq 1 "${DEPLOY_HEALTH_TRIES:-40}"); do
    s=$(docker inspect -f '{{.State.Health.Status}}' "$name" 2>/dev/null || echo none)
    [ "$s" = healthy ] && return 0
    sleep "${DEPLOY_HEALTH_SLEEP:-5}"
  done
  echo "$name: trạng thái cuối '$s'" >&2
  return 1
}
rollback_hint() {
  echo "Lùi mã: git -C $PWD checkout --detach ${prev:0:7} rồi dựng lại; nếu migration đã chạy, khôi phục từ $out (xem docs/deploy-vps.md)." >&2
}
wait_healthy breadtrans-api || { rollback_hint; fail "api không healthy (xem nhật ký trên VPS, không in ở đây)"; }
wait_healthy breadtrans-speaking-worker || { rollback_hint; fail "speaking-worker không healthy"; }
docker exec breadtrans-api wget -qO- http://127.0.0.1:3000/api/health >/dev/null || { rollback_hint; fail "/api/health lỗi"; }

echo "$target" > "$marker"
echo "DEPLOY_OK ${target:0:7}"
