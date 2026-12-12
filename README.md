# MediaVault

Kho video và truyện tranh **self-hosted cho một người dùng**, chạy trên Home Server của bạn. Giao diện kiểu YouTube (video 16:9, Shorts 9:16), có trang đọc truyện, tải lên có thể tiếp tục khi đứt mạng, và cài được như ứng dụng (PWA) trên điện thoại.

- Một chủ sở hữu duy nhất: không đăng ký công khai, không nhiều người dùng.
- Dữ liệu gốc được giữ nguyên: không tự chuyển mã hay giảm chất lượng khi xem.
- Backend Go (một ứng dụng duy nhất) + SQLite; frontend React + TypeScript + Vite.

Phiên bản hiện tại: **v1.3.0** (xem [Lịch sử phát hành](#lịch-sử-phát-hành)).

## Mục lục

1. [Tính năng](#tính-năng)
2. [Chạy thử nhanh bằng Docker](#chạy-thử-nhanh-bằng-docker)
3. [Đăng nhập và tạo mật khẩu chủ sở hữu](#đăng-nhập-và-tạo-mật-khẩu-chủ-sở-hữu)
4. [Hướng dẫn sử dụng](#hướng-dẫn-sử-dụng)
5. [Cấu hình](#cấu-hình)
6. [Triển khai lên Home Server](#triển-khai-lên-home-server)
7. [Sao lưu](#sao-lưu)
8. [Phát triển](#phát-triển)
9. [Cấu trúc thư mục lưu trữ](#cấu-trúc-thư-mục-lưu-trữ)
10. [Giới hạn và lưu ý](#giới-hạn-và-lưu-ý)
11. [Lịch sử phát hành](#lịch-sử-phát-hành)
12. [Tài liệu kỹ thuật](#tài-liệu-kỹ-thuật)

## Tính năng

**Xem video**
- Trang xem 16:9 và trang Shorts 9:16 vuốt dọc; phát theo từng đoạn 4 MiB (HTTP 206 Byte-Range) giúp tải nhanh và không ngốn băng thông.
- Chạm 1 lần để phát/tạm dừng; nhấn đúp bên trái/phải để tua lùi/tiến 10 giây (cả Watch và Shorts).
- Kéo video về góc để quay lại Thư viện, về đúng trang và đúng video bạn vừa xem. Nút "Quay lại Thư viện" cũng hoạt động như vậy.
- Shorts sạch như YouTube: đang phát thì không hiện gì; tạm dừng mới hiện tiêu đề và 3 nút (Âm thanh, Tốc độ, Chi tiết).
- Tiếp tục xem từ vị trí đang dở, tốc độ phát, lặp lại, hình trong hình, chế độ rạp hát (desktop), tự phát và danh sách video liên quan lấy trực tiếp từ trang vừa mở (Trang chủ / Thư viện).
- Phát trực tiếp theo HTTP Range; hiển thị cảnh báo nếu trình duyệt không hỗ trợ codec của tệp.

**Thư viện và tổ chức**
- Trang chủ có hàng "Tiếp tục xem", Shorts, video và truyện mới.
- Thư viện có tìm kiếm, sắp xếp (mới nhất, cũ nhất, ngắn/dài nhất...), lọc theo khung hình, yêu thích, danh sách phát, thẻ, trạng thái; chế độ lưới hoặc danh sách; phân trang.
- Danh sách phát, video đã thích và lịch sử xem.

**Truyện tranh**
- Tải lên cả thư mục: mỗi thư mục con chứa ảnh trở thành một bộ truyện, tên bộ lấy theo tên thư mục, trang sắp xếp theo thứ tự tự nhiên (1, 2, 10...).
- Đọc dạng cuộn dọc hoặc từng trang, nhớ trang đang đọc; chỉ tải 10 trang đầu tiên, xem đến trang thứ 9 sẽ tự động tải tiếp 10 trang sau.

**Quản lý (trang `/manage`, `/manage/videos/:id`, `/manage/comics/:id`)**
- Bấm **Chỉnh sửa** mở trang chi tiết riêng cho từng video hoặc bộ truyện để sửa tên, mô tả, yêu thích, danh sách phát, thẻ, đặt bìa và xóa.
- Trang chi tiết sửa truyện luôn tải 10 ảnh đầu, kèm 2 nút **Xem thêm 10 ảnh** và **Xem tất cả (10 ảnh/lần)** để không quá tải băng thông/CPU.
- Các trang xem chỉ để xem, thao tác sửa/xóa nằm riêng ở đây.

**Tải lên**
- Tải video theo từng đoạn 4 MiB và truyện theo từng lô nhỏ 4 ảnh trong một transaction SQLite để tránh quá tải CPU máy chủ; tự động retry khi rớt mạng hoặc gặp lỗi 429/5xx.
- Lưu hàng đợi vào `sessionStorage` + `IndexedDB`: nhấn F5 không bị cảnh báo mất dữ liệu, mục xong tự xóa khỏi session, mục lỗi được ghi chú thời gian để thử lại sau.
- Chống tải lên trùng cho video (`tên + dung lượng / thời lượng / SHA-256`) và truyện (`tên + số trang + danh sách ảnh bên trong`).
- Nhập từ thư mục Google Drive chia sẻ công khai.
- Chọn tất cả rồi Tạm dừng / Tiếp tục / Hủy hàng loạt, cho cả video và truyện.

**Giao diện**
- Tối ưu cho cả điện thoại và máy tính; các cụm nút trên điện thoại luôn nằm một hàng (vuốt ngang khi dư).
- Tìm kiếm trên điện thoại mở ô nhỏ ngay dưới thanh trên cùng.
- Khung chờ (skeleton) ở mọi trang, hiệu ứng chuyển mượt cho menu, hộp thoại, thanh thông báo và bảng điều khiển.
- Giao diện tối/sáng, cài như ứng dụng (PWA), chặn phóng to ngoài ý muốn.

**Hệ thống**
- Trang "Hệ thống": dung lượng, hạn mức lưu trữ chỉnh được ngay trên giao diện, hàng đợi tác vụ, quét lại thư viện.
- Tự tạo ảnh bìa WebP (tối đa 640×360) và đọc thông số video bằng FFmpeg/FFprobe, mỗi lần một tác vụ nặng.
- Bảo vệ ổ đĩa: từ chối ghi khi dung lượng trống dưới ngưỡng cấu hình.

## Chạy thử nhanh bằng Docker

Yêu cầu: Docker và Docker Compose.

```bash
git clone https://github.com/TranDucAnh3103/MediaVault.git
cd MediaVault
docker compose up -d --build
```

Mở `http://127.0.0.1:8092`. Dữ liệu nằm trong volume Docker `mediavault_data`.

Sau lần chạy đầu bạn cần [tạo mật khẩu chủ sở hữu](#đăng-nhập-và-tạo-mật-khẩu-chủ-sở-hữu), rồi vào trang Tải lên để thêm video.

Muốn có sẵn video để xem thử: chép tệp vào thư mục `library/` của volume rồi vào **Hệ thống → Quét thư viện**.

```bash
docker compose cp ./video.mp4 mediavault-api:/srv/mediavault/library/video.mp4
```

> Tệp compose này dành cho chạy thử trên máy bạn: cổng chỉ mở ở `127.0.0.1`, cookie không bắt buộc HTTPS. Khi đưa lên internet hãy dùng [cấu hình Home Server](#triển-khai-lên-home-server) sau reverse proxy HTTPS.

## Đăng nhập và tạo mật khẩu chủ sở hữu

Có hai cách đăng nhập. Hệ thống dùng OTP Gmail khi đã cấu hình đủ SMTP và danh sách email; nếu không thì dùng mật khẩu.

**Mật khẩu chủ sở hữu** (đơn giản nhất cho chạy thử):

```bash
printf '%s' 'MatKhauCuaBan' | docker compose exec -T mediavault-api /usr/local/bin/mediavault bootstrap-owner --password-stdin
```

Có thể thay bằng biến môi trường `MEDIAVAULT_OWNER_PASSWORD`. Lệnh chỉ tạo mật khẩu một lần cho chủ sở hữu duy nhất.

**OTP qua email** (không cần mật khẩu): đặt `MEDIAVAULT_OWNER_EMAILS`, `MEDIAVAULT_SMTP_HOST`, `MEDIAVAULT_SMTP_PORT`, `MEDIAVAULT_SMTP_USER`, `MEDIAVAULT_SMTP_PASS`, `MEDIAVAULT_SMTP_FROM_EMAIL`. Mã có hiệu lực 5 phút, gửi lại sau 60 giây, tối đa 5 lần nhập sai.

Đăng nhập sai quá `MEDIAVAULT_LOGIN_RATE_MAX` (mặc định 5) lần trong 15 phút sẽ bị tạm khóa.

## Hướng dẫn sử dụng

| Việc cần làm | Cách làm |
| --- | --- |
| Tải video lên | **Tải lên** → chọn tệp (nhiều tệp được). Hàng đợi chạy lần lượt; bạn có thể sang trang khác. |
| Nhập từ Google Drive | **Tải lên** → tab Drive → dán liên kết thư mục chia sẻ công khai. Thư mục trên 50 tệp cần `MEDIAVAULT_GOOGLE_DRIVE_API_KEY`. |
| Tải truyện | **Tải lên** → tab Truyện → chọn thư mục tổng (ví dụ `1-20`) hoặc từng thư mục; đổi tên bộ nếu muốn rồi bấm **Bắt đầu tải tất cả**. |
| Hủy nhiều mục cùng lúc | Trong hàng đợi, tick **Chọn tất cả** (hoặc từng mục) → **Hủy đã chọn**. |
| Sửa/xóa video, truyện | **Quản lý** → chọn tab Video hoặc Truyện. |
| Tua 10 giây | Nhấn đúp vào nửa trái (lùi) hoặc nửa phải (tiến) của video. |
| Quay lại đúng chỗ trong Thư viện | Bấm **Quay lại Thư viện**, hoặc kéo video về góc. |
| Xem Shorts | Video có chiều cao lớn hơn chiều rộng tự vào mục Shorts; vuốt dọc hoặc dùng phím ↑/↓ (hoặc `j`/`k`). |
| Tìm kiếm | Ô tìm kiếm trên thanh trên cùng; phím `/` để nhảy vào ô tìm. |
| Cài như ứng dụng | Trình duyệt điện thoại: Thêm vào màn hình chính. |

Phím tắt Shorts: `Space` phát/dừng, `m` tắt/bật tiếng.

## Cấu hình

Sao chép `.env.example` thành `.env` và chỉnh. Các biến thường dùng:

| Biến | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `MEDIAVAULT_LISTEN_ADDR` | `127.0.0.1:8092` | Địa chỉ lắng nghe của API. |
| `MEDIAVAULT_DATA_ROOT` | `/srv/mediavault` | Thư mục gốc chứa mọi dữ liệu. Phải nằm trên ổ cục bộ. |
| `MEDIAVAULT_STORAGE_QUOTA_BYTES` | 100 GiB | Hạn mức lưu trữ của MediaVault; chỉnh được ngay trong trang Hệ thống. |
| `MEDIAVAULT_MIN_FREE_PERCENT` / `MEDIAVAULT_MIN_FREE_BYTES` | 15% / 10 GiB | Ngưỡng dung lượng trống tối thiểu; dưới ngưỡng này tải lên bị từ chối. |
| `MEDIAVAULT_UPLOAD_MAX_FILE_SIZE` | 20 GiB | Kích thước tối đa một tệp. |
| `MEDIAVAULT_UPLOAD_CHUNK_SIZE` | 8 MiB | Kích thước mỗi phần khi tải lên. |
| `MEDIAVAULT_SESSION_TTL` | `168h` | Thời hạn phiên đăng nhập. |
| `MEDIAVAULT_COOKIE_SECURE` | `auto` | `auto`, `true` hoặc `false`. Dùng `true` khi chạy sau HTTPS. |
| `MEDIAVAULT_ALLOWED_ORIGINS` | trống | Các origin được gọi API khi frontend ở tên miền khác. |
| `MEDIAVAULT_STREAM_DELIVERY_MODE` | `go` | `go` hoặc `x_accel` (NGINX phát tệp, nhẹ hơn cho ổ HDD). |
| `MEDIAVAULT_SCAN_ON_START` | `false` | Quét thư viện mỗi khi khởi động. |
| `MEDIAVAULT_GOOGLE_DRIVE_API_KEY` | trống | Tùy chọn, cho thư mục Drive lớn. |
| `MEDIAVAULT_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`. |

Danh sách đầy đủ (OTP, SMTP, FFmpeg, thumbnail, hàng đợi tác vụ...) có trong [`.env.example`](.env.example).

> Lưu ý: giá trị trong `docker-compose.yml` (chạy thử) khác `.env.example`, ví dụ ngưỡng dung lượng trống đặt thấp hơn để dễ thử trên máy cá nhân.

## Triển khai lên Home Server

Mô hình dự án đang dùng:

- **Backend** chạy bằng Docker trên Home Server, dùng ảnh `ghcr.io/tranducanh3103/mediavault-api:latest` ([`deploy/docker-compose.homeserver.yml`](deploy/docker-compose.homeserver.yml)), mở cổng `127.0.0.1:8092`, dữ liệu ở `/srv/mediavault`.
- **NGINX** làm reverse proxy HTTPS và phát tệp video (cấu hình mẫu trong [`deploy/nginx/`](deploy/nginx/)).
- **Frontend** là tệp tĩnh; có thể phục vụ bằng NGINX cùng tên miền, hoặc đưa lên hosting riêng và trỏ API bằng biến build `VITE_API_BASE_URL`.

Các bước:

1. Tạo thư mục dữ liệu `/srv/mediavault` và cấp quyền cho người dùng `1000:33`.
2. Tạo `.env` cạnh tệp compose (ít nhất `MEDIAVAULT_ALLOWED_ORIGINS` nếu frontend khác tên miền, và cấu hình OTP/SMTP hoặc tạo mật khẩu chủ sở hữu).
3. `docker compose -f deploy/docker-compose.homeserver.yml up -d`.
4. Tạo mật khẩu chủ sở hữu bằng lệnh `bootstrap-owner` ở trên (nếu dùng mật khẩu).
5. Cấu hình NGINX theo mẫu và bật HTTPS.

**CI/CD (GitHub Actions, `.github/workflows/ci-cd.yml`)**: mỗi lần đẩy lên `main`, hệ thống chạy kiểm thử backend và frontend; nếu qua thì build và đẩy ảnh backend lên GHCR, đồng thời build frontend và đẩy tệp tĩnh lên hosting qua FTP. Home Server cập nhật backend tự động nếu bạn chạy Watchtower (compose Home Server đã gắn nhãn cho Watchtower).

## Sao lưu

Dùng lệnh `backup` của ứng dụng hoặc script [`deploy/scripts/backup-mediavault.sh`](deploy/scripts/backup-mediavault.sh). Bản sao lưu cơ sở dữ liệu được ghi vào thư mục `backups/`. Video và truyện nằm trong `library/` và `comics/`, hãy sao lưu riêng các thư mục này nếu bạn muốn có bản dự phòng đầy đủ.

## Phát triển

Yêu cầu: Go (theo `backend/go.mod`), Node.js 22, FFmpeg/FFprobe.

```bash
# Backend
cd backend
go vet ./...
go test -race ./...
MEDIAVAULT_DATA_ROOT=./.data go run ./cmd/mediavault serve

# Frontend
cd frontend
npm ci
npm run dev      # chạy thử
npm test         # Vitest
npm run build    # kiểm tra TypeScript và build
```

Lệnh con của ứng dụng: `serve`, `bootstrap-owner`, `backup`.

Quy ước: giao diện tuân theo [`docs/UI_UX_AGENT_RULES.md`](docs/UI_UX_AGENT_RULES.md); mọi thay đổi phải giữ bộ kiểm thử xanh trước khi đẩy lên `main`.

## Cấu trúc thư mục lưu trữ

Trong `MEDIAVAULT_DATA_ROOT`:

```
library/      video gốc
comics/       truyện, mỗi bộ một thư mục riêng (tách khỏi video)
staging/      tệp đang tải lên dở dang (cùng ổ với library/ để đổi tên nguyên tử)
thumbnails/   ảnh bìa WebP
database/     SQLite
backups/      bản sao lưu cơ sở dữ liệu
```

## Giới hạn và lưu ý

- Chỉ một chủ sở hữu; không có phân quyền nhiều người.
- Không chuyển mã thời gian thực: nếu trình duyệt không hỗ trợ codec của tệp, hệ thống sẽ báo rõ. Với một số container có thể tạo bản MP4 tương thích bằng thao tác remux (giữ nguyên tệp gốc).
- Cơ sở dữ liệu SQLite phải nằm trên ổ cục bộ, không đặt trên ổ mạng.
- Phần cứng mục tiêu rất khiêm tốn (CPU 2 nhân, RAM 4 GB), nên chỉ một tác vụ FFmpeg nặng chạy tại một thời điểm.
- Không tự ý thêm Redis, PostgreSQL, message broker hay hệ thống nhiều người dùng khi chưa có quyết định kiến trúc mới (ADR).

## Lịch sử phát hành

| Phiên bản | Nội dung chính |
| --- | --- |
| `v1.3.0` | Tự động retry upload với exponential backoff; lưu hàng đợi vào `sessionStorage`/`IndexedDB` (F5 không mất, xong tự xóa khỏi session, lỗi lưu ghi chú để thử lại); chống tải trùng video (`tên + thời lượng / dung lượng / SHA-256`) và truyện (`tên + số trang + ảnh bên trong`); tối ưu CPU cho Home Server 2 nhân (tuần tự hóa FFmpeg/FFprobe `-threads 1`, upload batch 4 ảnh 1 transaction, chia chunk phát video 4 MiB HTTP 206); tách trang chỉnh sửa chi tiết riêng (`/manage/videos/:id`, `/manage/comics/:id`) nạp 10 ảnh/lần; đọc truyện nạp 10 ảnh và tự tải tiếp tại ảnh thứ 9; video liên quan lấy trực tiếp từ trang nguồn. |
| `v1.2.0` | Chạm phát/dừng, nhấn đúp tua 10 giây, kéo về góc để quay lại; nút quay lại trong Shorts về đúng trang Thư viện; Shorts sạch khi đang phát; chọn và hủy hàng loạt trong hàng đợi tải lên; khung chờ cho mọi trang và hiệu ứng chuyển mượt; sửa bố cục điện thoại/máy tính; tìm kiếm điện thoại mở dưới thanh trên cùng; sửa cảnh báo codec trong console. |
| `v1.1.0` | Truyện theo thư mục, lưu riêng trong `comics/`, trang Quản lý CRUD, hàng đợi tải truyện không bị mất khi đổi trang. |
| `v1.0.0` | Bản đầu: video tự lưu trữ, tải lên tiếp tục được, đăng nhập OTP Gmail. |

## Tài liệu kỹ thuật

Dành cho người đóng góp và coding agent. Đọc theo thứ tự:

1. [`AGENT.md`](AGENT.md): cách làm việc và điều kiện bắt buộc.
2. [`docs/PRODUCT_SCOPE.md`](docs/PRODUCT_SCOPE.md): phạm vi sản phẩm.
3. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): kiến trúc.
4. [`docs/VIDEO_COMPATIBILITY_AND_QUALITY.md`](docs/VIDEO_COMPATIBILITY_AND_QUALITY.md): codec và phát video.
5. [`docs/THUMBNAIL_STANDARD.md`](docs/THUMBNAIL_STANDARD.md): chuẩn ảnh bìa.
6. [`docs/STORAGE_AND_UPLOAD.md`](docs/STORAGE_AND_UPLOAD.md): lưu trữ và tải lên.
7. [`docs/DATABASE.md`](docs/DATABASE.md): SQLite và migration.
8. [`docs/API_CONTRACT.md`](docs/API_CONTRACT.md): API.
9. [`docs/PERFORMANCE_AND_OPERATIONS.md`](docs/PERFORMANCE_AND_OPERATIONS.md): hiệu năng và vận hành.
10. [`docs/SECURITY_AND_DEPLOYMENT.md`](docs/SECURITY_AND_DEPLOYMENT.md) và [`docs/DEPLOYMENT_PROFILE.md`](docs/DEPLOYMENT_PROFILE.md): bảo mật và triển khai.
11. [`docs/UI_UX_AGENT_RULES.md`](docs/UI_UX_AGENT_RULES.md): quy tắc giao diện.
12. [`docs/ROADMAP.md`](docs/ROADMAP.md): lộ trình.
13. [`docs/testing/TEST_STRATEGY.md`](docs/testing/TEST_STRATEGY.md) và `docs/testing/acceptance/`: chiến lược kiểm thử.
14. `docs/decisions/`: các quyết định kiến trúc đã chốt.

Nếu hai tài liệu mâu thuẫn, ưu tiên `AGENT.md`, sau đó `docs/decisions/` và `docs/ARCHITECTURE.md`.
