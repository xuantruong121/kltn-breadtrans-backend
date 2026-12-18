# Triển khai BreadTrans lên VPS

Tài liệu này mô tả cách đưa backend, cơ sở dữ liệu, Redis và worker chấm nói lên một VPS Ubuntu 24.04 bằng Docker Compose, đẩy bản sao cơ sở dữ liệu lên, và nối với giao diện chạy trên Vercel. Các lệnh chạy lần lượt theo thứ tự. Mọi bí mật (mật khẩu, khoá API) nằm trong `.env.production` trên VPS và **không bao giờ** vào git.

## 0. Kiến trúc

```
Trình duyệt ──https──> Vercel (giao diện Next.js, tên miền breadtrans.com)
     │
     └──https──> VPS: Caddy :80/:443 (api.breadtrans.com) ──> api :3000 ──> postgres (kltn_db)
                                                                  │  └────> redis
                                         speaking-worker (BullMQ) ─┘
                    postgres-backup: pg_dump mỗi ngày 00:01 (giờ Việt Nam)
```

- Chỉ Caddy mở cổng ra ngoài (80, 443). Postgres và Redis nằm trong mạng `internal` của Docker, không công bố cổng nào.
- Cơ sở dữ liệu trên VPS tên **`kltn_db`**, vì tác vụ chép bản sao lưu lên R2 chỉ nhận tệp `kltn_db_YYYYMMDD_HHMMSS.dump`.
- Thư mục triển khai: `/home/deploy/breadtrans`. **Không dùng `/home/deploy/app`**: đó là thư mục của một dự án khác (ToTo Barbershop) trên máy khác, và quy trình tự động của dự án đó chạy `git reset --hard` ở đấy.
- Các tệp ảnh, âm thanh, PDF ở Cloudflare R2, không nằm trong bản sao lưu cơ sở dữ liệu. Cơ sở dữ liệu chỉ giữ địa chỉ của chúng.

## 1. Bí mật đã lộ trong repository công khai: phải thay

Repository công khai nên mọi thứ từng commit coi như ai cũng đọc được, kể cả lịch sử. Kiểm tra ngày 30/11/2026 (so từng giá trị trong `.env` thật với toàn bộ tệp theo dõi và lịch sử git) cho thấy:

| Bí mật | Nơi lộ | Việc phải làm |
|---|---|---|
| `JWT_SECRET` của máy phát triển | Ba script QA (đã gỡ khỏi mã) và 3 commit cũ | Production dùng giá trị **sinh mới**. Máy phát triển nên đổi `JWT_SECRET` trong `.env` (mọi phiên đăng nhập cũ hết hiệu lực) |
| Khoá riêng VAPID của máy phát triển | 2 commit cũ | Production dùng cặp VAPID **sinh mới** (`npx web-push generate-vapid-keys`) và đặt khoá công khai mới vào `NEXT_PUBLIC_VAPID_PUBLIC_KEY` trên Vercel |
| Mật khẩu chung của 4 tài khoản mẫu (`admin@` và `student1–3@breadtrans.com`) | `prisma/seed.ts`, hơn 20 script QA | `scripts/deploy/after-restore.sh` đặt mật khẩu mới ngẫu nhiên trên VPS |

Các khoá khác (Gemini, R2, Azure, SMTP, PayOS, Google, OTP, `JWT_REFRESH_SECRET`) **không** thấy trong mã hay lịch sử; có thể dùng lại giá trị đang chạy. Việc quét dùng mẫu chuỗi nên chỉ chứng minh được "không thấy", không chứng minh được "không có".

Không xoá lịch sử git (viết lại hàng trăm commit trên repository công khai gây hại nhiều hơn lợi); thay khoá mới là đủ.

## 2. Chuẩn bị

Cần có: địa chỉ IP của VPS, mật khẩu `root` do nhà cung cấp gửi (lưu trong trình quản lý mật khẩu, không dán vào chat hay vào tệp trong repository), và một máy Windows có OpenSSH (`ssh -V`).

### 2.1. Tạo khoá SSH (trên máy anh, PowerShell)

