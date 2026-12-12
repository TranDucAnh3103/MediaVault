# AC-06 — Playback Progress & History

Status: PASS (API/SQLite layer verified in Go tests; WatchPage.tsx client hooks wired in Phase 5, live browser timeline pending Phase 6/7)

### AC-06-01 — Periodic progress
- Play video and allow progress update interval to fire.
- Expected: position saved at documented interval; updates are throttled/debounced.

### AC-06-02 — Pause and exit
- Pause and navigate away/close page where lifecycle permits.
- Expected: progress sent on pause and best-effort page exit; app does not depend solely on `beforeunload`.

### AC-06-03 — Resume
- Reopen same media.
- Expected: player offers resume at stored position; user can restart from beginning.

### AC-06-04 — Completion
- Play near end or trigger ended event.
- Expected: mark completed according to documented threshold; Continue Watching removes or labels completed correctly.

### AC-06-05 — Storage/DB fault
- Simulate progress API failure.
- Expected: playback continues; UI reports sync issue unobtrusively and retries safely.

## Evidence
Database rows and browser network timeline with timestamps.

- Date/environment: `2026-12-12`, Windows 11 x86_64, `go1.26.0`, `CGO_ENABLED=0`.
- Commands run:
  - `go vet ./...` (exit 0)
  - `go test -v ./...` (exit 0)
- Observed results:
  - `AC-06-01` (`TestAC06_01_to_05_ProgressContinueWatchingHistoryAndFault`): PASS — periodic `PUT /api/v1/media/{id}/progress` (`event=progress`) persisted position (`1200ms`) in `playback_progress`.
  - `AC-06-02` (`TestAC06_01_to_05_ProgressContinueWatchingHistoryAndFault`): PASS — `event=pause` updated position (`1800ms`) and surfaced item in `GET /api/v1/progress/continue-watching`.
  - `AC-06-03` (`TestAC06_01_to_05_ProgressContinueWatchingHistoryAndFault`): PASS — `GET /playback` returned `should_resume=true` at `1800ms`; `event=restart` reset `position_ms=0` and `should_resume=false`.
  - `AC-06-04` (`TestAC06_01_to_05_ProgressContinueWatchingHistoryAndFault`, `TestProgressContinueWatchingAndHistory`): PASS — both `>= 95%` (`96%`) and `event=ended` marked `completed=true`, removed item from Continue Watching, and coalesced `watch_history` (`4750ms` / `15000ms`).
  - `AC-06-05` (`TestAC06_01_to_05_ProgressContinueWatchingHistoryAndFault`): PASS — failed `PUT /progress` returned clean `404` JSON envelope while Range streaming (`206`) on valid media continued unaffected.
- Known caveats: Client-side `visibilitychange`/`pagehide` (`keepalive`) sync, non-blocking sync warning banner, and restart/resume prompt were implemented in `frontend/src/pages/WatchPage.tsx` and verified in `WatchPage.test.tsx`; live browser network timeline & E2E verification with the Go backend remain for Phase 6/7.
