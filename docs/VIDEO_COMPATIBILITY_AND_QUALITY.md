# Video Compatibility, Quality & Playback Policy

## 1. Nguyên tắc

**Original-first, Direct Play first, no real-time transcoding.** Media gốc luôn được giữ nguyên và là bản chuẩn. Server không tự giảm resolution, bitrate, frame rate hoặc codec chỉ vì người dùng mở video.

## 2. Vì sao không thể chỉ dựa vào phần mở rộng

`.mp4`, `.mkv`, `.avi` chỉ cho biết container. Khả năng phát phụ thuộc cả container, video codec, audio codec, profile/level, browser, OS và thiết bị. FFprobe phải đọc stream metadata thay vì suy luận từ extension.

Frontend có thể dùng:

- `HTMLMediaElement.canPlayType()` với MIME type và codec string để ước lượng.
- `navigator.mediaCapabilities.decodingInfo()` khi có hỗ trợ để hỏi khả năng decode/smooth/power-efficient.
- Kết quả trên chỉ là tín hiệu hỗ trợ; phát thử vẫn phải bắt lỗi `error`, `waiting`, `stalled` và `loadedmetadata`.

Tham khảo:
- https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/canPlayType
- https://developer.mozilla.org/en-US/docs/Web/API/Media_Capabilities_API/Using_the_Media_Capabilities_API

## 3. Flow khi upload lần đầu

1. Upload vào staging; file chưa xuất hiện trong thư viện Ready.
2. Verify size/chunks/checksum theo chính sách upload.
3. Atomic finalize vào library.
4. Tạo media record với `metadata_status=pending` và `thumbnail_status=pending`.
5. Enqueue FFprobe job ưu tiên vừa/thấp; đọc container, duration, video/audio/subtitle streams, resolution, bitrate nếu có.
6. Khi metadata tối thiểu hợp lệ, media có thể chuyển `status=ready`; thumbnail vẫn có trạng thái độc lập.
7. Enqueue một thumbnail job riêng, priority thấp.
8. Nếu FFprobe lỗi, media chuyển `metadata_error`; file gốc vẫn được giữ và có retry.

Không chạy FFmpeg encode khi upload hoàn tất.

## 4. Flow khi mở video lần đầu

1. Frontend gọi playback info.
2. API trả codec/container/duration/resolution/bitrate và các variant thực sự tồn tại.
3. Frontend kiểm tra khả năng browser bằng `canPlayType`/Media Capabilities.
4. Nếu có thể Direct Play: dùng source gốc, không chạy background processing.
5. Browser tải metadata và byte ranges khi cần. Không yêu cầu Go đọc toàn bộ file.
6. Nếu media lỗi decode/unsupported, hiển thị thông báo có nguyên nhân; không retry vô hạn và không âm thầm chuyển sang transcoding.

### Tua video

HTTP Range phải hoạt động để player tải một phần của file và seek. Với NGINX static file delivery, test `206 Partial Content`, `Content-Range`, `Accept-Ranges` và seek ở giữa/cuối file. Với Go fallback, `http.ServeContent` hỗ trợ Range khi nguồn là `io.ReadSeeker`.

## 5. Mở video ở những lần sau

- Không tạo lại thumbnail/metadata khi playback.
- Không tạo bản encode mới ở mỗi lần mở.
- API lấy metadata từ SQLite.
- NGINX phục vụ file gốc theo Range.
- OS page cache có thể giúp lần đọc sau nhanh hơn nếu dữ liệu vẫn nằm trong RAM, nhưng không được giả định toàn bộ video đã cache.
- Không cache toàn bộ file vào RAM, IndexedDB hoặc Service Worker.
- Poster có thể dùng HTTP cache với URL versioned; video cache phải có chính sách riêng tư rõ ràng.

## 6. Hiển thị chất lượng

Quality label phản ánh file/variant thật, ví dụ `Original · 1920×1080 · H.264`. Không hiển thị lựa chọn 480p/720p/1080p nếu các bản này không tồn tại.

Trong MVP, mỗi video có thể chỉ có variant `original`. API trả `available_variants` chứa đúng các bản đã có. Nếu sau này người dùng upload thêm bản chất lượng thấp, có thể liên kết chúng vào cùng media asset; không tự sinh.

## 7. Video không tương thích

Phân loại:

### A. Container không phù hợp nhưng audio/video codec tương thích

Có thể chuẩn bị một bản **remux/stream copy** ngoại tuyến bằng FFmpeg `-c copy`, nếu codec tương thích với container đích và không cần decode/encode. Đây không phải bảo đảm mọi MKV đều remux được sang MP4.

- Chỉ chạy khi người dùng yêu cầu hoặc policy cho phép.
- Chạy background, tối đa một job nặng.
- Ghi ra thư mục variants tạm, verify output trước khi publish.
- Giữ nguyên file gốc.
- Có thể cần xử lý subtitle/container compatibility riêng.

### B. Video/audio codec không được browser hỗ trợ

Remux không giải quyết được codec không hỗ trợ. Không transcoding realtime trên P6200. UI đưa ra hướng dẫn: dùng thiết bị/browser hỗ trợ codec hoặc chuẩn bị bản H.264/AAC tương thích trên máy tính mạnh hơn rồi upload thành variant bổ sung.

### C. File bị lỗi/corrupt

Hiển thị lỗi đọc/metadata rõ ràng; cho phép retry probe, không tự xóa file.

## 8. Quality ladder trong tương lai

Nếu sau này cần nhiều chất lượng:

- Generate offline trên máy mạnh hoặc upload các version đã encode sẵn.
- Lưu mỗi variant riêng, gắn với media ID và codec/resolution/bitrate thực.
- Không tạo HLS/DASH chỉ vì có nhiều variants; cần quyết định riêng về adaptive streaming.
- Không dùng server yếu để transcode khi đang phát.

## 9. Playback state machine

```text
ready
  -> playback_requested
  -> authorized
  -> direct_play
       -> playing
       -> paused
       -> seeking
       -> ended
       -> playback_error

unsupported
  -> user_guidance
  -> optional_prepare_variant
  -> variant_ready
  -> direct_play
```

## 10. Error UX

- Unsupported container/codec: nêu codec/container đã probe và cách xử lý.
- Network stalled: cho retry/reload stream, giữ progress cuối cùng.
- File missing: trạng thái `missing_file`, không để player loading vô hạn.
- Range failure: log status/header nội bộ; UI hiển thị lỗi phát, không expose physical path.
- Browser không hỗ trợ Media Capabilities: tiếp tục dùng canPlayType và playback attempt.
