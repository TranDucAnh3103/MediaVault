#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="/srv/mediavault/backups"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/mediavault-${TS}.db"

docker exec mediavault-api /usr/local/bin/mediavault backup --out "${OUT_FILE}"

SIZE_BYTES="$(stat -c%s "${OUT_FILE}")"
echo "Backup created: ${OUT_FILE} (${SIZE_BYTES} bytes)"

# Keep only the 7 most recent backups
ls -1t "${BACKUP_DIR}"/mediavault-*.db 2>/dev/null | tail -n +8 | xargs -r rm -f --