```powershell
ssh-keygen -t ed25519 -f $HOME\.ssh\breadtrans_vps -C "breadtrans-vps"
```

Đặt passphrase. Hai tệp tạo ra: `breadtrans_vps` (khoá riêng, giữ kín) và `breadtrans_vps.pub` (khoá công khai).

## 3. Cài đặt máy chủ (một lần, bằng root)

Vào lần đầu bằng mật khẩu root của nhà cung cấp: `ssh root@<IP>`. Sau đó:

```bash
# Cập nhật hệ thống, múi giờ
apt update && apt -y upgrade
timedatectl set-timezone Asia/Ho_Chi_Minh

# Người dùng deploy, đăng nhập bằng khoá
adduser --disabled-password --gecos "" deploy
usermod -aG sudo deploy
echo 'deploy ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/90-deploy && chmod 440 /etc/sudoers.d/90-deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
# Dán MỘT dòng nội dung tệp breadtrans_vps.pub (không phải khoá riêng) rồi nhấn Ctrl+D:
cat >> /home/deploy/.ssh/authorized_keys
chown deploy:deploy /home/deploy/.ssh/authorized_keys && chmod 600 /home/deploy/.ssh/authorized_keys
```

**Mở cửa sổ PowerShell thứ hai và kiểm tra đăng nhập bằng khoá trước khi khoá chặt SSH:**

```powershell
ssh -i $HOME\.ssh\breadtrans_vps deploy@<IP>
```

Chỉ khi vào được, quay lại phiên root và khoá chặt `sshd`. Tệp phải đặt tên bắt đầu bằng `00-` vì `sshd` lấy giá trị đầu tiên đọc được và Ubuntu có sẵn tệp `50-cloud-init.conf` có thể bật lại đăng nhập bằng mật khẩu:

```bash
cat > /etc/ssh/sshd_config.d/00-breadtrans.conf <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
EOF
sshd -t && systemctl reload ssh
```

Rồi kiểm tra lại: `ssh -i ... deploy@<IP>` vẫn vào được; `ssh root@<IP>` bị từ chối. Đừng đóng phiên root cũ cho tới khi chắc chắn.

```bash
# Tường lửa: chỉ 22, 80, 443 (443/udp cho HTTP/3)
apt -y install ufw fail2ban unattended-upgrades
ufw default deny incoming && ufw default allow outgoing
ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp
ufw --force enable
systemctl enable --now fail2ban
echo unattended-upgrades unattended-upgrades/enable_auto_updates boolean true | debconf-set-selections
dpkg-reconfigure -f noninteractive unattended-upgrades

# Docker Engine và plugin compose, từ kho chính thức của Docker
apt -y install ca-certificates curl
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo ${UBUNTU_CODENAME:-$VERSION_CODENAME}) stable" > /etc/apt/sources.list.d/docker.list
apt update && apt -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
usermod -aG docker deploy
install -d -o deploy -g deploy /home/deploy/breadtrans
```

Lưu ý: cổng mà Docker công bố **vượt qua** `ufw`. Vì vậy `docker-compose.production.yml` chỉ công bố 80 và 443 của Caddy; không bao giờ thêm `ports:` cho Postgres hay Redis.

## 4. Kết nối VPS trong Remote Explorer (VS Code)

1. Cài tiện ích **Remote - SSH** (Microsoft).
2. Mở `C:\Users\<tên>\.ssh\config` và thêm một mục **mới**, giữ nguyên các mục cũ:
   ```
   Host breadtrans-vps
       HostName <IP VPS>
       User deploy
       Port 22
       IdentityFile ~/.ssh/breadtrans_vps
       IdentitiesOnly yes
   ```
   (Nếu máy đã có mục của VPS khác, ví dụ `toto-vps` đăng nhập `root`, **không dùng lại** và không mở thư mục của nó.)
