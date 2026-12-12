# Database Design — SQLite

## 1. Chọn SQLite

Một chủ sở hữu và workload ghi nhỏ phù hợp với SQLite, không cần MySQL/MongoDB service thứ hai. Database phải ở filesystem local.

## 2. WAL và phiên bản SQLite

Có thể dùng WAL để reader/writer ít cản trở nhau và I/O ghi thường tuần tự hơn. Tuy nhiên WAL chỉ phù hợp khi mọi connection ở cùng host; không đặt DB trên network filesystem. WAL vẫn chỉ có một writer tại một thời điểm và cần checkpoint.

**Version gate:** SQLite WAL-reset bug được upstream ghi nhận đã sửa trong SQLite 3.51.3 (hoặc bản backport tương ứng). Vì Go driver có thể bundle SQLite riêng, agent phải đọc `SELECT sqlite_version()` lúc startup/test và xác minh runtime SQLite không thấp hơn 3.51.3 khi dùng WAL. Không dựa vào version của lệnh `sqlite3` ngoài hệ thống nếu binary Go dùng SQLite bundled khác.

Nguồn: https://www.sqlite.org/wal.html (xem phần WAL-reset bug và release fix).

## 3. Initial pragmas

Thiết lập/đọc lại giá trị thực tế khi startup. Candidate ban đầu:

```sql
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
PRAGMA synchronous=FULL;
```

`FULL` ưu tiên durability hơn tốc độ. Chỉ cân nhắc `NORMAL` nếu benchmark và người dùng chấp nhận khả năng mất một số transaction gần nhất khi mất điện/hard reboot. Không copy một file `.db` đơn lẻ trong khi WAL đang hoạt động; dùng SQLite backup API hoặc quy trình snapshot nhất quán. Đừng tự vô hiệu hóa checkpoint.

## 4. Tables (logical schema)

### `owner_credentials`
- `id` (singleton)
- `password_hash`
- `created_at`, `updated_at`

### `sessions`
- `id` (random opaque token hash)
- `created_at`, `expires_at`, `last_seen_at`

### `media`
- `id` (UUID/ULID)
- `title`
- `original_filename`
- `storage_key`
- `container`
- `mime_type`
- `size_bytes`
- `duration_ms`
- `width`, `height`
- `video_codec`, `video_profile`, `video_bitrate`
- `audio_codec`, `audio_channels`, `audio_bitrate`
- `metadata_status`, `thumbnail_status`, `media_status`
- `file_mtime_ns` (import reconciliation)
- `created_at`, `updated_at`, `deleted_at`

### `media_streams` (nếu cần lưu nhiều track)
- `id`, `media_id`, `stream_index`, `stream_type`, `codec`, `language`, `channels`, `width`, `height`, `bitrate`, `is_default`

### `media_variants`
- `id`, `media_id`, `variant_key` (`original`, `remux-*`, `external-*`)
- `storage_key`, `container`, `video_codec`, `audio_codec`, `width`, `height`, `bitrate`, `size_bytes`, `is_ready`

### `collections`, `collection_items`, `tags`, `media_tags`
- Quan hệ đơn giản, unique constraints để tránh duplicate membership.

### `playback_progress`
- `media_id` primary/unique
- `position_ms`, `duration_ms`, `updated_at`, `completed_at`

### `watch_history`
- `id`, `media_id`, `started_at`, `ended_at`, `watched_ms`

### `upload_sessions`
- `id`, `original_filename`, `expected_size`, `received_offset`, `checksum_expected`, `checksum_actual`, `staging_key`, `status`, `expires_at`, `created_at`, `updated_at`

### `jobs`
- `id`, `job_type`, `media_id`, `status`, `priority`, `attempts`, `last_error_code`, `created_at`, `started_at`, `finished_at`

### `app_settings`
- key/value chỉ cho setting không bí mật; secret ở env hoặc secret file.

## 5. Indexes

Tạo index có mục đích cho:
- `media(media_status, created_at)`
- `media(title)` hoặc FTS5 nếu search needs chứng minh cần full-text
- `media(storage_key)` unique
- `playback_progress(updated_at)`
- `upload_sessions(status, expires_at)`
- `jobs(status, priority, created_at)`
- mapping tables theo cả hai chiều khi query thực sự cần.

Không index mọi column. Đo query plan và thời gian thực tế.

## 6. SQLite connection policy

- Chọn Go driver có maintenance tốt, hỗ trợ đúng target Linux x86_64 và SQLite version.
- Thiết lập connection pool nhỏ, có chủ đích; không tạo writer connections quá nhiều.
- Giữ transaction ngắn; không giữ transaction trong lúc FFmpeg, stream video hoặc upload toàn file.
- Dùng context timeout cho query.
- Handle `SQLITE_BUSY` bằng retry ngắn có giới hạn cho transaction có thể retry.
- Schema migrations được version hóa và backup trước production upgrade.

## 7. Backup consistency

Dùng SQLite online backup API/driver support hoặc `VACUUM INTO` theo lịch. Nếu backup bằng file copy, phải dừng/đóng DB sạch và xử lý cả WAL/SHM đúng quy trình. Test restore thường xuyên.
