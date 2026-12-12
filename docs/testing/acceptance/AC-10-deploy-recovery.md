# AC-10 — Deployment, Backup & Recovery

Status: PARTIAL (`AC-10-01..04` PASS Live 2026-12-12; `AC-10-05..08` Pending Live Video Media)

### AC-10-01 — Container isolation
- Inspect Compose ports, mounts, privileges and networks.
- Expected: no DB/worker internal port exposed; media bind mount correct; no privileged mode or Docker socket mount.
- Result: PASS (`docker inspect mediavault-api`: `User=1000:33`, `ReadonlyRootfs=true`, `CapDrop=[ALL]`, `SecurityOpt=[no-new-privileges:true]`, `Memory=536870912`, `Privileged=false`, `Ports={"8092/tcp":[{"HostIp":"127.0.0.1","HostPort":"8092"}]}`, bind mount `/srv/mediavault:/srv/mediavault`, `/srv/mediavault/database` `0700`, Watchtower label `com.centurylinklabs.watchtower.enable=true`).

### AC-10-02 — Existing service coexistence
- Deploy alongside Wavelink and MemoStack.
- Expected: no port conflicts; existing services pass their health/smoke checks.
- Result: PASS (`wavelink=200`, `memostack=200`, `nodepilot=200`, `nginx`/`cloudflared-homeserver`/`hscc-api`/`9router`/`webhook-bridge`/`picoclaw` all `active`, `homeserver-watchtower` healthy).

### AC-10-03 — Restart behavior
- Restart host/container.
- Expected: app starts without interactive login; media and DB persist; startup does not block on full scan.
- Result: PASS (`docker restart mediavault-api` -> healthy in ~8s, `/api/v1/health/ready` -> `200 {"disk_low":false,"status":"ready"}`, `reconciled_finalized=0`).

### AC-10-04 — Database backup/restore
- Create consistent SQLite backup; restore into isolated test path.
- Expected: records, progress and collection relations are intact.
- Result: PASS (`~/mediavault/backup-mediavault.sh` ran `mediavault backup` -> `/srv/mediavault/backups/mediavault-20261212T062417Z.db` `233,472 bytes`, read-only SQLite `PRAGMA integrity_check=ok`, `schema_migrations=4`; plus unit test `TestBackupToCreatesConsistentCopy` PASS).

### AC-10-05 — Media mapping restore
- Restore DB with original media folder mounted.
- Expected: media references resolve; missing files are identified without deleting records.
- Result: NOT RUN on production (pending owner media upload).

### AC-10-06 — Upgrade rollback
- Deploy a test version with migration, force failure, rollback.
- Expected: app returns to previous healthy version; original media unchanged; DB restored when migration requires it.
- Result: NOT RUN (GHCR publishes immutable `sha-*` tags alongside `:latest` for rollback).

### AC-10-07 — Low disk warning
- Simulate low free space.
- Expected: warning appears and new uploads are refused before corruption; no automatic original media deletion.
- Result: PARTIAL (verified via mock/integration tests including `TestAdminStorageQuotaEnforcementAndPersistence`; OS-level `ENOSPC` drill on host pending).

### AC-10-08 — Tunnel/Range path
- If remote tunnel enabled, test stream range and seek over it.
- Expected: remote playback behavior recorded; LAN/Tailscale remains available as fallback.
- Result: NOT RUN on video bytes yet (Cloudflare Named Tunnel -> NGINX route & `Range` serving in unit/integration tests verified; live video seek pending owner media upload).