3. Mở Remote Explorer, chọn danh sách **Remotes (Tunnels/SSH)**, bấm **Refresh**: `breadtrans-vps` hiện dưới mục SSH. Cách khác: nút **+** cạnh SSH, nhập `ssh deploy@<IP> -i ~/.ssh/breadtrans_vps`, chọn tệp config ở trên.
4. Bấm biểu tượng **Connect in New Window** cạnh `breadtrans-vps`. Lần đầu chọn nền tảng **Linux** và **Continue** ở hộp dấu vân tay máy chủ; VS Code tự cài VS Code Server trên VPS.
5. **File → Open Folder** `/home/deploy/breadtrans`. **Terminal → New Terminal** chạy lệnh ngay trên VPS; sửa `.env.production` bằng chính VS Code.
6. Lỗi thường gặp:
   - `Permission denied (publickey)`: khoá công khai chưa vào `authorized_keys` (tệp quyền 600, thư mục `.ssh` quyền 700, đúng chủ sở hữu `deploy`).
   - `Host key verification failed` hoặc cảnh báo dấu vân tay đổi: IP từng thuộc máy khác; xoá dòng cũ bằng `ssh-keygen -R <IP>` rồi vào lại.
   - Cửa sổ treo ở "Setting up SSH Host": kiểm tra `ssh -i ... deploy@<IP>` chạy được ngoài VS Code; VPS cần ra được Internet để tải VS Code Server.

## 5. Mã nguồn và `.env.production`

```bash
cd /home/deploy/breadtrans
git clone https://github.com/<tài khoản>/kltn-breadtrans-backend.git .
git checkout develop        # nhánh đã gộp các thay đổi triển khai
cp .env.production.example .env.production
chmod 600 .env.production
```

Mở `.env.production` bằng VS Code trên VPS và điền giá trị thật theo chú thích trong tệp. Sinh mới trên VPS: `POSTGRES_PASSWORD` và `REDIS_PASSWORD` bằng `openssl rand -hex 32` (chỉ chữ và số, vì mật khẩu Postgres nằm trong địa chỉ kết nối và các ký tự `/ + = @ : # ?` làm hỏng nó), `JWT_SECRET`, `JWT_REFRESH_SECRET`, `OTP_SECRET` bằng `openssl rand -base64 48`, và cặp VAPID. Các khoá bên thứ ba lấy từ `.env` máy phát triển; anh tự chép, không gửi qua chat hay lưu vào git. Dùng chung bucket R2 với máy phát triển nghĩa là hai môi trường chạm cùng tệp.

Chưa có tên miền: `API_HOST=api.<IP viết bằng dấu gạch>.sslip.io` (IP `203.0.113.10` thì `api.203-0-113-10.sslip.io`). Caddy tự xin chứng chỉ Let's Encrypt cho tên này. Nếu Caddy báo vượt hạn mức của Let's Encrypt cho `sslip.io`, đổi sang một tên miền con khác hoặc mua tên miền sớm.

Kiểm tra cấu hình trước khi chạy (thiếu biến thì lệnh dừng, không có mật khẩu mặc định):

```bash
docker compose -f docker-compose.production.yml --env-file .env.production config > /dev/null && echo "cấu hình hợp lệ"
```

## 6. Đẩy toàn bộ cơ sở dữ liệu lên VPS

Chỉ khởi động Postgres và Redis **trước**, chưa khởi động `api`: container `api` chạy `prisma migrate deploy` khi khởi động, sẽ tạo schema trống và làm hỏng bước khôi phục.

```bash
docker compose -f docker-compose.production.yml --env-file .env.production up -d postgres redis
docker compose -f docker-compose.production.yml --env-file .env.production ps
```

### 6.1. Trên máy phát triển: tạo bản sao (chỉ đọc kltn_db)

Dùng `docker cp`, không dùng chuyển hướng `>` của PowerShell (nó làm hỏng tệp nhị phân):

```powershell
docker exec kltn-postgres pg_dump -U postgres -d kltn_db -Fc --no-owner --no-privileges -f /tmp/kltn_db_for_vps.dump
docker cp kltn-postgres:/tmp/kltn_db_for_vps.dump .\kltn_db_for_vps.dump
docker exec kltn-postgres rm /tmp/kltn_db_for_vps.dump
Get-FileHash .\kltn_db_for_vps.dump -Algorithm SHA256
```

