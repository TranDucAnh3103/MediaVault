# AC-08 — Security

Status: NOT RUN

### AC-08-01 — Authentication boundary
- Call all private API/media routes without session.
- Expected: access denied.

### AC-08-02 — NGINX internal protection
- Request `/_media_internal/...` directly from browser.
- Expected: 404/denied; only authorized X-Accel internal redirect serves content.

### AC-08-03 — Path traversal
- Attempt encoded and unencoded traversal via upload filename, media ID and query parameters.
- Expected: no access outside configured roots.

### AC-08-04 — Cookie/CSRF
- Inspect cookie flags and test cross-origin unsafe request.
- Expected: session protected; CSRF defense matches documented same-origin strategy.

### AC-08-05 — Upload limits
- Upload too-large file, invalid content, malformed chunk and excessive concurrent session.
- Expected: bounded rejection; no memory blow-up or path write.

### AC-08-06 — Secret/log hygiene
- Trigger auth and storage errors.
- Expected: logs contain no password, cookies, auth token or secret.

### AC-08-07 — Dependency/build security
- Run dependency vulnerability/license scan used by project.
- Expected: critical vulnerabilities addressed or documented with owner-approved exception.
