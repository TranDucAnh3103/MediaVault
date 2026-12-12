# Development Roadmap & Phase Gates

Không triển khai toàn bộ một lần. Mỗi phase có deliverable và phải PASS AC tương ứng trước khi phase kế tiếp phụ thuộc vào nó.

## Phase 0 — Repository & hardware verification

**Scope:** repo, docs, inspect hardware, baseline benchmark.

Deliverables:
- Monorepo skeleton.
- `AGENT.md`, docs, lint/test commands.
- Hardware report: CPU, RAM, storage device type, filesystem, mount, SMART, free space, baseline services.
- Decision xác nhận direct play, storage root và network access.

Gate: `AC-00-foundation.md`.

## Phase 1 — Go API foundation & SQLite

**Scope:** Go server, config, logging, health, SQLite migrations, owner bootstrap/login.

Deliverables:
- Go modular monolith.
- SQLite runtime version check; migration runner.
- Login/session cookie.
- Health live/ready.
- Unit/integration tests.

Gate: `AC-01-foundation-auth.md`.

**Status:** `DONE (Code Complete)`

**Đã triển khai:**
- Go modular monolith (`backend/cmd/mediavault`, `internal/config`, `internal/observability`, `internal/database`, `internal/auth`, `internal/http`).
- Driver `modernc.org/sqlite v1.64.0` (bundled SQLite runtime `3.54.1` `>= 3.51.3` bật `PRAGMA journal_mode=WAL`) + migration `0001_initial_schema.sql`.
- Owner bootstrap 1 lần (API + CLI), login/logout với session cookie (`HttpOnly`, `Secure` theo HTTPS, `SameSite=Lax`), rate limiting chống brute-force và log scrubbing.
- Health endpoints `/api/v1/health/live` & `/api/v1/health/ready`, unit/integration tests và cross-compile `linux/amd64`.

**Đánh giá tiêu chí AC (`AC-01-foundation-auth.md`):**
- **Đủ ở mức dev/CI (`PASS` 6/6: `AC-01-01..06`)** trên Windows 11 `go1.26.0` và build được binary `linux/amd64`.
- *Lưu ý:* Runtime trong container Linux trên Home Server sẽ được kiểm chứng lại ở Phase 6.

## Phase 2 — Storage & resumable upload

**Scope:** storage root, staging, sequential chunks, resume, verify, finalize.

Deliverables:
- Safe storage key mapping.
- Disk-space checks.
- Upload state machine.
- Crash reconciliation.

Gate: `AC-02-upload-storage.md`.

**Status:** `DONE (Code Complete)`

**Đã triển khai:**
- Safe storage & sharded key mapping, bảo vệ path traversal (`internal/storage`).
- Kiểm tra dung lượng đĩa khả dụng trước khi nhận dữ liệu (`internal/storage/disk_unix.go`, `disk_windows.go`).
- Sequential resumable upload + upload state machine (`internal/upload/service.go`, `internal/http/upload_handlers.go`), trả `409` kèm `Upload-Offset` khi lệch offset.
- Startup crash reconciliation (`internal/upload/reconcile.go`) xử lý byte dư ở `.part` và khôi phục trạng thái ranh giới rename / DB commit.

**Đánh giá tiêu chí AC (`AC-02-upload-storage.md`):**
- **Chưa đủ hoàn toàn trên môi trường đích (`PARTIAL`)**: `AC-02-01..08` và path traversal (`AC-02-09`) đã `PASS` (upload 500MB/2GB/5GB giữ Go `HeapAlloc <= 3.38 MiB`).
- *Còn thiếu / caveat cần test tiếp ở Phase 6:* test OS symlink (`TestSymlinkEscapeRejected`) bị `SKIP` trên Windows do quyền tạo symlink; `AC-02-02` mới đo Go `HeapAlloc` (chưa đo Linux `VmRSS` + HDD ext4); `AC-02-05` dùng mock `DiskSpaceChecker` (chưa test `ENOSPC` thật trên Linux).

## Phase 3 — Metadata, poster & library scan

**Scope:** FFprobe, thumbnail worker, incremental scanner, media list.

Deliverables:
- Metadata state independent of thumbnail state.
- One WebP poster max 640×360, JPEG fallback.
- Placeholder behavior.
- Manual incremental scan and retry.

Gates: `AC-03-metadata-thumbnail.md`, `AC-04-library-scan.md`.

**Status:** `DONE (Code Complete)`

**Đã triển khai:**
- Migration `0002_phase3_library_media.sql` và media repository (`internal/media/repository.go`).
- FFprobe metadata extraction (`internal/media/probe.go`), tách biệt `metadata_status` khỏi `thumbnail_status`.
- Thumbnail generator (`internal/thumbnail/generator.go`): 1 poster WebP tối đa `640×360` quality `78` giữ nguyên tỷ lệ (portrait/4:3 không méo, không upscale), JPEG fallback khi thiếu `libwebp`, ghi qua file tạm + rename nguyên tử.
- Bounded background job queue (`internal/jobs`, `concurrency=1`), manual incremental scanner (`internal/library/scanner.go`), API media/collections/admin (`internal/http/media_handlers.go`, `admin_handlers.go`) và bộ test fixtures (`tests/fixtures/`).