Đây là ảnh chụp tại thời điểm chạy lệnh; thay đổi về sau trên máy phát triển không tự sang VPS. Dừng dùng ứng dụng phát triển trong lúc chép nếu muốn bản sao khớp tuyệt đối.

### 6.2. Chép lên VPS

```powershell
scp -i $HOME\.ssh\breadtrans_vps .\kltn_db_for_vps.dump deploy@<IP>:/home/deploy/breadtrans/
```

Trên VPS: `chmod 600 kltn_db_for_vps.dump && sha256sum kltn_db_for_vps.dump` và so với giá trị ở máy phát triển (không phân biệt chữ hoa thường).

### 6.3. Khôi phục

```bash
cd /home/deploy/breadtrans
docker compose -f docker-compose.production.yml --env-file .env.production exec -T postgres \
  sh -c 'pg_restore --no-owner --no-privileges --exit-on-error -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < kltn_db_for_vps.dump
```

### 6.4. Đối chiếu số dòng từng bảng với máy phát triển

`scripts/deploy/table-counts.sh` đếm chính xác số dòng của mọi bảng (118 bảng gồm cả `_prisma_migrations`), chỉ đọc. Chạy ở hai nơi rồi so hai kết quả.

Trên VPS (trong `/home/deploy/breadtrans`):

```bash
PSQL_CMD='docker compose -f docker-compose.production.yml --env-file .env.production exec -T postgres sh -c "psql -U \"\$POSTGRES_USER\" -d \"\$POSTGRES_DB\" -At"' \
  bash scripts/deploy/table-counts.sh > counts_vps.txt
```

Trên máy phát triển (Git Bash, trong thư mục backend):

```bash
PSQL_CMD='docker exec -i kltn-postgres psql -U postgres -d kltn_db -At' bash scripts/deploy/table-counts.sh > counts_dev.txt
```

Chép `counts_vps.txt` về máy phát triển (hoặc ngược lại) và chạy `diff counts_dev.txt counts_vps.txt`. Ngay sau khi khôi phục hai tệp phải giống hệt nhau. Sau bước 6.5 chỉ được khác dòng `PushSubscription` (VPS là 0). Nếu máy phát triển được dùng thêm sau lúc sao thì những bảng ứng dụng ghi thêm sẽ lệch; đó là bình thường nhưng phải giải thích được từng dòng. Kiểm tra thêm: `_prisma_migrations` cùng số dòng, và các chuỗi tự tăng khớp (`npm run db:resync-sequences` trong container nếu lệch).

### 6.5. Đổi mật khẩu tài khoản mẫu và dọn phiên

Cần ảnh `api` đã build (script băm bcrypt bằng chính thư viện của ứng dụng):

```bash
docker compose -f docker-compose.production.yml --env-file .env.production build api
bash scripts/deploy/after-restore.sh --yes
```

Script đặt mật khẩu ngẫu nhiên mới cho `admin@` và `student1–3@breadtrans.com` (in **một lần** ra màn hình, lưu ngay vào trình quản lý mật khẩu), xoá `refreshToken`, `sessionToken` của bảng `User` và toàn bộ `PushSubscription`. Chỉ sửa cơ sở dữ liệu trong Postgres của VPS.

### 6.6. Xoá tệp sao

```bash
shred -u kltn_db_for_vps.dump
```

Giữ bản gốc ở máy phát triển (thư mục sao lưu), không để bản nào trong repository.

## 7. Khởi động toàn bộ và kiểm tra

```bash
docker compose -f docker-compose.production.yml --env-file .env.production up -d --build
docker compose -f docker-compose.production.yml --env-file .env.production ps        # tất cả healthy
docker compose -f docker-compose.production.yml --env-file .env.production logs --tail 50 api
curl -fsS https://<API_HOST>/api/health
```

Container `api` chạy `prisma migrate deploy` khi khởi động: với cơ sở dữ liệu đã khôi phục không có migration nào chờ. Kiểm tra: `docker compose ... exec api npx prisma migrate status` báo "Database schema is up to date".

