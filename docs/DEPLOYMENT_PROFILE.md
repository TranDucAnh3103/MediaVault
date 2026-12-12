# Deployment Profile — Existing Home Server

## 1. Baseline from owner-provided snapshot

Snapshot date: 2026-11-01. Re-verify before deployment.

- OS: Ubuntu 24.04.5 LTS, x86_64.
- Host machine: Acer Aspire 5733Z, Intel Pentium P6200, 2 cores / 2 threads.
- RAM: 4 GB.
- Storage: device reported around 320 GB; actual rotational type and current free space must be checked.
- Existing host NGINX listens on TCP 80.
- Existing Wavelink backend uses host port 8080.
- MemoStack proxy is bound to `127.0.0.1:8088`; MemoStack API and MongoDB ports remain internal.
- MySQL host service uses 3306/33060.
- Tailscale is already installed.

This profile is copied from owner-provided Home Server notes; it is not a live health check. See the source details supplied in the project conversation. Verify all ports with `ss -lntup` before deployment.

## 2. Proposed MediaVault ports

| Component | Proposed bind | Notes |
|---|---|---|
| Go API | `127.0.0.1:8092` | Host loopback only; configurable (8090/8091 are occupied by `webhook-bridge`) |
| Frontend static files | Host NGINX | Reuse existing NGINX where practical |
| Internal media location | NGINX internal URI only | Never expose as a public route |
| SQLite | No TCP port | Local file only |
| FFmpeg/FFprobe | No TCP port | Child processes from Go |

Do not use 8080, 8088, 8090, or 8091. Do not publish Go API to `0.0.0.0` unless an explicitly approved topology requires it.

## 3. Reverse proxy strategy

Preferred initial topology:

```text
Client
  -> existing host NGINX :80/:443 (after TLS is configured)
      -> static React build
      -> /api/v1/* -> 127.0.0.1:8092
      -> stream authorization endpoint -> Go API
      -> internal media URI -> /srv/mediavault/library (read-only from NGINX)
```

If Cloudflare Tunnel is used, route it to the host NGINX virtual host or the approved local entry point. Avoid creating a new Cloudflare Quick Tunnel for every deployment. A stable Named Tunnel/domain is preferable for a persistent application.

## 4. Docker decision

Keep the topology simple. Build the multi-stage Docker image (`linux/amd64`) via GitHub Actions CI/CD (not natively on the P6200 server), push to GHCR with both an immutable commit/release tag (for rollback) and a tracked release tag, and run Go in one container on the Home Server with:

- `127.0.0.1:8092:8092` published on host (configurable via env/port mapping);
- a bind mount for `/srv/mediavault`;
- no privileged mode;
- a small, measured memory limit;
- a restart policy and healthcheck;
- explicit Watchtower opt-in label (`com.centurylinklabs.watchtower.enable=true`) so the existing `homeserver-watchtower` service (`WATCHTOWER_LABEL_ENABLE=true`, 300s poll interval) can automatically pull and recreate the container after CI passes.

If host NGINX needs to serve media files directly, ensure the media directory is mounted/readable by the NGINX host process with least privilege. Do not mount the Docker socket.

## 5. Existing-service protection

Before and after deployment:

1. Record `docker compose ps` for existing projects.
2. Record `ss -lntup` and host NGINX configuration.
3. Verify Wavelink and MemoStack health endpoints/smoke tests.
4. Deploy MediaVault.
5. Repeat the same checks and compare CPU/RAM/disk I/O.

If an existing service becomes unhealthy or resource usage regresses materially, stop MediaVault and investigate before enabling it again.

## 6. Storage placement & isolated 100 GiB Vault Quota

- Use a dedicated data root `/srv/mediavault` on the host, bind-mounted solely into `mediavault-api` (`read_only: true` root filesystem for the container). Confirm free space and filesystem before enabling. If staging and library are on different filesystems, atomic rename is not guaranteed; keep `staging/` and `library/` under the same filesystem.
- **Two-layer isolation to protect other Home Server apps (`Wavelink`, `MemoStack`, `NodePilot`, `9Router`, OS logs/DBs):**
  1. **Application Vault Quota (`100 GiB` default, editable in UI):** MediaVault enforces a hard storage quota across `library/`, `staging/`, and `thumbnails/` (`MEDIAVAULT_STORAGE_QUOTA_BYTES=107374182400`, persisted dynamically via SQLite `app_settings` key `storage_quota_bytes` from `PUT /api/v1/admin/storage/quota`), rejecting uploads, Google Drive imports, and remux outputs with `507 storage_quota_exceeded` before reaching the quota, alongside the physical disk safety reserve (`15%` / `10 GiB`).
  2. **Optional OS-level loop image isolation (recommended on shared root partition):** If `/srv/mediavault` shares a single root partition with the OS, optionally back `/srv/mediavault` with a dedicated fixed-size ext4 loop image or LVM logical volume (e.g. `truncate -s 110G /var/lib/mediavault-vault.img && mkfs.ext4 /var/lib/mediavault-vault.img` mounted at `/srv/mediavault`) so kernel-level space boundaries physically prevent MediaVault from touching host partitions even on unexpected writes.
