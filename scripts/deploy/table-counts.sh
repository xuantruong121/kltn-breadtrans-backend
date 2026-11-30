#!/usr/bin/env bash
# In số dòng (đếm chính xác, không phải ước lượng) của mọi bảng trong schema public, mỗi dòng "bảng|số",
# sắp xếp theo tên. Chạy trên máy phát triển và trên VPS rồi `diff` hai kết quả: sau khi khôi phục
# bản sao, hai bên phải khớp (trừ những gì cố ý đổi, ví dụ PushSubscription bị xoá ở VPS).
# Chỉ đọc (SELECT).
#
# PSQL_CMD là lệnh chạy `psql -At` với SQL đọc từ stdin. Ví dụ:
#   máy phát triển:
#     PSQL_CMD='docker exec -i kltn-postgres psql -U postgres -d kltn_db -At' bash scripts/deploy/table-counts.sh > counts_dev.txt
#   VPS (trong /home/deploy/breadtrans):
#     PSQL_CMD='docker compose -f docker-compose.production.yml --env-file .env.production exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -At"' bash scripts/deploy/table-counts.sh > counts_vps.txt
set -euo pipefail
: "${PSQL_CMD:?Đặt PSQL_CMD (xem phần đầu tệp)}"

# Truy vấn thứ nhất sinh ra truy vấn đếm; truy vấn thứ hai chạy nó.
gen="select string_agg(format('select %L as t, count(*) as n from %I', table_name, table_name), ' union all ' order by table_name) from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE';"
count_sql=$(printf '%s' "$gen" | eval "$PSQL_CMD")
[ -n "$count_sql" ] || { echo "Không lấy được danh sách bảng" >&2; exit 1; }
printf '%s;' "$count_sql" | eval "$PSQL_CMD" | LC_ALL=C sort