Lần đầu Caddy cần 10–60 giây để xin chứng chỉ; xem `docker compose ... logs caddy`.

## 8. Nối Vercel, Google và PayOS

**Vercel** (Project → Settings → Environment Variables, môi trường Production; sau đó Redeploy):

| Biến | Giá trị |
|---|---|
| `API_ORIGIN` | `https://<API_HOST>` (không có `/` cuối) |
| `NEXT_PUBLIC_API_URL` | `https://<API_HOST>` (Production, từ 15/12/2026; bản Preview giữ `/api`) |
| `NEXT_PUBLIC_SOCKET_URL` | `https://<API_HOST>` |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | khoá công khai VAPID mới |

**Từ 15/12/2026 trình duyệt gọi thẳng `https://<API_HOST>`** (tên miền con của cùng tên miền với giao diện, nên là cùng một site). Trước đó trình duyệt gọi `/api` và Next.js chuyển tiếp sang VPS; cách đó làm Caddy bỏ tiêu đề IP của Vercel nên API chỉ thấy IP của Vercel (kiểm ngày 15/12/2026: IP trong `UserConsent` không phải IP người đăng ký), mọi giới hạn theo IP tính chung và IP ghi trong bản ghi sai. Cookie refresh khi đó có đường dẫn `/auth` (`AUTH_COOKIE_PATH` để trống), `SameSite=Strict` vẫn gửi được vì cùng site. `API_ORIGIN` và đường chuyển tiếp `/api` giữ lại làm đường lùi và cho bản Preview. Backend cần `CORS_ORIGIN` và `FRONTEND_URL` đúng địa chỉ Vercel (khớp chính xác, không có `/` cuối); các bản Preview của Vercel có địa chỉ khác sẽ không được phép.

**Google OAuth** (Google Cloud Console → Credentials): thêm địa chỉ Vercel vào *Authorized JavaScript origins*; thêm `https://<API_HOST>/auth/google/callback` vào *Authorized redirect URIs*; `GOOGLE_CALLBACK_URL` trong `.env.production` giống hệt.

**PayOS** (bảng điều khiển PayOS): URL webhook là `https://<API_HOST>/api/payments/payos/webhook`.

**Tên miền `breadtrans.com` (nối ngày 02/12/2026):** web là `https://breadtrans.com` (`www` chuyển hướng 307 về tên gốc), API là `https://api.breadtrans.com`. Các bước đã làm, theo thứ tự:

1. Cloudflare DNS: bản ghi `A api` trỏ về IP VPS, CNAME cho `@` và `www` theo giá trị Vercel hiển thị. **Cả ba đều "DNS only" (đám mây xám).** Không bật proxy: với `api` proxy làm hỏng cookie và websocket, với web thì Vercel đã có CDN và chứng chỉ riêng. Cảnh báo "Proxying is required" của Cloudflare bỏ qua được.
2. Vercel → Settings → Domains: thêm `breadtrans.com`, thêm `www.breadtrans.com` và chọn chuyển hướng về tên gốc.
3. Google Cloud Console: thêm `https://breadtrans.com` vào *Authorized JavaScript origins* và `https://api.breadtrans.com/auth/google/callback` vào *Authorized redirect URIs*. Thêm trước, xoá địa chỉ cũ sau.
4. `.env.production` trên VPS: `API_HOST=api.breadtrans.com`, `FRONTEND_URL=https://breadtrans.com`, `CORS_ORIGIN=https://breadtrans.com,https://<dự án>.vercel.app` (giữ địa chỉ Vercel để lùi được), `GOOGLE_CALLBACK_URL=https://api.breadtrans.com/auth/google/callback`. Rồi `up -d caddy api speaking-worker`; Caddy xin chứng chỉ trong 10–60 giây. Không cần `--build`, không đụng Postgres hay Redis.
5. Vercel: `API_ORIGIN` và `NEXT_PUBLIC_SOCKET_URL` đổi sang `https://api.breadtrans.com`, rồi Redeploy (biến `NEXT_PUBLIC_*` nhúng lúc build).
6. PayOS: URL webhook đổi sang `https://api.breadtrans.com/api/payments/payos/webhook`.

