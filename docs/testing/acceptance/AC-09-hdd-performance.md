# AC-09 — HDD/CPU/RAM Performance

Status: PARTIAL (Idle Baseline Recorded 2026-12-12; Playback Load Cases Pending Owner Media)

## Environment record required

- CPU: Linux `x86_64` on Home Server `homeserver310306` (`Intel Pentium P6200` 2c/2t, `GOAMD64=v1`), Kernel `6.8.0-155-generic`.
- RAM total/available/swap: `3591 MiB` total / `2642 MiB` available (`948 MiB` used) / `4614 MiB` Swap (`0 MiB` used).
- Physical device model/type (`ROTA`, SMART) and filesystem: `/dev/sda` (`298.1G`, `ROTA=1` HDD), `SMART overall-health self-assessment test result: PASSED`, LVM root `ext4` `291G` (`16G` used, `263G` free, `6%`).
- Existing server services and their baseline resource use (measured alongside `mediavault-api`):
  - `wavelink-backend`: `0.00% CPU`, `70.79MiB / 200MiB`
  - `memostack-api`: `0.11% CPU`, `106.9MiB / 220MiB`
  - `memostack-db` (`mongo:4.4`): `0.96% CPU`, `167.8MiB / 256MiB`
  - `homeserver-watchtower`: `0.00% CPU`, `19.08MiB / 48MiB`
- Client/browser and connection route: Cloudflare Named Tunnel (`homeserver-main`) -> Host NGINX -> `127.0.0.1:8092`.
- Test media sizes, codecs, bitrate and duration: pending owner first bootstrap & media upload in production.

## Cases

### AC-09-01 — Idle footprint
- Start app with no media jobs.
- Expected: memory/CPU baseline recorded; no unnecessary database or queue service started.
- Result: PASS — `mediavault-api` idle footprint: **`0.32% CPU`**, **`4.359MiB / 512MiB` (`0.85%`)**, `8` PIDs; embedded SQLite `3.54.1` WAL + in-process job queue only.

### AC-09-02 — Playback without jobs
- Status: NOT RUN (pending owner media upload after bootstrap).

### AC-09-03 — Playback during thumbnail job
- Status: NOT RUN (pending owner media upload after bootstrap).

### AC-09-04 — Playback during scan
- Status: NOT RUN (pending owner media upload after bootstrap).

### AC-09-05 — Upload while playback
- Status: NOT RUN (pending owner media upload after bootstrap).

### AC-09-06 — Cold and warm cache
- Status: NOT RUN (pending owner media upload after bootstrap).

### AC-09-07 — Large library listing
- Status: NOT RUN on production (verified paginated SQLite queries in `internal/media`).

### AC-09-08 — No hidden transcode
- Status: NOT RUN on live playback (`internal/playback` enforces Direct Play / optional stream-copy remux only).
