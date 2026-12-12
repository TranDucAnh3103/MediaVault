# AC-04 — Library Scanner

Status: PARTIAL (AC-04-01..04, 06, 07 PASS on Windows; AC-04-05 OS symlink test SKIPPED on Windows privilege)

### AC-04-01 — First import
- Point scanner at controlled directory containing mixed video extensions and non-video files.
- Expected: only supported/probeable video candidates are processed; no non-video file is treated as a playable video.

### AC-04-02 — Incremental no-change scan
- Run scan twice without modifying files.
- Expected: second scan skips FFprobe and thumbnail generation for unchanged entries.

### AC-04-03 — Changed file
- Change size/mtime of a test media file.
- Expected: scanner marks metadata stale and re-probes that file only.

### AC-04-04 — Missing file
- Remove or move a file outside the application, then scan.
- Expected: record becomes `missing_file`; DB history is retained; file is not recreated or deleted elsewhere.

### AC-04-05 — Symlink escape
- Add symlink pointing outside allowed root.
- Expected: scanner does not follow it by default.

### AC-04-06 — Large directory
- Scan a large fixture directory with bounded concurrency.
- Expected: queue and memory remain bounded; scan does not block API startup or Home request.

### AC-04-07 — Concurrent playback
- Play test video while incremental scan runs.
- Expected: scan uses low priority and playback remains stable within measured baseline.

## Evidence
Scan duration, number of files statted/probed/skipped, max RSS, disk I/O wait and active FFprobe count.

- Date/environment: `2026-12-12`, Windows 11 x86_64, `go1.26.0`, `CGO_ENABLED=0`.
- Commands run:
  - `go vet ./...` (exit 0)
  - `go test -v ./...` (exit 0)
- Observed results:
  - `AC-04-01` (`TestAC04_01_to_04_ScannerLifecycle`): PASS — mixed directory (`clip.mp4`, `movie.mkv`, `readme.txt`, `cover.jpg`) imported only the `2` video files and probed them to `ready`.
  - `AC-04-02` (`TestAC04_01_to_04_ScannerLifecycle`, `TestIncrementalScanner`): PASS — second scan skipped both unchanged files (`SkippedUnchanged=2`) with `0` additional FFprobe calls.
  - `AC-04-03` (`TestAC04_01_to_04_ScannerLifecycle`): PASS — modifying `clip.mp4` size and mtime marked `MarkedStale=1` and re-probed only that file (total probe calls `2 -> 3`).
  - `AC-04-04` (`TestAC04_01_to_04_ScannerLifecycle`): PASS — deleting `clip.mp4` marked `MarkedMissing=1` (`media_status=missing_file`), preserved collection membership, and did not recreate or delete other files.
  - `AC-04-05` (`TestAC04_05_SymlinkEscape`, `TestIncrementalScanner`): `TestAC04_05_SymlinkEscape` **SKIPPED** on Windows (`symlink creation not permitted in this environment: A required privilege is not held by the client`); `isSymlinkMode(os.ModeSymlink | 0o777)` unit check passed, and full OS symlink scan test must execute on Linux CI or Home Server.
  - `AC-04-06` (`TestAC04_06_LargeDirectoryAndAC04_07_ConcurrentPlayback`): PASS — scanning 120 files across subdirectories with `JobQueueMaxPending=15` bounded active queue at `Queued=15`, overflowed `Deferred=105`, and `GET /api/v1/media?limit=20` returned paginated results immediately without probing.
  - `AC-04-07` (`TestAC04_06_LargeDirectoryAndAC04_07_ConcurrentPlayback`): PASS (cooperative yield hook verified with `AddActivePlayback(1)` during scan; real HDD I/O wait benchmark pending Linux Home Server run).
- Known caveats: Executed on Windows NTFS dev workstation; Linux OS symlink test (`AC-04-05`) and real HDD `WDC WD3200BPVT-2` I/O wait measurements during concurrent playback (`AC-04-07`) remain to be verified on the Home Server.
