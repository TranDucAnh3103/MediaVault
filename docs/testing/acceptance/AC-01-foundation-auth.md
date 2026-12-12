# AC-01 — Go Foundation, SQLite & Owner Authentication

Status: PASS (verified on Windows 11 go1.26.0; Linux amd64 binary cross-compiled cleanly)

### AC-01-01 — Clean startup
- Start API with valid config and empty database.
- Expected: migrations run once, readiness becomes healthy, no unexpected external service is required.

### AC-01-02 — Invalid configuration
- Start with missing/invalid storage root or DB path.
- Expected: process exits or readiness fails with actionable message; no silent fallback to a temp directory.

### AC-01-03 — SQLite runtime version
- Query runtime `sqlite_version()` from the actual Go driver.
- Expected: WAL is enabled only when runtime is at least 3.51.3 or approved backport; otherwise startup gives clear actionable error or uses an explicitly tested safe journal mode.

### AC-01-04 — Bootstrap owner
- Bootstrap first owner once.
- Attempt second bootstrap.
- Expected: second bootstrap is denied; no public registration exists.

### AC-01-05 — Session security
- Login, inspect cookie flags, logout, replay old session.
- Expected: HttpOnly; Secure under HTTPS; suitable SameSite; old session rejected.

### AC-01-06 — Login throttling
- Submit repeated invalid passwords.
- Expected: bounded rate and non-revealing error message; logs do not contain password/token.

## Evidence
Record migration version, SQLite runtime version, test output and cookie inspection with token values redacted.

- Date/environment: `2026-12-12`, Windows 11 x86_64, `go1.26.0`, `CGO_ENABLED=0`, `modernc.org/sqlite v1.64.0`.
- Commands run:
  - `go vet ./...` (exit 0)
  - `go test -v ./...` (exit 0)
  - `GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -o bin/mediavault-linux-amd64 ./cmd/mediavault` (exit 0, binary size `16,255,275` bytes, binary removed after verification)
- Observed results:
  - `AC-01-01` (`TestAC01_01_CleanStartup`): PASS — `/api/v1/health/live` -> `200`, `/api/v1/health/ready` -> `200`, migration version `1` applied idempotently.
  - `AC-01-02` (`TestAC01_02_InvalidConfiguration`, `TestLoadFromEnv_*`): PASS — missing or invalid `MEDIAVAULT_DATA_ROOT` / `MEDIAVAULT_DB_PATH` rejected with actionable error; no fallback to temp directory.
  - `AC-01-03` (`TestAC01_03_SQLiteRuntimeVersion`, `TestOpenAndMigrate`): PASS — bundled driver `SELECT sqlite_version()` returned **`3.54.1`** (`>= 3.51.3`), `PRAGMA journal_mode=WAL` verified, `SupportsSafeWAL("3.51.2")` rejected as `false`.
  - `AC-01-04` (`TestAC01_04_BootstrapOwner`, `TestCLI_BootstrapOwnerOnce`): PASS — first bootstrap succeeded (`201` API / `owner credentials created` CLI), second denied (`409` / CLI error), `/api/v1/auth/register` and `/api/v1/auth/signup` return `404`.
  - `AC-01-05` (`TestAC01_05_SessionSecurity`): PASS — redacted cookie flags: `name=mv_session HttpOnly=true Secure=true SameSite=Lax Path=/ MaxAge=604800` under `X-Forwarded-Proto: https`; logout returns `204` and old cookie replay returns `401`.
  - `AC-01-06` (`TestAC01_06_LoginThrottling`, `TestNewLogger_ScrubsSensitiveAttributes`): PASS — repeated invalid passwords hit `429`; captured JSON log buffer contained zero plaintext passwords/tokens/cookies.
- Known caveats: Runtime tests executed on Windows dev workstation; Linux container/Home Server execution will be verified during Phase 6 deployment.
