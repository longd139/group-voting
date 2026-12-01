# Website Bình Chọn Nhóm (Local + Cloudflare Quick Tunnel)

Ứng dụng bình chọn nhóm chạy trực tiếp trên máy Windows (Node.js + Express + SQLite), chia sẻ cho điện thoại/máy tính khác qua Cloudflare Quick Tunnel mà không cần tài khoản cloud, tên miền, đăng nhập hay file `.env`.

## Cấu trúc thư mục

- `src/config.js`: Cấu hình tập trung (cổng, tên đợt mẫu, quy tắc MSSV, giới hạn tần suất gửi phiếu).
- `src/db.js`: Khởi tạo SQLite (`data/voting.db`), seed 1 đợt mẫu + 5 nhóm khi chạy lần đầu.
- `src/app.js`, `src/server.js`: Máy chủ Express phục vụ giao diện và API trên cùng cổng (mặc định `127.0.0.1:3000`).
- `src/cli.js`, `src/adminService.js`: Công cụ quản lý qua terminal; trang quản trị cục bộ nằm tại /admin.
- `public/`: Giao diện HTML/CSS/JavaScript thuần, tiếng Việt, ưu tiên điện thoại.
- `tests/voting.test.js`: Bộ kiểm thử tự động (chạy trên database tạm, không ảnh hưởng dữ liệu thật).

## Các bước sử dụng (copy/paste trên PowerShell)

### 1. Cài đặt

```powershell
cd D:\TuAnhLiem\group-voting
npm run setup
```

### 2. Chạy máy chủ (Terminal 1)

```powershell
npm start
```

Khi chạy lần đầu, hệ thống tự tạo `data/voting.db` với **1 đợt mẫu (mặc định ĐÃ ĐÓNG)** và **5 nhóm mẫu**. Dữ liệu được giữ nguyên khi khởi động lại.

### 3. Xem và sửa danh sách nhóm (Terminal 2)

> Lưu ý: Mọi lệnh quản lý chỉ chạy trên terminal máy chủ, không có HTTP endpoint. Các lệnh an toàn ngay cả khi `npm start` đang chạy.

Xem danh sách đợt và ID từng nhóm:

```powershell
npm run poll:list
```

Sửa thông tin nhóm (chỉ thực hiện trước khi mở bình chọn):

```powershell
npm run poll:update-group -- --id 1 --name "Nhóm 1 - Tên mới" --project "Đề tài mới" --desc "Mô tả ngắn"
```

Hoặc thêm nhóm mới:

```powershell
npm run poll:add-group -- --name "Nhóm 7" --project "Tên đề tài" --desc "Mô tả ngắn"
```

Đồng bộ tự động cột `Tên nhóm` (unique) từ Google Sheet đã cấu hình trong `src/config.js`:

```powershell
npm run poll:sync-sheet
```

Nếu muốn đổi quy tắc MSSV, cổng mặc định hoặc tên đợt mẫu, chỉnh trực tiếp trong `src/config.js`.

### 4. Mở bình chọn

```powershell
npm run poll:open
```

*(Khuyến nghị: Chỉ mở bình chọn và chia sẻ link ngay lúc bắt đầu phiên bình chọn, và đóng ngay khi kết thúc.)*

### 5. Cài đặt (nếu chưa có) và mở Cloudflare Quick Tunnel (Terminal 2)

Nếu máy chưa có `cloudflared`, cài bằng `winget`:

```powershell
winget install --id Cloudflare.cloudflared
```

Chạy Quick Tunnel trỏ về cổng `3000`:

```powershell
cloudflared tunnel --url http://127.0.0.1:3000
```

Trong terminal sẽ hiện một đường dẫn dạng `https://xxxx-xxxx.trycloudflare.com`.

### 6. Chia sẻ link cho người tham gia

- Gửi đường dẫn `https://xxxx-xxxx.trycloudflare.com` cho sinh viên/người tham gia.
- Điện thoại dùng Wi-Fi khác hoặc 4G/5G đều truy cập được.
- **Lưu ý quan trọng:**
  - Không cần tài khoản Cloudflare, tên miền hay token.
  - Phải giữ máy tính bật, có kết nối Internet, giữ cả 2 terminal (`npm start` và `cloudflared`) đang chạy.
  - Link Quick Tunnel là tạm thời và sẽ đổi nếu tắt mở lại `cloudflared`.

### 7. Đóng bình chọn

```powershell
npm run poll:close
```

Sau khi đóng, trang web sẽ tự động công bố tổng số phiếu, xếp hạng (kể cả đồng hạng) và biểu đồ thanh đơn giản.

### 8. Xem kết quả và xuất CSV đối soát

Xem nhanh trên terminal:

```powershell
npm run poll:results
```

Xuất file CSV chi tiết (họ tên, email, MSSV, nhóm, thời gian theo GMT+7) vào thư mục `exports/`:

```powershell
npm run poll:export
```

File CSV có UTF-8 BOM để mở bằng Excel trên Windows không bị lỗi font tiếng Việt và đã chặn công thức spreadsheet injection.

### 9. Sao lưu database an toàn

```powershell
npm run poll:backup
```

Lệnh này dùng SQLite Backup API (`db.backup`) để sao lưu an toàn vào `backups/` ngay cả khi web đang chạy ở chế độ WAL.

### 10. Giao diện quản trị nhanh trên máy chủ (`/admin`)

Nếu muốn xem kết quả, danh sách phiếu, mở/đóng bình chọn, đồng bộ Sheet hoặc tải CSV bằng giao diện web thay vì gõ lệnh:

