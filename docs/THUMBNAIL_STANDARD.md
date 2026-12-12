# Thumbnail & Poster Standard

## 1. Mục tiêu

Tạo hình đại diện đủ nét trên desktop/mobile nhưng không biến HDD/CPU yếu thành máy render ảnh. Thumbnail phải được tạo **một lần sau upload/import**, không tạo trong request hiển thị trang.

## 2. Chuẩn MVP

| Thuộc tính | Giá trị chuẩn |
|---|---|
| Số ảnh mặc định | 1 poster/video |
| Định dạng ưu tiên | WebP |
| Fallback | JPEG nếu FFmpeg build không hỗ trợ libwebp |
| Kích thước tối đa | 640×360 px |
| Upscale | Không |
| Tỷ lệ | Giữ tỷ lệ nguồn, fit trong bounding box 640×360 |
| WebP quality | 78/100 (giá trị khởi điểm, benchmark và điều chỉnh nếu cần) |
| Encode concurrency | 1 job |
| Tạo ảnh | Background sau upload/import |
| Timeline preview | Không thuộc MVP |

640×360 là bounding box, không ép crop video dọc thành 16:9. UI chọn `object-fit` phù hợp; detail view phải cho phép xem ảnh không crop.

Mục tiêu dung lượng poster thường ở mức vài chục đến khoảng hơn 100 KB tùy nội dung; đây không phải giới hạn tuyệt đối. Ghi nhận kích thước trung bình/p95 từ thư viện thử nghiệm trước khi đặt hard cap.

## 3. Frame selection

- Lấy frame tại khoảng 10% duration đối với video đủ dài.
- Với video ngắn hoặc duration không xác định, dùng mốc an toàn gần đầu file.
- Dùng một lần seek/one-frame extraction mặc định; không quét hàng loạt frame.
- Nếu ảnh đen/lỗi, cho phép một lần fallback ở timestamp khác hoặc người dùng chọn thumbnail thủ công. Không dùng scene detection nặng trong MVP.
- Không chạy thumbnail extraction mỗi lần mở card hoặc playback.

FFmpeg hỗ trợ seek bằng `-ss`; khi dùng như input option, seek tới seek point gần nhất và chế độ accurate seek có thể decode/discard phần cần thiết. Agent phải test trên sample MKV/MP4 thực tế, vì chi phí seek phụ thuộc container và keyframe spacing. Tham khảo: https://ffmpeg.org/ffmpeg.html

## 4. Job flow

```text
media finalized
    -> thumbnail_status=pending
    -> bounded thumbnail queue
    -> create temp image in same metadata filesystem
    -> verify image can be decoded and dimensions are within limit
    -> atomic rename to final thumbnail key
    -> thumbnail_status=ready

failure -> thumbnail_status=error + retryable error code
```

Media không bị đánh `error` chỉ vì thumbnail lỗi. UI dùng placeholder và vẫn cho phát nếu file tương thích.

## 5. FFmpeg requirements

- Kiểm tra `ffmpeg -version` và encoder WebP support khi bootstrap/deploy.
- Không nối user input vào shell command. Dùng `exec.CommandContext` với args riêng.
- Giới hạn `-frames:v 1`, `-threads 1`, thời gian chạy và stdout/stderr buffer.
- Chọn video stream đầu tiên hợp lệ (`0:v:0`); xử lý file không có video stream.
- Scale giữ aspect ratio, không upscale, tối đa 640×360.
- Ghi vào `.tmp`, verify output, rồi rename.
- Nếu libwebp không có, fallback JPEG theo cùng bounding box; metadata phải ghi MIME/extension thực.
- Job có priority thấp hơn playback và upload finalization.

Lệnh chỉ mang tính định hướng, cần kiểm thử trên FFmpeg build thực tế:

```bash
ffmpeg -hide_banner -loglevel error -y \
  -ss 00:00:30 -i input.mkv \
  -map 0:v:0 -frames:v 1 \
  -vf "scale=w='min(640,iw)':h='min(360,ih)':force_original_aspect_ratio=decrease" \
  -threads 1 -c:v libwebp -quality 78 -compression_level 4 \
  output.tmp.webp
```

Timestamp phải được tính từ duration, không cố định 30 giây cho mọi video. Nếu FFmpeg build không hỗ trợ filter/encoder như trên, agent điều chỉnh sau khi test và cập nhật tài liệu.

## 6. Frontend display rules

- Dùng native `loading="lazy"` cho ảnh ngoài viewport.
- Khai báo width/height hoặc aspect ratio để tránh layout shift.
- Không tải poster lớn cho tất cả item khi list dài; pagination/virtualization khi cần.
- Dùng placeholder có cùng kích thước để không nhảy layout.
- Không request thumbnail endpoint nếu URL versioned cache còn hợp lệ.
- Không preload mọi poster ở trang Home; chỉ preload ảnh thật sự LCP nếu đã đo được.

## 7. Cache policy

- Thumbnail URL nên có version/token từ media `thumbnail_version` hoặc file key immutable.
- Có thể `Cache-Control: private, max-age=2592000, immutable` khi URL thay đổi mỗi lần regenerate.
- Không cho phép truy cập thumbnail riêng tư trái quyền chỉ vì đoán ID; endpoint phải xác thực session hoặc dùng cơ chế signed URL ngắn hạn an toàn.
- Cache của trình duyệt có thể giữ poster; không cache poster vô hạn trong Service Worker.

## 8. Tiêu chí chất lượng

- Không upscale.
- Không có ảnh corrupt/0 byte.
- Tỷ lệ ảnh không bị méo.
- File có MIME đúng và extension đúng.
- Thumbnails không được tạo lại trong API list request.
- Thumbnail job không chạy đồng thời quá giới hạn.
- Thống kê thời gian xử lý và dung lượng output được ghi nhận.
