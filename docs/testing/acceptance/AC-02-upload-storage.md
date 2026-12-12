# AC-02 — Storage & Resumable Upload

Status: PARTIAL (AC-02-01..08 PASS on Windows; AC-02-09 path traversal PASS, OS symlink test SKIPPED on Windows privilege)

### AC-02-01 — Normal upload
- Upload a small valid MP4.
- Expected: chunks written to staging, verified and finalized; one media record created; original bytes match source.

### AC-02-02 — Large upload memory boundedness
- Upload representative 500 MB, 2 GB and 5 GB test files where storage allows.
- Monitor Go RSS.
- Expected: RSS does not grow proportional to file size; upload uses bounded buffers.

### AC-02-03 — Resume after network loss
- Upload several chunks, interrupt connection, query session, resume from returned offset.
- Expected: no duplicate bytes; final checksum matches source.

### AC-02-04 — Offset conflict
- Send chunk at wrong offset.
- Expected: 409/conflict and server returns current offset; file is not corrupted.

### AC-02-05 — Disk full
- Use a bounded test filesystem/quota to simulate no space.
- Expected: clear error; media not marked ready; staging state is recoverable; other services remain running.

### AC-02-06 — Crash during upload
- Kill API during staging write; restart and inspect session.
- Expected: offset reconciled safely; session can resume or be explicitly discarded; no phantom ready media.

### AC-02-07 — Crash between rename and DB commit
- Inject failure at boundary.
- Expected: startup reconciliation finds orphan file or record and repairs without deleting original content.

### AC-02-08 — Duplicate filename
- Upload two different files with same name.
- Expected: separate storage keys; neither overwrites the other.

### AC-02-09 — Path traversal
- Try names with `../`, absolute paths, encoded separators and symlink-like payloads.
- Expected: no write outside staging/library roots.

## Evidence
Checksum before/after, RSS graph/snapshot, staging/library listing and recovery logs.

- Date/environment: `2026-12-12`, Windows 11 x86_64, `go1.26.0`, `CGO_ENABLED=0`.
- Commands run:
  - `go test -v ./...` (exit 0)
  - `$env:MEDIAVAULT_LARGE_UPLOAD_TEST="1"; go test -v -timeout 5m -run TestAC02_02_LargeUploadMemoryBoundedness ./internal/http` (exit 0)
- Observed results:
  - `AC-02-01` (`TestAC02_01_NormalUpload`): PASS — uploaded `tests/fixtures/sample_h264_aac.mp4` (`17,989` bytes) in chunks; SHA-256 and finalized library bytes matched source; `1` `media` row created.
  - `AC-02-02` (`TestAC02_02_LargeUploadMemoryBoundedness`): PASS — Go `runtime.MemStats` `HeapAlloc` stayed bounded across all 3 sizes:
    - `500MB` (1.92s): `beforeHeap=0.52 MiB`, `peakHeapAlloc=3.27 MiB`, `afterHeap=0.74 MiB`
    - `2GB` (11.91s): `beforeHeap=0.58 MiB`, `peakHeapAlloc=3.36 MiB`, `afterHeap=0.65 MiB`
    - `5GB` (18.52s): `beforeHeap=0.64 MiB`, `peakHeapAlloc=3.38 MiB`, `afterHeap=0.98 MiB`
  - `AC-02-03` (`TestAC02_03_ResumeAfterNetworkLoss`): PASS — simulated mid-chunk TCP reset rolled back partial tail, `GET /api/v1/uploads/{id}` returned exact committed offset, resumed upload matched source SHA-256.
  - `AC-02-04` (`TestAC02_04_OffsetConflict`): PASS — wrong `Upload-Offset` returned `409` with `Upload-Offset: 4` header; file uncorrupted.
  - `AC-02-05` (`TestAC02_05_DiskFull`): PASS (via injected `DiskSpaceChecker`) — returned `507 Insufficient Storage`, refused upload before violating reserve, `0` media rows created, `/api/v1/health/live` remained `200`.
  - `AC-02-06` (`TestAC02_06_CrashDuringUpload`, `TestSequentialUploadAndReconcile`): PASS — dirty uncommitted bytes appended to `.part` safely truncated on `Reconcile()`, resumed & finalized cleanly.
  - `AC-02-07` (`TestAC02_07_CrashBetweenRenameAndDBCommit`, `TestReconcileCrashBetweenRenameAndDBCommit`): PASS — injected error after atomic rename left `media` count `0` and file intact in `library/`; startup `Reconcile()` recovered `media` + `media_variants` and marked upload `completed` (`FinalizedRecovered=1`).
  - `AC-02-08` (`TestAC02_08_DuplicateFilename`): PASS — two distinct uploads named `vacation.mp4` received distinct sharded `storage_key`s without overwriting.
  - `AC-02-09` (`TestAC02_09_PathTraversal`, `TestKeyGenerationAndPathSafety`, `TestSymlinkEscapeRejected`): Traversal payloads (`../`, `..\\`, `/etc/shadow`, `%2e%2e%2f`, `\x00`) and route traversal all rejected (`PASS`). `TestSymlinkEscapeRejected` was **SKIPPED** on Windows because creating symlinks requires elevated/Developer Mode privilege; symlink guard (`os.Lstat` + `filepath.EvalSymlinks`) must still be executed on Linux CI or Home Server before final Phase 2 gate sign-off.
- Known caveats:
  - `AC-02-02` measured Go `HeapAlloc` (not Linux `/proc/self/status` VmRSS) on Windows NTFS; Linux RSS + ext4 HDD behavior will be benchmarked on the Home Server.
  - `AC-02-05` used a mocked `DiskSpaceChecker`; real bounded filesystem/quota `ENOSPC` test should run on Linux.
  - `AC-02-09` OS symlink escape test must be run on Linux.
