# Performance & Operations — HDD-first

## 1. Hardware realities

Baseline Home Server từng ghi nhận Pentium P6200 2C/2T, RAM 4 GB, ổ 320 GB và các ứng dụng khác đang chạy. Đây là máy ưu tiên low-concurrency; không coi nó là transcoding server. Xác minh hardware hiện trạng trước mọi tuning.

## 2. Priority order

1. Active playback.
2. Upload đang ghi dữ liệu.
3. API/UI interactive requests.
4. Upload finalize/metadata probe.
5. Thumbnail generation.
6. Library scan/reconciliation.
7. Optional remux job.

Job scheduler phải có queue hữu hạn và giới hạn số job theo loại. Ban đầu: một FFmpeg job tổng cộng; tối đa một scan worker; giới hạn probe song song ở 1 (chỉ tăng sau benchmark).

## 3. Avoid HDD seek storms

- Không scan filesystem mỗi lần vào Home.
- Không chạy FFprobe mọi file mỗi lần startup.
- Incremental scan dùng path + size + mtime để nhận diện file chưa đổi.
- Chỉ probe file mới/thay đổi; full hash scan không chạy mặc định vì phải đọc toàn bộ media.
- Không tạo nhiều thumbnail cho mỗi video trong MVP.
- Tránh job queue không giới hạn.
- Không tạo segment HLS đồng loạt.
- Không chạy thumbnail job đồng thời với remux job.
- Dùng `ionice`/`nice` hoặc cgroup I/O controls nếu có và benchmark xác nhận hữu ích; graceful fallback nếu không có quyền.

## 4. Memory policy

- Streaming phải dùng file descriptor/OS buffering, không buffer full file trong Go.
- Upload dùng `io.CopyBuffer` hoặc streaming decoder với buffer cố định.
- Thumbnail chỉ một frame và một job.
- Frontend library list dùng pagination/virtualization khi cần.
- PWA cache chỉ App Shell và lượng poster/metadata có giới hạn; không cache video.
- Không thêm in-memory cache lớn. Bắt đầu với cache metadata nhỏ hoặc để Linux page cache quản lý file cache.

## 5. Disk I/O and NGINX

- Static file serving qua NGINX internal location hoặc Go ServeContent.
- Có thể bật `sendfile on`; benchmark trên filesystem và kernel thực tế.
- Không đặt `directio`/AIO mặc định. Các tuning đó có điều kiện và có thể giảm hiệu năng với workload nhỏ/không đúng alignment.
- Không proxy buffering toàn bộ file video qua Go.
- Kiểm tra Range và seek bằng nhiều kích thước file.

## 6. SQLite

- WAL chỉ dùng với SQLite runtime đã xác minh version fix theo `DATABASE.md`.
- Transaction ngắn; không giữ transaction khi FFmpeg chạy.
- Theo dõi DB/WAL size và busy errors.
- Backup nhất quán; thử restore.

## 7. Metrics tối thiểu

Ghi nhận mà không cần monitoring stack nặng:

- CPU usage/load và process RSS.
- Memory available/swap.
- Disk free space.
- Disk read/write throughput và I/O wait.
- Active streams và bytes served.
- Upload active, bytes received, retry/failure.
- Job queue depth, duration, failure count.
- Thumbnail size distribution và generation latency.
- SQLite query latency, busy count, DB/WAL size.

Không log dữ liệu nhạy cảm hoặc tên file riêng tư nếu không cần.

## 8. Benchmark protocol

Đo baseline trước khi tối ưu. Mỗi lần test phải ghi:

- Model ổ và filesystem.
- Disk mount options.
- CPU/RAM baseline khi Wavelink/MemoStack đang hoạt động.
- Kích thước video, container, codecs, bitrate.
- Client/browser, network path LAN/Tailscale/Internet.
- Cold-cache và warm-cache runs tách biệt.
- CPU, RSS, disk utilization, I/O wait, throughput, startup/seek latency.

Không đưa một số mục tiêu throughput cố định khi chưa đo network và HDD. Tiêu chí là không gây swap storm/CPU saturation, playback ổn định trong test target, và background job không làm playback thất thường.

## 9. Suggested initial limits (provisional)

Các ngưỡng này là starting points, không phải cấu hình production vĩnh viễn:

- Go API memory target: 128–256 MiB steady-state, investigate if consistently above 384 MiB.
- Một thumbnail/remux FFmpeg job tại một thời điểm.
- Một upload lớn đồng thời.
- Một library scan job.
- Probe concurrency 1 ban đầu.
- Worker queue bounded, ví dụ tối đa 50 pending metadata/thumbnail jobs; overflow phải thể hiện rõ, không mất job.

Chỉ thay đổi sau khi benchmark trên máy thật.

## 10. Operational controls

Admin page/CLI phải cho phép:
- Pause/resume background jobs.
- Trigger incremental scan.
- Retry failed thumbnail/probe.
- Xem free space và low-space warning.
- Xem job failure reason.
- Chạy backup/restore verification.

Không có nút “clear all cache” nào được phép xóa media gốc.
