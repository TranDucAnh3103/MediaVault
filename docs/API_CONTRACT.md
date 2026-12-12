# API Contract — v1

## 1. General rules

- Base path: `/api/v1`.
- JSON UTF-8.
- Cookie-based owner session; không expose bearer token trong localStorage.
- Lỗi có shape ổn định: `{ "error": { "code": "...", "message": "...", "request_id": "..." } }`.
- Pagination bằng cursor hoặc `limit` có upper bound.
- Mọi endpoint media kiểm tra session và media state.
- Không nhận physical path từ client.

## 2. Authentication

- `POST /auth/login`
- `POST /auth/logout`
- `GET /auth/session`

Chỉ tạo owner credentials thông qua bootstrap command/CLI hoặc setup flow chỉ hoạt động khi chưa có owner. Không public registration.

## 3. Library

- `GET /media?cursor=&limit=&sort=&collection_id=&tag_id=`
- `GET /media/{id}`
- `PATCH /media/{id}` — title/description/metadata do user chỉnh, không sửa file gốc.
- `DELETE /media/{id}` — đưa vào trash/soft-delete trong MVP.
- `GET /collections`
- `POST /collections`
- `PATCH /collections/{id}`
- `DELETE /collections/{id}`
- `PUT /collections/{id}/items/{mediaId}`
- `DELETE /collections/{id}/items/{mediaId}`
- `GET /search?q=&cursor=&limit=`

## 4. Upload

- `POST /uploads` — tạo session.
- `PATCH /uploads/{id}` — gửi chunk append với upload offset.
- `GET /uploads/{id}` — status/offset để resume.
- `POST /uploads/{id}/complete` — finalize.
- `DELETE /uploads/{id}` — cancel.

Response upload session:

```json
{
  "id": "upload-id",
  "offset": 0,
  "chunk_size": 8388608,
  "expires_at": "ISO-8601"
}
```

Contract phải định nghĩa content type, offset header, conflict status, checksum format, size cap và idempotency behavior. Không chấp nhận out-of-order chunk trong MVP.

## 5. Playback

- `GET /media/{id}/playback` — metadata, stream URL, codec info và available variants.
- `GET /media/{id}/stream` — authorize rồi internal redirect hoặc stream fallback.
- `GET /media/{id}/poster` — authorize poster access.
- `GET /media/{id}/subtitles` — list subtitle assets.
- `PUT /media/{id}/progress` — upsert playback progress.
- `GET /progress/continue-watching`
- `GET /history`

Playback descriptor mẫu:

```json
{
  "media_id": "media-id",
  "title": "Example",
  "duration_ms": 3600000,
  "streams": {
    "container": "mp4",
    "video_codec": "h264",
    "audio_codec": "aac",
    "width": 1920,
    "height": 1080,
    "bitrate": 8000000
  },
  "available_variants": [
    { "key": "original", "label": "Original · 1080p", "stream_url": "/api/v1/media/media-id/stream?variant=original" }
  ]
}
```

Chỉ liệt kê variant thực sự tồn tại và ready.

## 6. Admin / system

- `POST /admin/scan` — enqueue incremental scan.
- `GET /admin/jobs`
- `POST /admin/jobs/{id}/retry`
- `GET /admin/storage`
- `GET /health/live`
- `GET /health/ready`

Không expose health details nhạy cảm ra public nếu không cần.

## 7. HTTP status expectations

- `200`: successful query/action.
- `201`: resource created.
- `202`: asynchronous job queued.
- `204`: successful no-content action.
- `400`: invalid input.
- `401`: no valid owner session.
- `403`: authenticated but action disallowed.
- `404`: unknown resource or not visible.
- `409`: offset mismatch/state conflict/duplicate transition.
- `413`: payload/file too large.
- `416`: invalid byte range on stream.
- `422`: valid syntax but incompatible state/content.
- `429`: rate/concurrency limit.
- `507` or documented `insufficient_storage`: disk full, depending on proxy/app handling.

## 8. API tests

OpenAPI document hoặc generated contract phải được thêm khi endpoint MVP ổn định. Integration tests xác minh status, body, content type, cookie security, Range, pagination và error cases. Không để docs và implementation lệch nhau.
