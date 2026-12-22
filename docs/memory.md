# Project Memory — MediaVault

Durable knowledge that remains true across sessions. Deduplicate and update outdated facts in place; do NOT store task statuses, raw logs, or secrets here (use `docs/handoff.md` for current state).

- **Last Reviewed**: 2026-12-22 15:00+07:00

## Project Overview
- MediaVault quản lý và xem video, ảnh, truyện. Backend Go phục vụ dữ liệu và tiến độ qua API.

## Architecture & Repository Map
| Path | Remote / Role | Notes |
| :--- | :--- | :--- |
| `F:\Build\MediaVault` | Workspace root | Holds `AGENTS.md` and `docs/`. |

## Technology Stack
- Frontend React/TypeScript, Vite, Vitest. Backend Go và SQLite với migration nhúng.

## Conventions & User Preferences
- Ghi bằng chứng và thay đổi theo AGENTS.md. Dùng tiếng Việt cho UI đọc truyện.

## Build, Test & Deploy Commands
- Frontend: `npm run build` và `node ./node_modules/vitest/vitest.mjs run --maxWorkers=2 --testTimeout=15000`. Backend: `go test` theo package.

## Environment Requirements
- Workspace hiện tại chạy Windows với Node.js và Go.

## Known Pitfalls & Lessons Learned
- <Recurring bugs, verified fixes, things NOT to repeat.>