1. Tạo file `.env` trong thư mục `group-voting` (hoặc copy từ `.env.example`) và đặt mật khẩu:
   ```env
   ADMIN_PASSWORD=mat-khau-cua-ban
   ```
2. Khởi động lại `npm start`.
3. Mở trên trình duyệt **của chính máy chủ**: `http://localhost:3000/admin` (trang này tự động chặn mọi truy cập đi qua Cloudflare Tunnel).

---

## Kiểm thử tự động

```powershell
npm test
```

## Giới hạn hệ thống & giả định

- **Giới hạn chống gian lận:** Hệ thống chỉ hạn chế bình chọn trùng theo thông tin tự khai báo (`UNIQUE(poll_id, email)` và `UNIQUE(poll_id, student_id)`), **không xác minh danh tính hoặc quyền sở hữu email/MSSV**. Không tuyên bố chống gian lận tuyệt đối.
- **Giả định đơn giản:** Mặc định `src/config.js` chấp nhận MSSV 4–30 ký tự chữ/số (sau khi chuẩn hóa chữ hoa) và không giới hạn đuôi email. Có thể chỉnh trực tiếp trong `src/config.js` nếu cần siết theo quy ước của trường.

## Vận hành
Yêu cầu Node.js >=22. Cài dependency theo khóa phiên bản bằng npm run setup.
Trên máy hiện tại, mở PowerShell thứ hai trong thư mục dự án và chạy:
    ./.runtime/cloudflared.exe tunnel --url http://127.0.0.1:3000 --no-autoupdate
Nhấn Ctrl+C ở từng cửa sổ để dừng máy chủ và tunnel. Link tunnel có thể đổi khi chạy lại.

### Khôi phục bản sao lưu
Chạy npm run poll:backup để sao lưu nhất quán.
Dừng máy chủ và CLI trước khi khôi phục. Giữ toàn bộ thư mục data hiện tại ở một
thư mục dự phòng, tạo data mới rồi chép bản sao lưu thành data/voting.db.
Không dùng WAL/SHM cũ với database khôi phục. Chạy lại và đối chiếu bằng
npm run poll:results trước khi quyết định xử lý bản dự phòng.

### Cài đặt đã kiểm chứng trên Windows
Chạy npm run setup. Lệnh này cài theo package-lock với lifecycle scripts bị tắt,
sau đó mở SQLite trong bộ nhớ để xác minh binary có sẵn thực sự hoạt động.
Gói better-sqlite3 13.2.0 kèm binary; npm ci thông thường trên máy Windows này
vẫn kích hoạt node-gyp và lỗi do thiếu Visual Studio C++ Build Tools.
Nếu kiểm tra binary thất bại trên nền tảng khác, không chạy ứng dụng trước khi
cài toolchain phù hợp và chạy npm rebuild better-sqlite3 --ignore-scripts=false.
Khi cập nhật dependency cần đánh giá lại việc dependency mới có cần install script không.

## Kết quả kiểm chứng 2026-12-02
- 15 bài kiểm thử tự động đạt trên Windows, Node 24.15.0; cài sạch bằng npm run setup cũng đạt.
- 100 yêu cầu gửi phiếu đồng thời qua HTTP localhost, giả lập IP khác nhau: 100 phiếu được ghi (khoảng 0,3 giây).
- 20 yêu cầu trùng thông tin: chỉ 1 phiếu mới, 19 phản hồi 409.
- 30 yêu cầu kiểm tra cùng IP: 10 thành công, 20 bị giới hạn 429 theo cấu hình hiện tại.
- Sao lưu/khôi phục database thử: đối chiếu toàn bộ polls/groups/votes và kết quả; integrity_check = ok.
- Trình duyệt viewport 390x844: nhập thông tin, lỗi mạng, chọn thẻ nhóm, xác nhận, gửi phiếu, tải lại xác nhận; không tràn ngang.
- Admin desktop: đăng nhập, xem phiếu, phiên thử hết hạn quay về đăng nhập.
- CI đã cấu hình Windows/Linux và Node 22/24; chưa chạy trên GitHub.
Đây là kiểm thử cục bộ với dữ liệu giả, không chứng minh tải thực qua Internet/tunnel hoặc trên điện thoại vật lý.

## Kiểm thử hồi quy và trình duyệt
- npm test: 18 bài backend, gồm ngày giờ, cổng, timeout Sheet và bảo toàn dữ liệu.
- npx playwright install chromium: cài trình duyệt thử lần đầu.
- npm run test:e2e: 6 kịch bản trình duyệt (bỏ phiếu mobile, kết quả, lỗi mạng,
  timeout và 3 thao tác admin khi hết phiên). Mỗi bài dùng database và cổng riêng.
- CI chạy backend trên Windows/Linux với Node 22/24, và Chromium trên Linux.
  Khi E2E lỗi, trace được lưu trong artifact browser-test-evidence.
- Kích thước mobile được giả lập; vẫn cần kiểm tra thiết bị thật khi tổ chức buổi bỏ phiếu.

## Xử lý cấu hình và lỗi
PORT phải là số nguyên 1–65535. Ngày không tồn tại như 30/02 bị từ chối.
Yêu cầu giao diện có timeout 20 giây, gồm cả đọc nội dung phản hồi.
Nếu mất mạng sau khi gửi phiếu, máy chủ có thể đã ghi phiếu; không tự động gửi lại.
Sheet có timeout 15 giây; lỗi tải hoặc thiếu cột được hiển thị trong trang quản trị.
Khi phiên admin hết hạn, thao tác mở/đóng/đồng bộ yêu cầu đăng nhập lại.
