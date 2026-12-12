# MediaVault — Agent Documentation Pack

> Dự án self-hosted cá nhân để lưu trữ, quản lý và xem video trên Home Server HDD.
> Đây là bộ tài liệu định hướng kiến trúc, đặc tả, tiêu chí nghiệm thu và quy trình làm việc cho coding agent.

## Quyết định đã chốt

- Backend: **Go-only**, một modular monolith. Không sử dụng Rust, không tách microservice.
- Frontend: React + TypeScript + Vite + React Router DOM (hoặc React Router theo phiên bản được dự án chọn), triển khai dưới dạng static assets.
- Phạm vi: **một chủ sở hữu duy nhất**. Không signup công khai, không multi-user, không RBAC phức tạp.
- Database: SQLite cục bộ trên filesystem của server; không đặt database trên network filesystem.
- Media gốc là dữ liệu chuẩn (original-first). Không tự động transcoding hoặc hạ chất lượng khi mở video.
- Phát video ưu tiên Direct Play + HTTP Range. NGINX có thể đảm nhiệm file delivery qua internal redirect; Go xử lý xác thực và nghiệp vụ.
- Thumbnail: một poster WebP tối đa 640×360, quality mục tiêu 78/100, giữ tỷ lệ khung hình, không upscale; fallback JPEG nếu FFmpeg build không hỗ trợ WebP.
- FFmpeg/FFprobe là công cụ xử lý nền có giới hạn. Ban đầu tối đa một tác vụ FFmpeg nặng tại một thời điểm.
- UI phải tuân thủ bộ UI/UX rules và skills được ghi trong `docs/UI_UX_AGENT_RULES.md`.

## Tính năng hiện có

- **Video 16:9 & Shorts 9:16**: trình phát kiểu YouTube; chạm 1 lần để Play/Pause, nhấn đúp trái/phải để tua ∓10 giây (cả Watch lẫn Shorts); kéo video về góc để quay lại Thư viện đúng trang và đúng video vừa xem.
- **Shorts sạch như YouTube**: khi đang phát không hiện gì; khi Pause mới hiện thanh trên, tiêu đề và 3 nút (Âm thanh, Tốc độ, Chi tiết) với animation mượt.
- **Truyện theo thư mục**: tải lên một thư mục tổng, mỗi thư mục con thành một bộ truyện; lưu tách riêng `comics/` cạnh `library/`.
- **Trang Quản lý riêng (`/manage`)**: CRUD video/truyện; các trang xem chỉ để xem.
- **Hàng đợi upload bền vững**: chuyển trang không mất hàng đợi, không tải trùng; chọn tất cả để Tạm dừng / Tiếp tục / Hủy hàng loạt (video và truyện).
- **Mobile/PWA**: mọi cụm nút nằm trên một hàng (vuốt ngang khi dư), tìm kiếm mở modal ngay dưới header, chặn zoom trong PWA.
- **Skeleton + animation toàn app**: khung chờ khớp bố cục từng trang; chuyển video không remount cả trang; drawer, modal, banner, bottom sheet đều có transition.

## Lịch sử phát hành

| Tag | Nội dung chính |
| --- | --- |
| `v1.2.0` | Cử chỉ video/Shorts, nút Back về đúng trang Thư viện, Shorts play-mode sạch, bulk upload, skeleton + animation toàn app, sửa layout Mobile/Desktop, mobile search modal. |
| `v1.1.0` | Truyện theo thư mục, lưu trữ `comics/`, trang Quản lý CRUD, hàng đợi upload truyện. |
| `v1.0.0` | Bản MVP: video self-hosted, upload resumable, đăng nhập OTP Gmail. |

## Đọc tài liệu theo thứ tự

1. `AGENT.md` — cách agent phải làm việc và điều kiện không được bỏ qua.
2. `docs/PRODUCT_SCOPE.md` — phạm vi MVP và những thứ không làm.
3. `docs/ARCHITECTURE.md` — kiến trúc hệ thống.
4. `docs/VIDEO_COMPATIBILITY_AND_QUALITY.md` — cách xử lý chất lượng, codec và playback.
5. `docs/THUMBNAIL_STANDARD.md` — chuẩn thumbnail.
6. `docs/STORAGE_AND_UPLOAD.md` — filesystem và upload resumable.
7. `docs/DATABASE.md` — SQLite, schema và migration.
8. `docs/API_CONTRACT.md` — API contract.
9. `docs/PERFORMANCE_AND_OPERATIONS.md` — tối ưu HDD/CPU/RAM và vận hành.
10. `docs/SECURITY_AND_DEPLOYMENT.md` — bảo mật, Docker, NGINX, backup và triển khai.
11. `docs/UI_UX_AGENT_RULES.md` — skill UI/UX phải dùng.
12. `docs/ROADMAP.md` — thứ tự phase và release gate.
13. `docs/testing/TEST_STRATEGY.md` cùng toàn bộ `docs/testing/acceptance/` — test strategy và AC độc lập.
14. `docs/decisions/` — các quyết định kiến trúc đã chốt.

## Hardware baseline

Tài liệu được lập dựa trên snapshot Home Server do chủ dự án cung cấp ngày 01/11/2026:

- Acer Aspire 5733Z; Intel Pentium P6200, 2 cores / 2 threads.
- RAM 4 GB, hệ thống từng ghi nhận khoảng 2.3 GiB khả dụng tại thời điểm snapshot.
- Ổ lưu trữ 320 GB, còn khoảng 267 GB tại thời điểm snapshot; cần xác minh đây là HDD hay SSD thực tế trước benchmark.
- Ubuntu 24.04.5 LTS x86_64.
- Đang chạy các ứng dụng khác, gồm Wavelink và MemoStack.

Đây là baseline lịch sử, **không phải số liệu trạng thái hiện tại**. Agent phải kiểm tra `lsblk`, `findmnt`, `df`, `free`, `lscpu`, SMART và tốc độ I/O trước khi đề xuất thông số production. Không được tự suy ra model ổ đĩa chỉ từ tài liệu cũ.

## Quy tắc tối quan trọng

Nếu hai tài liệu có vẻ mâu thuẫn, ưu tiên `AGENT.md`, sau đó `docs/decisions/` và `docs/ARCHITECTURE.md`. Không tự ý thêm Redis, PostgreSQL, MongoDB, message broker, Rust, Kubernetes, transcoding realtime hoặc hệ thống multi-user khi chưa có ADR mới được chủ dự án chấp thuận.