**Đánh giá tiêu chí AC:**
- **`AC-03-metadata-thumbnail.md`:** **Đủ ở mức dev (`PASS` 9/9: `AC-03-01..09`)** trên Windows `go1.26.0` + FFmpeg/FFprobe `9.1`; cần đo lại CPU/RSS thực tế với FFmpeg `6.1.1` trên Home Server ở Phase 6.
- **`AC-04-library-scan.md`:** **Chưa đủ hoàn toàn (`PARTIAL`)** — `AC-04-01..04, 06, 07` và unit check `isSymlinkMode` đã `PASS`; *còn thiếu:* test OS symlink (`TestAC04_05_SymlinkEscape`) bị `SKIP` trên Windows, và `AC-04-07` mới kiểm chứng hook cooperative yield (chưa đo HDD I/O wait thực tế trên Home Server).

## Phase 4 — Playback & streaming

**Scope:** Direct Play, Range, X-Accel or Go fallback, progress, errors.

Deliverables:
- Browser compatibility metadata.
- Authorized stream path.
- Range/seek verification.
- Continue Watching.

Gates: `AC-05-streaming-playback.md`, `AC-06-playback-progress.md`.

**Status:** `DONE (Code Complete)`

**Đã triển khai:**
- Migration `0003_phase4_playback_progress.sql`.
- Compatibility classifier & optional stream-copy MKV→MP4 remuxer dùng chung 1 slot FFmpeg (`internal/playback/compatibility.go`, `remux.go`, `service.go`), không tự động transcode realtime.
- Authorized delivery (`internal/streaming/delivery.go`): hỗ trợ HTTP `Range` (`206 Partial Content`, `416`), `X-Accel-Redirect` và Go `ServeContent` fallback, kèm mẫu cấu hình `deploy/nginx/mediavault.conf.example`.
- API playback/stream/remux/progress/continue-watching/watch-history (`internal/http/playback_handlers.go`).

**Đánh giá tiêu chí AC:**
- **`AC-05-streaming-playback.md`:** **Chưa đủ hoàn toàn (`PARTIAL`)** — `AC-05-01..07` đã `PASS` ở tầng Go API, Range, remux và `X-Accel-Redirect` header; *còn thiếu:* kiểm tra route NGINX `internal;` trả `404` thực tế trên host (`AC-05-04`) và đo throughput thực tế qua LAN/Tailscale/Tunnel (`AC-05-08`).
- **`AC-06-playback-progress.md`:** **Đủ ở tầng API/SQLite (`PASS` 5/5: `AC-06-01..05`)** và đã nối lifecycle client (`visibilitychange`/`pagehide` + `keepalive`, cảnh báo sync không ngắt phát) trong `WatchPage.tsx` ở Phase 5; cần xác minh thêm bằng network trace trình duyệt thật ở Phase 6.

## Phase 5 — React PWA & UI polish

**Scope:** routes, dashboard, library, upload manager, watch page, settings, PWA.

Deliverables:
- Responsive owner app.
- Installable PWA and offline App Shell.
- Correct loading/empty/error/offline states.
- UI/UX skill workflow and automated visual/a11y checks.

Gate: `AC-07-pwa-ui.md`.

**Status:** `DONE (Code Complete)`

**Đã triển khai:**
- Ứng dụng React + TypeScript + Vite PWA trong `frontend/` (`package.json`, `vite.config.ts` proxy `127.0.0.1:8092`, `index.html`, `public/manifest.webmanifest`, `public/icons/*`).
- Service Worker App Shell (`frontend/public/sw.js`, `src/pwa/registerSW.ts`) bypass hoàn toàn `/api/`, `/_media_internal/`, request có header `Range`, và response `video/*` / `audio/*`.
- Hệ design token dark/light (`tokens.css`, `app.css`), semantic components (`AppShell`, `MediaCard`, `ConfirmDialog` dùng `<dialog>` gốc qua `showModal()`, `StatePanel`).
- Typed API client (`src/api/client.ts`), sequential 8 MiB `ResumableUploader` (`src/api/uploader.ts`), `AuthContext`, `useOnlineStatus`, đủ 7 route (`LoginPage`, `HomePage`, `LibraryPage`, `UploadPage`, `WatchPage`, `CollectionsPage`, `AdminPage`).
- Bộ kiểm thử Vitest (`src/__tests__/uploader.test.ts`, `sw.test.ts`, `WatchPage.test.tsx`, `LibraryAndA11y.test.tsx`), production build (`tsc -b && vite build`), và static UI quality gate `unslop-anything`.

