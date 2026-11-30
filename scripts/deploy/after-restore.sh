#!/usr/bin/env bash
# Chạy MỘT LẦN trên VPS, ngay sau khi khôi phục bản sao của kltn_db vào Postgres của VPS
# (docs/deploy-vps.md, bước "Đẩy DB"). Chỉ sửa cơ sở dữ liệu TRONG container Postgres của VPS;
# không chạm kltn_db trên máy phát triển.
#
# Việc làm:
#   1. đặt mật khẩu mạnh ngẫu nhiên mới cho 4 tài khoản mẫu (admin@ và student1-3@breadtrans.com):
#      mật khẩu cũ nằm trong mã nguồn công khai (prisma/seed.ts và các script QA);
#   2. xoá refreshToken và sessionToken còn trong bảng User (phiên của máy phát triển);
#   3. xoá toàn bộ PushSubscription (đăng ký thông báo của trình duyệt phát triển).
#
# Mật khẩu mới chỉ in ra màn hình MỘT lần: lưu vào trình quản lý mật khẩu ngay.
# Cách chạy (trong /home/deploy/breadtrans, đã build ảnh api):  bash scripts/deploy/after-restore.sh --yes
set -euo pipefail
cd "$(dirname "$0")/../.."

if [ "${1:-}" != "--yes" ]; then
  echo "Thêm --yes để xác nhận: script sửa dữ liệu trong Postgres của VPS." >&2
  exit 2
fi
[ -f .env.production ] || { echo "Thiếu .env.production" >&2; exit 1; }
command -v openssl >/dev/null || { echo "Thiếu openssl" >&2; exit 1; }

COMPOSE=(docker compose -f docker-compose.production.yml --env-file .env.production)

# psql trong container postgres, dùng POSTGRES_USER và POSTGRES_DB của chính container đó.
psql_in() {
  "${COMPOSE[@]}" exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -At "$@"' sh "$@"
}

db_name=$("${COMPOSE[@]}" exec -T postgres sh -c 'printf %s "$POSTGRES_DB"')
if [ "$db_name" != "kltn_db" ]; then
  echo "Từ chối: POSTGRES_DB là '$db_name', không phải kltn_db của VPS." >&2
  exit 1
fi
users_before=$(printf 'SELECT count(*) FROM "User";' | psql_in)
[ "$users_before" -gt 0 ] || { echo "Bảng User trống: chưa khôi phục bản sao?" >&2; exit 1; }

# Luật mật khẩu của hệ thống: 8 ký tự trở lên, có chữ hoa, chữ số và ký tự đặc biệt.
make_password() { printf 'Bt%s9!' "$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9' | head -c 16)"; }

hash_password() {
  # Băm bcrypt (12 vòng) bằng chính thư viện của ứng dụng; mật khẩu đi qua stdin, không lộ trên dòng lệnh.
  printf '%s' "$1" | "${COMPOSE[@]}" run --rm -T --no-deps --entrypoint node api -e \
    "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>require('bcrypt').hash(s,12).then(h=>process.stdout.write(h)))"
}

echo "== Mật khẩu mới của 4 tài khoản mẫu (chỉ hiện một lần)"
for email in admin@breadtrans.com student1@breadtrans.com student2@breadtrans.com student3@breadtrans.com; do
  pw=$(make_password)
  hash=$(hash_password "$pw")
  case "$hash" in '$2'*) ;; *) echo "Băm mật khẩu cho $email lỗi" >&2; exit 1 ;; esac
  n=$(printf 'WITH u AS (UPDATE "User" SET password = :'"'"'h'"'"' WHERE email = :'"'"'e'"'"' RETURNING 1) SELECT count(*) FROM u;' \
        | psql_in -v h="$hash" -v e="$email")
  [ "$n" = "1" ] || { echo "Không tìm thấy đúng một dòng cho $email (n=$n)" >&2; exit 1; }
  printf '  %-28s %s\n' "$email" "$pw"
done

echo "== Xoá phiên và đăng ký thông báo của máy phát triển"
printf 'UPDATE "User" SET "refreshToken" = NULL, "sessionToken" = NULL;' | psql_in >/dev/null
printf 'DELETE FROM "PushSubscription";' | psql_in >/dev/null

users_after=$(printf 'SELECT count(*) FROM "User";' | psql_in)
echo "== Xong. Số tài khoản: $users_before trước, $users_after sau."
echo "FLAG=AFTER_RESTORE_DONE"
