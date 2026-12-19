# MediaVault

Kho video, truyện tranh và hình ảnh **self-hosted cho một người dùng**, chạy trên Home Server của bạn. Giao diện neo-brutalist tinh gọn theo phong cách YouTube (video 16:9, Shorts 9:16), có trang đọc truyện, thư viện hình ảnh, đồng bộ X (Twitter), tải lên phân loại thông minh có thể tiếp tục khi đứt mạng, và cài được như ứng dụng (PWA) trên điện thoại.

- Một chủ sở hữu duy nhất: không đăng ký công khai, không nhiều người dùng.
- Dữ liệu gốc được giữ nguyên: không tự chuyển mã hay giảm chất lượng khi xem.
- Backend Go (một ứng dụng duy nhất) + SQLite; frontend React + TypeScript + Vite.

Phiên bản hiện tại: **v1.4.0** (xem [Lịch sử phát hành](#lịch-sử-phát-hành)).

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

**Xem video & Shorts**
- Trang xem 16:9 và trang Shorts 9:16 vuốt dọc; phát theo từng đoạn cấu hình được (mặc định 4 MiB, HTTP 206 Byte-Range) và tự tăng tốc nạp luồng 1.5× khi phát tốc độ 2×.
- Chạm 1 lần để phát/tạm dừng; nhấn đúp bên trái/phải để tua lùi/tiến 10 giây mượt mà không giật/reload UI; nhấn giữ nửa phải để tạm thời phát tốc độ 2×.
- Lưu trạng thái tốc độ phát và tắt/bật tiếng (`sessionStorage`) xuyên suốt cả phiên xem cho Video lẫn Shorts; sửa lỗi hiện 2 nút Play/Pause chồng nhau trên Mobile Chrome.
- Kéo video về góc để quay lại Thư viện, tự động định vị đúng trang và đúng vị trí video/Short (thoát Shorts về thẳng thư viện Shorts 9:16).
- Shorts sạch như YouTube: đang phát thì ẩn hoàn toàn thanh trên/dưới (kể cả lúc cuộn chuyển video); chỉ hiện tiêu đề và 3 nút (Âm thanh, Tốc độ, Chi tiết) khi tạm dừng.
- Tiếp tục xem từ vị trí đang dở, tốc độ phát, lặp lại, hình trong hình, chế độ rạp hát (desktop), tự phát và danh sách video liên quan lấy trực tiếp từ trang vừa mở.
- Phát trực tiếp theo HTTP Range; hiển thị cảnh báo nếu trình duyệt không hỗ trợ codec của tệp.

**Thư viện, Hình ảnh & Tìm kiếm hợp nhất**
- Một ô tìm kiếm đa năng duy nhất trên header (`HeaderSearchBar` dạng module) tìm xuyên suốt Video, Shorts, Truyện và Hình ảnh.
- Trang **Hình ảnh** (`/images` và `/images/:id`): lưới ảnh phân trang, lưu vị trí rollback khi quay lại và trình xem chi tiết chuyển ảnh mượt như Shorts.
- Trang chủ có hàng "Tiếp tục xem", Shorts, video, truyện và hình ảnh mới.
- Thư viện có sắp xếp, lọc theo khung hình (16:9 / 9:16), yêu thích, danh sách phát, thẻ, trạng thái; chế độ lưới hoặc danh sách; phân trang.
- Danh sách phát, video đã thích và lịch sử xem.

**Truyện tranh**
- Hỗ trợ bộ truyện dung lượng lớn (>100 MB, hàng trăm trang) với cơ chế tải lên theo lô nhỏ ổn định.
- Đọc truyện hiển thị sẵn toàn bộ khung skeleton theo tổng số trang, nhưng chỉ tải ảnh theo cửa sổ 10 trang quanh vị trí đang xem; khi kéo thẳng tới bất kỳ trang nào (ví dụ trang 200) sẽ nạp ngay lát cắt quanh trang đó (`195..205`) và mở rộng theo chiều cuộn.
- Nhấn đúp khi đọc truyện để bật/tắt thanh tiêu đề (tên truyện, số trang, tùy chọn) và footer hiển thị trang hiện tại; quay lại danh sách tự động nhảy đúng trang và focus bộ truyện vừa đọc.

**Tải lên thông minh & Đồng bộ X**
- Khu vực tải lên đa năng tự động phân loại Video 16:9, Shorts 9:16, thư mục Truyện (kể cả thư mục lồng nhiều bộ) và Ảnh lẻ (hoặc gộp ảnh lẻ thành truyện); hỗ trợ nhập thông minh từ Google Drive.
- Tích hợp đồng bộ từ **X (Twitter)**: nhập danh sách đã lưu (bookmarks) / yêu thích (likes) và tự động tải về lưu trữ trên MediaVault.
- Mỗi lần chạy script xuất JSON, script quét lại tối đa 25 trang cho mỗi nguồn. MediaVault bỏ qua ảnh và video đã có khi nhập. Nếu Console báo quét chưa đầy đủ, file chỉ chứa những mục đã lấy được.
- Có thể chọn nhiều tệp JSON từ X hoặc dán nội dung JSON để nhập lần lượt. Hàng chờ tiếp tục khi chuyển tab trong MediaVault. Khi tải lại trang, các lượt nhập JSON còn chờ cần được thêm lại.
- Lưu hàng đợi vào `sessionStorage` + `IndexedDB`, tự động retry exponential backoff, chống tải trùng, và thao tác Tạm dừng / Tiếp tục / Hủy hàng loạt.

**Giao diện & Hệ thống**
- Giao diện neo-brutalist nâng cấp (chuyển động mượt mà, dark/light mode, PWA) trên nền bố cục YouTube gọn gàng.
- Trang **Hệ thống** (`/admin`): bổ sung bảng **Cài đặt** trực quan với các lựa chọn định sẵn (chunk stream, hệ số tăng tốc 2×, preset độ phân giải/chất lượng ảnh bìa, số lượng phần tử mỗi trang, kích thước cửa sổ đọc truyện, batch upload...) không cần sửa code.
- Tự tạo ảnh bìa WebP nhẹ hơn (mặc định 480×270 Q65) tối ưu cho lưới hiển thị và đọc thông số bằng FFmpeg/FFprobe tuần tự.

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
images/       hình ảnh lẻ và ảnh đồng bộ từ X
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
| `v1.4.0` | Làm mới giao diện neo-brutalist; hợp nhất tìm kiếm đa năng trên header; thêm thư viện & trình xem Hình ảnh (`/images`); đồng bộ bookmark/like từ X (Twitter); tải lên phân loại thông minh (Video/Shorts/Truyện/Ảnh + Google Drive); đọc truyện dựng sẵn toàn bộ khung skeleton + nạp cửa sổ quanh trang nhảy tới + nhấn đúp bật/tắt HUD; index rollback cho mọi danh sách và thoát Shorts về đúng thư viện 9:16; nhấn giữ bên phải phát 2×, lưu tốc độ và tắt/bật tiếng theo session; thêm tab Cài đặt hệ thống trong `/admin`; sửa lỗi upload truyện >100 MB, sửa 2 nút Play/Pause chồng trên Mobile Chrome và sửa giật/reload UI khi tua ±10s. |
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
