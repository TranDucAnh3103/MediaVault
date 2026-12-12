# AC-09 — HDD/CPU/RAM Performance

Status: NOT RUN

## Environment record required

- CPU model/cores.
- RAM total/available/swap.
- Physical device model/type (`ROTA`, SMART) and filesystem.
- Existing server services and their baseline resource use.
- Client/browser and connection route (LAN/Tailscale/Tunnel).
- Test media sizes, codecs, bitrate and duration.

## Cases

### AC-09-01 — Idle footprint
- Start app with no media jobs.
- Expected: memory/CPU baseline recorded; no unnecessary database or queue service started.

### AC-09-02 — Playback without jobs
- Play representative 1080p original over LAN.
- Expected: no transcoding; CPU and I/O are measured; no swap storm.

### AC-09-03 — Playback during thumbnail job
- Play while one thumbnail generates.
- Expected: player remains usable; job concurrency is bounded.

### AC-09-04 — Playback during scan
- Play while incremental scan runs.
- Expected: scan priority is low; compare buffering/seek against baseline.

### AC-09-05 — Upload while playback
- Upload large file while playing existing video.
- Expected: no RAM growth proportional to upload size; concurrency limit works; record whether HDD contention is acceptable.

### AC-09-06 — Cold and warm cache
- Repeat same playback test with cold/warm OS cache where safely possible.
- Expected: results are labeled separately; do not claim that warm-cache result represents first play.

### AC-09-07 — Large library listing
- Query library with at least 1,000 metadata records if test data allows.
- Expected: server returns paginated results; it does not stat/probe every media file per request.

### AC-09-08 — No hidden transcode
- Inspect processes during all playback tests.
- Expected: no FFmpeg video encoder job starts on ordinary Direct Play.

## Evidence
Record actual measurements, p50/p95 where enough samples exist, CPU/RSS, disk throughput/utilization/I/O wait, buffering events and network throughput. Do not invent numeric pass values before baseline; owner approves thresholds after first real measurement.
