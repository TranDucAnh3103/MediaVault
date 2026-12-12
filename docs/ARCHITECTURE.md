# System Architecture

## 1. Architecture decision

Dùng **modular monolith Go + static React PWA + SQLite + filesystem + NGINX**. Với một chủ sở hữu và tài nguyên giới hạn, microservices sẽ tăng chi phí vận hành, RAM, deployment và debug mà không đem lại lợi ích tương xứng.

## 2. Logical architecture

```text
Desktop / Mobile Browser / Installed PWA
                 |
                HTTPS
                 |
        NGINX reverse proxy
          /             \
   /api/* -> Go API      /_media_internal/* (internal only)
                 |                   ^
        Go modular monolith          |
   auth / library / upload / jobs    | X-Accel-Redirect
        / playback / metadata -------+
                 |
       SQLite (local filesystem)
                 |
    Media filesystem + thumbnails
                 |
     FFprobe / FFmpeg subprocesses
       (bounded background workers)
```

Frontend static build có thể được NGINX phục vụ trực tiếp. Go API không phục vụ bundle frontend ở production nếu NGINX đã làm việc đó.

## 3. Go modules

Đề xuất package boundaries:

- `internal/auth`: owner login, session, password verification.
- `internal/media`: media entity, metadata và trạng thái.
- `internal/storage`: root path, storage key, safe open, atomic finalize, disk usage.
- `internal/upload`: upload sessions, offsets/chunks, checksum và cleanup.
- `internal/playback`: playback info, stream authorization và progress.
- `internal/streaming`: adapter cho X-Accel-Redirect hoặc Go ServeContent fallback.
- `internal/library`: scanner, import và incremental reconciliation.
- `internal/thumbnail`: poster job, output validation, fallback format.
- `internal/jobs`: bounded in-process job queue, priority, retry và cancellation.
- `internal/database`: SQLite initialization, migrations, repositories.
- `internal/http`: route registration, middleware, error mapping.
- `internal/config`: env/config parsing và validation.
- `internal/observability`: structured logs, metrics nhẹ và health checks.

Không tạo service độc lập cho từng package. Gọi package qua interface nhỏ khi có lợi, nhưng tránh DI framework.

## 4. Process model

- Một Go process cho API và background job scheduler.
- Một NGINX process hiện hữu hoặc container phù hợp; không chạy thêm proxy trùng nếu không cần.
- FFprobe/FFmpeg được chạy bằng `exec.CommandContext`, không qua shell interpolation.
- Tối đa một FFmpeg thumbnail/remux job nặng lúc đầu; FFprobe scan cũng concurrency thấp.
- Worker queue phải bounded. Nếu queue đầy, trả trạng thái `queued`/`deferred`; không tăng RAM vô hạn.

## 5. Request paths

### 5.1 API request

1. NGINX nhận request.
2. Proxy `/api/v1/*` đến Go.
3. Go xác thực owner session.
4. Handler validate dữ liệu và gọi domain/repository.
5. Response JSON có schema thống nhất.

### 5.2 Video playback với NGINX

1. Client gọi `GET /api/v1/media/{id}/playback`.
2. Go kiểm tra session, media state và file existence.
3. Go trả playback descriptor; stream URL trỏ đến endpoint authorize.
4. Client gọi stream endpoint có cookie session.
5. Go xác thực quyền, lấy storage key từ DB, không nhận path do client truyền.
6. Go trả `X-Accel-Redirect` tới URI internal đã map từ storage key.
7. NGINX internal location phục vụ file và xử lý byte ranges.

Cấu hình `internal` của NGINX ngăn client gọi trực tiếp URI nội bộ; X-Accel-Redirect là một cơ chế internal redirect được NGINX hỗ trợ. Phải test cấu hình thực tế trước production. Tham khảo: https://nginx.org/en/docs/http/ngx_http_core_module.html

### 5.3 Fallback nếu không dùng X-Accel

Go có thể mở `*os.File` và dùng `http.ServeContent`/`http.ServeFile` để xử lý HTTP range. Không dùng `io.Copy` đơn giản cho stream range. Go `ServeContent` xử lý Range, validators và conditional requests khi nguồn implement `io.ReadSeeker`: https://pkg.go.dev/net/http#ServeContent

Chọn một đường media delivery chính trong production; không duy trì hai implementation song song nếu không có nhu cầu kiểm thử rõ ràng.

## 6. Static metadata vs media bytes

- SQLite: title, duration, codec, dimensions, storage key, status, tags, progress.
- Filesystem: original media, thumbnail, subtitles, optional remux copy.
- Không lưu binary video trong SQLite.
- Không tạo cache layer Redis.
- Không để frontend biết absolute filesystem path.

## 7. Storage key

Mỗi media file có ID/UUID và storage key do server tạo, ví dụ:

```text
library/ab/cd/01J...XYZ.mkv
thumbnails/ab/cd/01J...XYZ.webp
```

Tên file gốc được lưu như metadata để hiển thị/tải xuống; không ghép trực tiếp vào filesystem path. Directory sharding theo prefix giúp tránh một thư mục cực lớn. Thư mục media root phải nằm ngoài Docker overlay filesystem.

## 8. Configuration

Mọi path, bind address, upload cap, concurrency, thumbnail dimension, job timeout và NGINX internal prefix phải được cấu hình qua env/config. Có `.env.example`, không commit secret.

## 9. Startup order

1. Parse và validate config.
2. Xác minh root directory, permissions và free space.
3. Mở SQLite, xác minh SQLite runtime version và chạy migrations.
4. Kiểm tra FFprobe/FFmpeg availability/capabilities.
5. Start HTTP API và health endpoint.
6. Start background worker queue.
7. Nếu bật scan-on-start, enqueue incremental scan sau khi API healthy; không chặn startup và không chạy full scan mù.

## 10. Failure boundaries

- Thumbnail failure không làm mất video hoặc ngăn video được phát nếu playable.
- FFprobe failure: media giữ trạng thái `metadata_error`; cho phép retry/manual inspect, không tự xóa.
- Disk full: upload finalize không được đánh dấu ready; trả lỗi rõ và giữ staging an toàn theo retention.
- SQLite unavailable: API readiness fail; không nhận upload mới.
- NGINX file path missing: trả 404/410 có log nội bộ, không leak absolute path.
