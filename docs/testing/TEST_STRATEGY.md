# Test Strategy

## 1. Test layers

- Unit: validation, path safety, state machine, codec mapping, upload offset math, thumbnail sizing.
- Integration: SQLite migrations/repositories, upload staging, FFprobe invocation, job queue, auth middleware.
- HTTP contract: status codes, cookies, pagination, error body, Range and conditional requests.
- E2E: login → upload → library → playback → progress → reopen.
- Performance: upload RAM boundedness, HDD I/O behavior, scan contention, playback during background task.
- Recovery: process kill/restart during upload/finalize/job, SQLite restore, file reconciliation.
- UI: responsive, accessibility, keyboard, loading/error/offline, PWA install.

## 2. Test fixtures

Keep small redistributable fixtures in `tests/fixtures/` and document origin/license. Include:
- MP4 H.264/AAC short video.
- MKV H.264/AAC short video.
- WebM VP9/Opus if available.
- Unsupported codec fixture only when legally/technically available.
- Portrait video and non-16:9 video.
- Very short video.
- No audio, multiple audio tracks, subtitle track.
- Corrupt/truncated file.

Do not commit large copyrighted media. Generate synthetic fixtures locally with FFmpeg when possible.

## 3. Acceptance test authoring

Each feature has a separate Markdown file under `docs/testing/acceptance/`. The file contains:
- AC IDs.
- Preconditions.
- Steps.
- Expected result.
- Automated test mapping.
- Evidence required.
- Status: NOT RUN / PASS / FAIL / BLOCKED.

Agent must update the file after test. Never change `NOT RUN` to `PASS` unless command/test has actually run and evidence recorded.

## 4. Phase closure

A phase closes only when:
- All mandatory AC pass.
- No known data-loss or unauthorized-access defect.
- Tests run on target Go/SQLite/FFmpeg environment.
- UI quality gate passes for UI phase.
- Performance evidence exists where relevant.
- Docs and deployment notes reflect implementation.

## 5. Performance test method

Use real test videos and real home server. Separate cold-cache and warm-cache runs. Record disk type, filesystem, client/browser, LAN/Tailscale/remote path, source bitrate/resolution and concurrent background jobs. Do not compare test runs with different conditions without noting it.

## 6. Test evidence template

```text
AC ID:
Status: NOT RUN | PASS | FAIL | BLOCKED
Date/environment:
Command or manual procedure:
Observed result:
Expected result:
Evidence/log path:
Known caveats:
```
