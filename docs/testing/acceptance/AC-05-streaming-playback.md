# AC-05 — Streaming & Browser Compatibility

Status: PARTIAL (AC-05-01..07 PASS in Go tests; live NGINX internal & AC-05-08 LAN/Tailscale/Tunnel throughput pending Home Server deployment)

### AC-05-01 — Direct Play
- Open known browser-compatible MP4 H.264/AAC.
- Expected: source is original, no FFmpeg encode process starts, quality label matches real metadata.

### AC-05-02 — HTTP byte range
- Send `Range: bytes=0-1023` to stream URL.
- Expected: `206 Partial Content`, correct `Content-Range`, exact response length and `Accept-Ranges: bytes` where applicable.

### AC-05-03 — Seek middle/end
- Seek to middle and near end in browser.
- Expected: player requests byte ranges and playback resumes without downloading full file from byte zero.

### AC-05-04 — Unauthorized stream
- Request stream URL without valid owner session.
- Expected: denied; internal NGINX URI cannot be accessed directly.

### AC-05-05 — Container mismatch / remux path
- Use compatible codecs in a container unsupported by target browser.
- Expected: no automatic realtime transcode; UI shows prepare-compatible-copy action where remux is feasible.

### AC-05-06 — Unsupported codec
- Use fixture with unsupported video codec.
- Expected: clear unsupported state; no automatic CPU-heavy transcode.

### AC-05-07 — File missing after metadata
- Remove file and request stream.
- Expected: clear missing-file status; no absolute path disclosure.

### AC-05-08 — LAN vs remote
- Test same file over LAN/Tailscale/remote tunnel where configured.
- Expected: measurements distinguish network bottleneck from server disk/CPU; app does not claim adaptive bitrate.

## Evidence
Response headers, browser console/network trace, `ffmpeg` process list, CPU/I/O metrics, seek test recording.

- Date/environment: `2026-12-12`, Windows 11 x86_64, `go1.26.0`, `CGO_ENABLED=0`, `ffmpeg 9.1` / `ffprobe 9.1`.
- Commands run:
  - `go vet ./...` (exit 0)
  - `go test -v ./...` (exit 0)
  - `GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -o bin/mediavault-linux-amd64 ./cmd/mediavault` (exit 0, binary size `17,239,520` bytes, removed after check)
- Observed results:
  - `AC-05-01` (`TestAC05_01_DirectPlay`): PASS — `GET /api/v1/media/{id}/playback` returned `compatibility.status=direct_play`, 1 variant (`Original · 1280×720 · H.264`), streamed bytes matched original MP4 identically with `0` remux/transcode jobs created.
  - `AC-05-02` (`TestAC05_02_and_03_HTTPByteRangeAndSeek`, `TestDeliverer_GoServeContentRangesAndXAccel`): PASS — `Range: bytes=0-1023` returned `206 Partial Content`, `Content-Range: bytes 0-1023/70284`, `Accept-Ranges: bytes`, exact 1,024-byte slice; invalid range returned `416`.
  - `AC-05-03` (`TestAC05_02_and_03_HTTPByteRangeAndSeek`): PASS — middle (`bytes=35142-37189`) and tail (`bytes=69260-`) Range requests returned `206 Partial Content` with exact slices.
  - `AC-05-04` (`TestAC05_04_UnauthorizedStreamAndXAccel`): PASS (API + header level) — unauthenticated `/stream` returned `401` with empty `X-Accel-Redirect`; authenticated `x_accel` mode emitted `X-Accel-Redirect: /_media_internal/...` with `200`. Live NGINX `internal;` 404 test remains to be verified on host NGINX (`deploy/nginx/mediavault.conf.example`).
  - `AC-05-05` (`TestAC05_05_ContainerMismatchRemux`, `TestRemuxer_MKVToMP4StreamCopy`, `TestQueue_ThumbnailAndRemuxShareSingleFFmpegSlot`): PASS — MKV H.264/AAC reported `remux_recommended` (`can_remux=true`), `POST /remux` queued stream-copy job sharing the single FFmpeg slot, produced `remux-mp4` (`206` MP4 `ftyp` Range stream), kept original MKV untouched, and scanner skipped `library/variants/`.
  - `AC-05-06` (`TestAC05_06_UnsupportedCodec`): PASS — `sample_unsupported_mpeg2.mkv` (`mpeg2video`/`mp2`) reported `unsupported_codec` (`direct_play=false`, `can_remux=false`) with non-transcoding guidance; `POST /remux` returned `422`.
  - `AC-05-07` (`TestAC05_07_FileMissingAfterMetadata`): PASS — deleting file after metadata caused `/playback` and `/stream` to return `410 Gone` (`missing_file`) without leaking `DataRoot` or `storage_key`, updating DB to `missing_file`.
  - `AC-05-08` (`TestAC05_08_NoFakeAdaptiveBitrate`): PARTIAL — verified API returns only actual variants without fake ABR options; real LAN vs Tailscale/Tunnel throughput & browser trace pending Home Server + PWA deployment.
- Known caveats: Live NGINX `internal;` routing and LAN/Tailscale/Tunnel measurements require Phase 6 deployment on the Home Server.
