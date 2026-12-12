# AC-00 — Foundation & Hardware Verification

Status: NOT RUN

## Preconditions
- Agent environment can inspect repository and target Home Server (or user provides command outputs).

## Cases

### AC-00-01 — Verify actual storage type
1. Run `lsblk -o NAME,MODEL,ROTA,SIZE,FSTYPE,MOUNTPOINTS`.
2. Run `findmnt` for proposed media root.
3. Inspect SMART/device info if supported.
Expected: physical device and filesystem are recorded; HDD/SSD is not guessed.

### AC-00-02 — Verify available resources
1. Capture `lscpu`, `free -h`, `df -h`, `uptime`.
2. Capture current Docker/container resource use and active services.
Expected: baseline report identifies existing workloads and available headroom.

### AC-00-03 — Verify filesystem placement
1. Confirm library and staging locations.
2. Confirm they are on same filesystem if atomic rename is required.
Expected: upload finalization design is physically feasible.

### AC-00-04 — Baseline I/O
1. Use a safe read-only benchmark on a test file.
2. Record sequential read/write and I/O wait; do not benchmark against live database/media with destructive tools.
Expected: baseline recorded without disrupting existing apps.

## Evidence
Attach command outputs with secrets/IPs redacted. Do not record passwords or private tunnel URLs.
