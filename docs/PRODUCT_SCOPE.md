# Product Scope

## 1. Sản phẩm

MediaVault là thư viện video cá nhân self-hosted. Chủ sở hữu có thể tải video lên Home Server, quản lý bằng thư mục/collection/tag, tìm kiếm và xem trên desktop hoặc mobile thông qua trình duyệt/PWA.

## 2. Người dùng và truy cập

- Một chủ sở hữu duy nhất.
- Không có đăng ký tài khoản công khai.
- Không cần multi-user, nhóm, role management, profile hoặc share link.
- Có thể truy cập qua LAN/Tailscale; truy cập Internet qua domain/Cloudflare Tunnel là tùy chọn triển khai, không phải yêu cầu bắt buộc của MVP.
- Dù chỉ một người dùng, vẫn cần authentication vì server có thể truy cập qua mạng.

## 3. MVP bắt buộc

1. Đăng nhập chủ sở hữu.
2. Upload file dung lượng lớn, có resume/retry.
3. Thư viện video, lọc/sắp xếp/tìm kiếm cơ bản.
4. Quét thư mục media đã import, không quét lại toàn bộ liên tục.
5. FFprobe metadata cơ bản.
6. Một thumbnail chuẩn cho mỗi video.
7. Direct Play với HTTP Range.
8. Playback progress và Continue Watching.
9. Favorites và collections đơn giản.
10. PWA installable, responsive, App Shell offline.
11. Storage usage, job status, scan thủ công và backup/restore.

## 4. Không thuộc MVP

- Transcoding realtime.
- Tạo nhiều độ phân giải tự động.
- Adaptive bitrate HLS/DASH.
- Hàng loạt preview thumbnail theo timeline.
- AI nhận diện cảnh, khuôn mặt hoặc nội dung.
- Tự động tải metadata từ internet theo mọi file.
- Multi-user, sharing, public registration.
- Live TV, camera streaming, audio library.
- Redis, Kafka, RabbitMQ, Kubernetes hoặc microservice.
- Đồng bộ video offline qua Service Worker.

Các tính năng ngoài MVP chỉ được thêm khi có use case cụ thể, benchmark và ADR.

## 5. Nhóm video

Ứng dụng phải cho phép lưu nhiều loại video cá nhân. Có thể tổ chức theo thư mục, collection và tag. Không bắt buộc mô hình Movie/Season/Episode phức tạp trong MVP; có thể bổ sung metadata phim sau mà không phá schema media core.

## 6. Trải nghiệm người dùng

- Home hiển thị Continue Watching, Recently Added và collections đã ghim.
- Library dùng pagination/cursor; không tải toàn bộ hàng nghìn records cùng lúc.
- Người dùng nhìn thấy rõ trạng thái video: Uploading, Processing Metadata, Ready, Playback Unsupported, Missing File, Error.
- Thumbnail đang xử lý dùng placeholder; không chặn việc mở thư viện.
- Player hiển thị chất lượng thực của file đang phát, không giả lập các lựa chọn 720p/1080p nếu không có các bản encode tương ứng.
