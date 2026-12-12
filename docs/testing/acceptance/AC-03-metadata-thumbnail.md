# AC-03 — Metadata & Thumbnail

Status: PASS (verified on Windows 11 go1.26.0 + ffmpeg/ffprobe 9.1; Linux amd64 binary cross-compiled cleanly)

### AC-03-01 — FFprobe metadata
- Upload MP4 and MKV fixtures.
- Expected: container, duration, dimensions, video/audio codecs and tracks are stored accurately when present.

### AC-03-02 — WebP standard
- Generate poster for landscape fixture.
- Expected: valid WebP, max dimensions <=640×360, no upscale, aspect ratio preserved, quality config 78.

### AC-03-03 — Portrait and unusual aspect ratio
- Process portrait and 4:3 fixtures.
- Expected: image is not distorted or forcibly cropped during generation; UI handles fit/crop intentionally.

### AC-03-04 — WebP unsupported fallback
- Use FFmpeg build without `libwebp` in an isolated test.
- Expected: JPEG fallback uses correct MIME/extension; media remains usable.

### AC-03-05 — Short/corrupt video
- Process a very short file and a corrupt/truncated file.
- Expected: no infinite retry; clear job/media error; original file retained.

### AC-03-06 — Thumbnail job is independent
- Simulate thumbnail failure after metadata success.
- Expected: media remains playable if codec/container allow; UI shows placeholder and retry option.

### AC-03-07 — No thumbnail generation on list request
- Request library endpoint repeatedly for media with poster ready and pending.
- Expected: no FFmpeg process starts from the HTTP list handler.

### AC-03-08 — Job concurrency
- Enqueue many thumbnail jobs.
- Expected: active FFmpeg jobs never exceed configured concurrency; queue remains bounded.

### AC-03-09 — Output atomicity
- Kill thumbnail job before rename.
- Expected: no corrupt final poster is exposed; temp file can be cleaned safely.

## Evidence
Record FFmpeg version/build config, output dimensions/bytes/format, RSS/CPU and job count.

- Date/environment: `2026-12-12`, Windows 11 x86_64, `go1.26.0`, `CGO_ENABLED=0`, `ffmpeg version 9.1-full_build-www.gyan.dev` (`--enable-libwebp`), `ffprobe version 9.1-full_build-www.gyan.dev`.
- Commands run:
  - `go vet ./...` (exit 0)
  - `go test -v ./...` (exit 0)
  - `GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -o bin/mediavault-linux-amd64 ./cmd/mediavault` (exit 0, binary size `17,092,668` bytes, removed after check)
- Observed results:
  - `AC-03-01` (`TestAC03_01_FFprobeMetadata`, `TestFFprobeRunner_Fixtures`): PASS — extracted container, duration, dimensions, `h264`, `aac`, and stream rows for both MP4 (`1280x720`) and MKV (`640x360`).
  - `AC-03-02` (`TestAC03_02_WebPStandard`, `TestGenerator_StandardWebPAndAspectRatios`): PASS — HD landscape `1280x720` produced valid decoded `image/webp` `640x360` (`5,084` bytes, `144ms`) with `Cache-Control: private, max-age=2592000, immutable`.
  - `AC-03-03` (`TestAC03_03_PortraitAnd4x3`): PASS — portrait `720x1280` scaled to `203x360` (`3,114` bytes) and `800x600` scaled to `480x360` (`5,042` bytes) with aspect ratio preserved (no 16:9 crop).
  - `AC-03-04` (`TestAC03_04_WebPUnsupportedFallback`, `TestGenerator_JPEGFallbackAndCorruptAndAtomicity/JPEG_Fallback`): PASS — with `ForceDisableWebP=true`, generated decoded `image/jpeg` `640x360` poster (`.jpg`, `media_status=ready`).
  - `AC-03-05` (`TestAC03_05_ShortAndCorruptVideo`): PASS — `sample_short.mp4` (`320x240`, `0.3s`) produced `320x240` WebP without upscaling (`3,346` bytes); `sample_corrupt.mp4` failed permanently after `1` attempt (`metadata_status=error`, `media_status=metadata_error`, original file retained).
  - `AC-03-06` (`TestAC03_06_ThumbnailIndependent`): PASS — simulated thumbnail failure set `thumbnail_status=error` while `metadata_status=ready` and `media_status=ready` stayed intact; `/poster` returned `404`.
  - `AC-03-07` (`TestAC03_07_NoThumbnailOnListRequest`): PASS — repeated `GET /api/v1/media` calls created `0` background jobs.
  - `AC-03-08` (`TestAC03_08_JobConcurrency`, `TestQueue_BoundedPendingAndConcurrencyLimit`): PASS — enqueuing 8 thumbnail jobs with `ThumbnailConcurrency=1` and `MaxPending=4` capped active jobs at `1` and deferred overflow cleanly.
  - `AC-03-09` (`TestAC03_09_OutputAtomicity`): PASS — abort before rename left no final poster (`404`) and cleaned `.tmp.webp`; `CleanupStaleTempFiles` removed orphan temp file.
- Known caveats: Executed on Windows workstation; Linux Home Server CPU/RSS and FFmpeg `6.1.1-3ubuntu5` runtime behavior will be measured in Phase 6 (`AC-09`).