Từ bước 4 đến bước 5 web và API đứt kết nối khoảng 1–2 phút, nên làm liền một mạch. Cookie đăng nhập gắn theo địa chỉ web nên mọi người phải đăng nhập lại một lần.

Kiểm tra bên ngoài (02/12/2026): `/api/health` trả 200 với chứng chỉ hợp lệ; `http://` chuyển 308 sang `https://`; Swagger `/api/docs` trả 404 trên production; một `Origin` lạ bị từ chối. Nếu `nslookup` treo trên máy cá nhân, thử `nslookup <tên> 1.1.1.1`: máy có thể không với tới DNS IPv6 mặc định.

## 9. Sao lưu

- `postgres-backup` chạy `pg_dump -Fc` mỗi ngày 00:01 giờ Việt Nam, kiểm tra bằng `pg_restore -l`, giữ 14 ngày, ghi vào `db-backups/` (ngoài thể tích dữ liệu Postgres).
- 00:02 tác vụ trong `api` chép bản mới lên bucket sao lưu R2 (riêng, không công khai).
- **Thư mục trên R2:** VPS để trống `R2_BACKUP_PREFIX` nên ghi vào `database-backups/`; máy phát triển đặt `R2_BACKUP_PREFIX=database-backups-dev`. Trước 02/12/2026 hai bên ghi chung một thư mục, tên tệp chỉ khác nhau đến từng giây nên có thể đè nhau. Muốn diễn tập khôi phục bản **production** từ máy phát triển: `R2_BACKUP_PREFIX=database-backups npm run db:restore:drill:r2`.
- **Thử khôi phục thật** (làm một lần ngay sau khi triển khai, rồi định kỳ): khôi phục bản sao lưu mới nhất vào một cơ sở dữ liệu tạm tên khác và so số dòng:

```bash
cd /home/deploy/breadtrans
LATEST=$(ls -t db-backups/kltn_db_*.dump | head -1); echo "$LATEST"
docker compose -f docker-compose.production.yml --env-file .env.production exec -T postgres sh -c 'createdb -U "$POSTGRES_USER" drill_test'
docker compose -f docker-compose.production.yml --env-file .env.production exec -T postgres sh -c 'pg_restore --no-owner --no-privileges --exit-on-error -U "$POSTGRES_USER" -d drill_test' < "$LATEST"
docker compose -f docker-compose.production.yml --env-file .env.production exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d drill_test -At -c "select count(*) from \"User\""'
docker compose -f docker-compose.production.yml --env-file .env.production exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" drill_test'
```

Bản sao lưu chỉ có giá trị khi đã khôi phục được; ghi kết quả vào nhật ký.

## 10. Vận hành hằng ngày

- **Cập nhật phiên bản:** `git pull` rồi `docker compose -f docker-compose.production.yml --env-file .env.production up -d --build`. Migration mới tự chạy khi `api` khởi động.
- **Xem nhật ký:** `docker compose ... logs -f --tail 100 api` (hoặc `speaking-worker`, `caddy`).
- **Khởi động lại một dịch vụ:** `docker compose ... restart api`.
- **Tuyệt đối không chạy:** `docker compose down -v`, `docker volume prune`, `docker system prune --volumes`: chúng xoá thể tích dữ liệu Postgres. `docker compose down` (không `-v`) an toàn.
- **Không bao giờ chạy seed trên VPS:** `prisma/seed.ts` không có trong ảnh production và tự từ chối khi `NODE_ENV=production`.
- **Trước khi bảo trì lớn:** sao lưu có nhãn bằng `pg_dump -Fc` (cách ở mục 6.1, đổi tên tệp cho rõ), chép về máy phát triển.

## 11. Sự cố thường gặp