**Đánh giá tiêu chí AC (`AC-07-pwa-ui.md`):**
- **Chưa đủ hoàn toàn trên trình duyệt thật (`PARTIAL`)**: đã `PASS` toàn bộ 4 test files (8/8 Vitest tests), `tsc -b && vite build`, và `unslop-anything` `detect.js` (`EXIT=0`, `24` files scanned, `0` findings).
- *Còn thiếu để đóng hẳn AC-07 ở Phase 6/7:* kiểm tra cài đặt PWA qua HTTPS (`AC-07-01`), test reload offline trên DevTools (`AC-07-02`), ảnh chụp responsive `320px–1920px` & zoom 200% (`AC-07-05`), kiểm tra screen-reader/contrast trên trình duyệt thật (`AC-07-06`), và E2E streaming thật với backend (`AC-07-09`).

## Phase 6 — Security, performance & recovery

**Scope:** access control, path safety, resource limits, HDD benchmark, backup/restore, deployment.

Deliverables:
- Security test report.
- Performance report with real home server values.
- Backup and restore drill.
- Container deployment and rollback.

Gates: `AC-08-security.md`, `AC-09-hdd-performance.md`, `AC-10-deploy-recovery.md`.

**Status:** `PARTIAL (Deployed Live & Core Verified)`

**Đã triển khai:**
- CI/CD hoàn chỉnh trên GitHub Actions (`.github/workflows/ci-cd.yml`, repo `TranDucAnh3103/MediaVault`): chạy `go vet ./...`, `go test -race -count=1 ./...`, `npm test`, `npm run build`, push Docker image `linux/amd64` (`GOAMD64=v1`) lên `ghcr.io/tranducanh3103/mediavault-api:latest` (+ tag `sha-*`), và tự động sync frontend build (trỏ `https://api-mediavault.stephen.id.vn`) lên 1Panel Hosting `https://mediavault.stephen.id.vn`.
- Triển khai backend container `mediavault-api` trên Home Server (`deploy/docker-compose.homeserver.yml`) gắn nhãn `com.centurylinklabs.watchtower.enable=true` để `homeserver-watchtower` tự động theo dõi/cập nhật mỗi 300s, `127.0.0.1:8092:8092`, `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges:true`, `mem_limit: 512m`, bind `/srv/mediavault` (`stephen:www-data`, riêng `database/` `0700`), quota mặc định `100 GiB`.
- Cấu hình Cloudflare DNS (`api-mediavault.stephen.id.vn`), Cloudflare Named Tunnel (`homeserver-main` v3), và Host NGINX (`deploy/nginx/mediavault-api.conf`) hỗ trợ `X-Accel-Redirect` qua `/_media_internal/`.
- Thêm lệnh CLI online backup `mediavault backup --out ...` dùng SQLite `VACUUM INTO` + `PRAGMA integrity_check` và script `deploy/scripts/backup-mediavault.sh`.

**Đánh giá tiêu chí AC Phase 6:**
- **`AC-08-security.md`:** `PASS` trên toàn bộ kiểm tra live HTTPS (auth `401`, NGINX `internal;` `404`, CORS `204/403`, CSRF `403`, log sạch, `npm audit --omit=dev` `0` lỗ hổng) và unit/integration tests; lưu ý `TestAC04_05_SymlinkEscape` từng skip trên Windows khi dev nhưng toàn bộ suite Go `-race` đã `PASS` trên Linux CI.
- **`AC-09-hdd-performance.md`:** `PARTIAL` — đã đo thực tế Home Server khi idle (`4.359 MiB / 512 MiB`, `0.32% CPU`, `0` swap, ổ `/dev/sda` `ROTA=1` `263G` trống, SMART `PASSED`) và song song với `WaveLink`, `MemoStack`, `NodePilot`, `9Router`; các bài đo phát video thực tế (`AC-09-02..08`) chờ chủ sở hữu bootstrap và nạp video thật.
- **`AC-10-deploy-recovery.md`:** `PARTIAL` — đã `PASS` `AC-10-01` (cách ly container), `AC-10-02` (sống chung không xung đột dịch vụ cũ), `AC-10-03` (restart giữ dữ liệu & phục hồi healthy nhanh), và `AC-10-04` (backup SQLite online + kiểm tra `integrity_check=ok`); `AC-10-05..08` chờ dữ liệu video thật & diễn tập rollback phiên bản nâng cấp.

## Phase 7 — Production release

**Scope:** release candidate verification, documentation, smoke test.

Deliverables:
- Versioned image and frontend build.
- Deployment guide.
- Known limitations.
- Release checklist signed off by owner.

Gate: all AC files PASS; no critical/open blocker. Optional features remain out of scope.

## Change control

Nếu agent muốn thay đổi kiến trúc (thêm database khác, Redis, HLS, nhiều variants, public sharing, multi-user, worker service riêng, Rust), phải viết ADR: context, options, measured evidence, resource impact, rollback, migration and acceptance tests. Không triển khai trước khi owner chấp thuận.
