# AC-08 — Security

Status: PASS (Production Live & CI Verified 2026-12-12)

### AC-08-01 — Authentication boundary
- Call all private API/media routes without session.
- Expected: access denied.
- Result: PASS (`GET https://api-mediavault.stephen.id.vn/api/v1/media` -> `401`, `GET /api/v1/admin/storage` -> `401`; private route tests PASS in `backend/internal/http`).

### AC-08-02 — NGINX internal protection
- Request `/_media_internal/...` directly from browser.
- Expected: 404/denied; only authorized X-Accel internal redirect serves content.
- Result: PASS (`GET https://api-mediavault.stephen.id.vn/_media_internal/test.mp4` -> `404 Not Found` from Host NGINX).

### AC-08-03 — Path traversal
- Attempt encoded and unencoded traversal via upload filename, media ID and query parameters.
- Expected: no access outside configured roots.
- Result: PASS (verified across `internal/storage` & `internal/http` Linux CI `-race` tests).

### AC-08-04 — Cookie/CSRF
- Inspect cookie flags and test cross-origin unsafe request.
- Expected: session protected; CSRF defense matches documented same-origin strategy.
- Result: PASS (`OPTIONS` allowed origin `https://mediavault.stephen.id.vn` -> `204` + `Access-Control-Allow-Credentials: true`; `OPTIONS` & `POST` with `Origin: https://evil.example` -> `403 forbidden_origin`; production sets `MEDIAVAULT_COOKIE_SECURE=true`, `HttpOnly`, `SameSite=Lax`).

### AC-08-05 — Upload limits
- Upload too-large file, invalid content, malformed chunk and excessive concurrent session.
- Expected: bounded rejection; no memory blow-up or path write.
- Result: PASS (verified by `internal/upload` & `internal/http` tests + `100 GiB` Vault Quota `507 storage_quota_exceeded`).

### AC-08-06 — Secret/log hygiene
- Trigger auth and storage errors.
- Expected: logs contain no password, cookies, auth token or secret.
- Result: PASS (verified structured JSON `docker logs mediavault-api` on Home Server; no credentials or cookies logged).

### AC-08-07 — Dependency/build security
- Run dependency vulnerability/license scan used by project.
- Expected: critical vulnerabilities addressed or documented with owner-approved exception.
- Result: PASS (`npm audit --omit=dev` -> `0 vulnerabilities`; Go minimal dependencies audited in `backend/go.mod`, static binary `CGO_ENABLED=0`).