| Triệu chứng | Nguyên nhân thường gặp | Cách xử lý |
|---|---|---|
| `compose` dừng với "POSTGRES_PASSWORD is required" | Thiếu biến hoặc quên `--env-file .env.production` | Thêm biến, chạy lại với `--env-file` |
| Caddy không có chứng chỉ | DNS chưa trỏ đúng, cổng 80/443 bị chặn, hoặc vượt hạn mức Let's Encrypt | `logs caddy`; kiểm `ufw status`; đổi tên miền con |
| Giao diện báo lỗi CORS | `CORS_ORIGIN` không khớp chính xác địa chỉ Vercel | Sửa `.env.production`, `up -d` lại `api` |
| Đăng nhập xong bị đăng xuất khi tải lại | Đường dẫn cookie không khớp cách gọi: gọi thẳng API thì `AUTH_COOKIE_PATH` phải trống (`/auth`); qua `/api` của Vercel thì phải `/api/auth` | Đặt `NEXT_PUBLIC_API_URL` và `AUTH_COOKIE_PATH` cùng một cách (thẳng: `https://<API_HOST>` và trống; qua proxy: `/api` và `/api/auth`); Redeploy và `up -d api` |
| Chấm nói không chạy | Worker không thấy Redis hoặc `MOCK_AZURE_SPEECH` sai | `logs speaking-worker`; kiểm `.env.production` |
| `migrate deploy` báo lỗi lúc khởi động `api` | Khôi phục chưa xong hoặc cơ sở dữ liệu khác | Không sửa tay; xem `logs api` rồi hỏi |

## 12. CI/CD: tự triển khai khi `main` có commit mới

`main` là nhánh production (`GIT_WORKFLOW.md`: chỉ nhận merge từ `develop` qua pull request). Push lên `develop` chỉ chạy CI, **không** triển khai; việc merge PR `develop` → `main` mới là lúc đưa lên VPS. Vì migration tự chạy trên DB thật, việc triển khai phải là một quyết định có chủ ý, không đi theo từng commit đang làm dở.

Luồng: merge vào `main` → job `quality` của `.github/workflows/ci.yml` (lint, tsc, test) → nếu xanh, job `deploy` SSH vào VPS và chạy `scripts/deploy/deploy.sh`. Giao diện không nằm trong luồng này: Vercel tự dựng khi push repo frontend.

`deploy.sh` (chạy trên VPS) làm theo thứ tự và dừng ở lỗi đầu tiên: giữ khoá chạy một lần; `git fetch`, thoát nếu bản mới nhất đã được triển khai thành công (mã ghi trong `~/pre-deploy-backups/deployed-sha`, chỉ ghi sau khi `healthy`, nên dựng lỗi rồi chạy lại job thì dựng lại); **sao lưu DB trước** (`pg_dump`, kiểm `pg_restore -l`, giữ 5 bản gần nhất trong `~/pre-deploy-backups`, ngoài repo); `git merge --ff-only`; `build api speaking-worker`; `up -d --no-deps api speaking-worker`; đợi cả hai `healthy`; gọi `/api/health`; ghi `deployed-sha`. Nó **không bao giờ** chạm Postgres, Redis, Caddy hay volume, không dùng `down`, `-v` hay `git reset --hard`, và không in nhật ký dịch vụ ra đầu ra của CI (repo công khai nên nhật ký Actions ai cũng đọc được).

### Cài đặt (một lần)

1. **Khoá riêng cho CI** (Git Bash trên máy phát triển, không đặt passphrase vì khoá bị giới hạn ở bước 2):
   ```bash
   ssh-keygen -t ed25519 -f ~/.ssh/breadtrans_ci -C "github-actions-deploy" -N ""
   cat ~/.ssh/breadtrans_ci.pub
   ```
2. **Giới hạn khoá trên VPS**: thêm khoá công khai vào `~/.ssh/authorized_keys` của user `deploy` **với lệnh ép buộc**, để khoá này chỉ chạy được đúng một script dù ai cầm nó:
   ```bash
   echo 'restrict,command="bash /home/deploy/breadtrans/scripts/deploy/deploy.sh" ssh-ed25519 AAAA…(dán khoá công khai) github-actions-deploy' >> ~/.ssh/authorized_keys
   ```
