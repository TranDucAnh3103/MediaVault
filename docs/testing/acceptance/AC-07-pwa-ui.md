# AC-07 — PWA & UI/UX

Status: PARTIAL (Phase 5 automated unit/component suite, production build, and `unslop-anything` UI static gate PASS; live HTTPS browser/visual verification deferred to Phase 6/7)

### AC-07-01 — Installability
- Run app over HTTPS and inspect manifest/service worker.
- Expected: installable on supported browser; app name/icons/start URL/display mode correct.
- Phase 5 artifact check: `frontend/public/manifest.webmanifest`, `frontend/public/icons/icon-192.png`, `frontend/public/icons/icon-512.png`, `frontend/public/sw.js`, and `frontend/src/pwa/registerSW.ts` bundled into `frontend/dist/`. Live HTTPS install prompt test pending Phase 6/7 deployment.

### AC-07-02 — Offline App Shell
- Load app once, go offline, reopen.
- Expected: shell opens with truthful offline state; private media API errors are not masked as stale fake data.
- Phase 5 check (`src/__tests__/sw.test.ts` + `useOnlineStatus` / `StatePanel`): PASS for SW `/api/` bypass & App Shell navigation fallback; live browser offline DevTools reload pending Phase 6/7.

### AC-07-03 — No video SW cache
- Play a large video, inspect Cache Storage.
- Expected: video bytes are not cached by Service Worker.
- Phase 5 check (`src/__tests__/sw.test.ts`): PASS — `shouldBypassServiceWorker` bypasses `/api/`, `/_media_internal/`, `Range` requests, and `video/*` / `audio/*` responses.

### AC-07-04 — Poster lazy load
- Open a long library list.
- Expected: offscreen posters lazy-load; layout remains stable.
- Phase 5 check (`src/__tests__/LibraryAndA11y.test.tsx` + `MediaCard.tsx`): PASS — poster `<img loading="lazy" decoding="async" width={320} height={180}>` verified in component tests; visual scroll layout check pending live browser QA.

### AC-07-05 — Responsive and zoom
- Test viewport widths 320, 375, 768, 1024, 1440 and 1920 px plus zoom 200%.
- Expected: no horizontal overflow, clipped essential text or unusable controls.
- Phase 5 static check: fluid CSS Grid (`grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr))`), `@media (max-width: 767px)`, and `clamp()` typography tokens implemented in `frontend/src/styles/app.css` & `tokens.css`; live viewport & 200% zoom Playwright/browser screenshots pending Phase 6/7.

### AC-07-06 — Accessibility
- Keyboard-only navigation, visible focus, screen-reader labels, contrast check, reduced motion.
- Expected: key interactions usable and semantic.
- Phase 5 check (`src/__tests__/LibraryAndA11y.test.tsx` + `ConfirmDialog.tsx` + `WatchPage.tsx`): PASS for semantic landmarks, skip link, native `<dialog>` modal without redundant ARIA, non-color status badges, and editable-element hotkey guard; live browser screen-reader/axe-core & contrast audit pending Phase 6/7.

### AC-07-07 — Upload state honesty
- Slow upload and trigger network failure.
- Expected: progress reflects actual bytes; pause/retry/error are correct; no fake timer progress.
- Phase 5 check (`src/__tests__/uploader.test.ts`): PASS — sequential 8 MiB chunk uploader reports byte-accurate `uploadedBytes`/`totalBytes`, handles `409` offset mismatch, and pauses cleanly on network loss without fake timers.

### AC-07-08 — UI skill gate
- Run `unslop-anything` detect script on every changed UI file.
- Expected: JSON result reviewed; all confirmed findings fixed or documented waiver; script unavailable is BLOCKED, not PASS.
- Phase 5 check: PASS (`EXIT=0`, `filesScanned: 24`, `findings: []`).

### AC-07-09 — Player states
- Test loading, buffering, paused, unsupported, network error, missing file, ended and retry.
- Expected: no infinite spinner or ambiguous blank state.
- Phase 5 check (`src/__tests__/WatchPage.test.tsx`): PASS — verifies `should_resume` prompt without auto-seek and honest unsupported-codec state without infinite spinner; live E2E streaming with Go backend pending Phase 6/7.

## Evidence
- `cd frontend && npm test` -> `Test Files  4 passed (4)`, `Tests  8 passed (8)` (`uploader.test.ts`, `sw.test.ts`, `WatchPage.test.tsx`, `LibraryAndA11y.test.tsx`).
- `cd frontend && npm run build` (`tsc -b && vite build`) -> `built in 3.02s`, exit `0` (`dist/index.html`, `dist/assets/index--_VpidHK.css`, `dist/assets/index-DhefNlJA.js`).
- `node "C:\Users\trand\.gemini\config\skills\unslop-anything\scripts\detect.js" "f:\Build\MediaVault\frontend\src" --platform web --json` -> exit `0`, `{"version":1,"filesScanned":24,"unreadable":[],"skipped":[],"findings":[]}`.
