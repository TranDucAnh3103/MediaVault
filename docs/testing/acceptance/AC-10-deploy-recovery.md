# AC-10 — Deployment, Backup & Recovery

Status: NOT RUN

### AC-10-01 — Container isolation
- Inspect Compose ports, mounts, privileges and networks.
- Expected: no DB/worker internal port exposed; media bind mount correct; no privileged mode or Docker socket mount.

### AC-10-02 — Existing service coexistence
- Deploy alongside Wavelink and MemoStack.
- Expected: no port conflicts; existing services pass their health/smoke checks.

### AC-10-03 — Restart behavior
- Restart host/container.
- Expected: app starts without interactive login; media and DB persist; startup does not block on full scan.

### AC-10-04 — Database backup/restore
- Create consistent SQLite backup; restore into isolated test path.
- Expected: records, progress and collection relations are intact.

### AC-10-05 — Media mapping restore
- Restore DB with original media folder mounted.
- Expected: media references resolve; missing files are identified without deleting records.

### AC-10-06 — Upgrade rollback
- Deploy a test version with migration, force failure, rollback.
- Expected: app returns to previous healthy version; original media unchanged; DB restored when migration requires it.

### AC-10-07 — Low disk warning
- Simulate low free space.
- Expected: warning appears and new uploads are refused before corruption; no automatic original media deletion.

### AC-10-08 — Tunnel/Range path
- If remote tunnel enabled, test stream range and seek over it.
- Expected: remote playback behavior recorded; LAN/Tailscale remains available as fallback.