3. **Ghim khoá máy chủ** (để CI không tin ở lần kết nối đầu): trên VPS in dòng `known_hosts`, kiểm rằng địa chỉ đầu dòng đúng là địa chỉ anh vẫn SSH vào:
   ```bash
   echo "$(hostname -I | cut -d' ' -f1) $(cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub)"
   ```
4. **GitHub** (repo backend → Settings → Environments → New environment `production`): trong *Deployment branches* chọn **Selected branches: `main`**; thêm 4 *Environment secrets*: `VPS_HOST` (địa chỉ IP), `VPS_USER` (`deploy`), `VPS_SSH_KEY` (toàn bộ nội dung tệp `~/.ssh/breadtrans_ci`, gồm cả dòng BEGIN/END), `VPS_KNOWN_HOSTS` (dòng ở bước 3). Sau đó xoá tệp khoá riêng trên máy phát triển (`rm ~/.ssh/breadtrans_ci`); cần thì sinh lại.
5. **Chuyển VPS sang `main`** (một lần; làm sau khi PR `develop` → `main` có `scripts/deploy/deploy.sh` đã được merge): `cd /home/deploy/breadtrans && git fetch origin && git checkout main && git pull --ff-only`. VPS phải ở `main` thì script mới chạy (nó từ chối ở nhánh khác). Từ lần merge kế tiếp, CI/CD tự làm.
6. Khuyến nghị: bật *branch protection* cho `main` (bắt buộc PR, chặn force-push). Ai ghi được vào `main` là chạy được mã trên VPS.

### Kiểm tra

Merge một PR `develop` → `main` (hoặc push một commit nhỏ vào `main` nếu anh được phép). Trong tab **Actions** thấy `quality` rồi `Deploy to VPS` xanh, dòng cuối của job là `DEPLOY_OK <mã 7 ký tự>`. Trên VPS: `git log --oneline -1` khớp, `docker compose ... ps` báo `api` và `speaking-worker` healthy.

Kiểm chứng đường SSH (30/11/2026): sau khi merge PR #102 vào `main`, job `Deploy to VPS` xanh trong 6 giây và log ghi `Đã ở 23a2e56; không có gì để triển khai.` Khoá ép buộc, khoá máy chủ được ghim và quyền của user `deploy` chạy đúng; lượt đó chưa có thay đổi nào để dựng lại.

### Khi triển khai hỏng

`deploy.sh` in `DEPLOY_FAILED: …` và dừng; nếu `api` không healthy nó in thêm cách lùi. Bản sao lưu trước triển khai nằm ở `~/pre-deploy-backups/pre-deploy_<ngày>_<mã cũ>.dump`.
- Mã hỏng nhưng DB chưa đổi: trên VPS `git checkout --detach <mã cũ>`, rồi `docker compose -f docker-compose.production.yml --env-file .env.production build api speaking-worker && docker compose -f docker-compose.production.yml --env-file .env.production up -d --no-deps api speaking-worker`. Sau đó sửa lỗi trên `develop`; nhớ `git checkout main` và `rm ~/pre-deploy-backups/deployed-sha` trước khi CI chạy lại (script từ chối khi VPS không ở nhánh `main`, và phải quên bản đã ghi vì đang chạy mã cũ).
- Migration đã chạy: **không** tự `down`; khôi phục từ bản sao lưu bằng cách như mục 9 (vào DB tạm trước, so số dòng, rồi mới quyết định). Việc ghi đè DB thật cần anh duyệt từng lệnh.

### Giới hạn cần biết

- Chỉ `api` và `speaking-worker` được dựng lại. Đổi `Caddyfile`, `postgres`, `redis`, `postgres-backup` hoặc `.env.production` vẫn làm tay: `up -d <dịch vụ>` đúng dịch vụ đó.
- Migration chạy tự động khi `api` khởi động (`prisma migrate deploy`) trên DB thật, ngay sau bản sao lưu. Migration xoá hoặc đổi cột cần xem xét kỹ trước khi push.
- Khi chạy xong `deploy.sh` đã lấy `origin/main` mới nhất lúc đó, có thể mới hơn commit đã qua CI nếu có hai lần push sát nhau (lượt sau đứng chờ trong hàng đợi, không bị huỷ).
