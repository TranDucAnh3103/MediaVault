# Decision Log — MediaVault

Append-only Architecture & Process Decision Records (`D-NNN`). Never delete old decisions: when replaced, update its `Status` to `Superseded by D-XXX` and add the new entry.

## D-001 — Initialize Persistent Project Memory & Session Continuity
- **Date**: 2026-12-22 15:00+07:00
- **Status**: `Accepted`
- **Context**: Sessions need reliable continuity across models, agents, and context compactions without relying on chat history.
- **Decision**: Maintain `docs/handoff.md` (snapshot), `docs/memory.md` (durable knowledge), `docs/decisions.md` (ADRs), and `docs/sessions/` (archives), wired via a managed section in `AGENTS.md`.
- **Rationale**: Lightweight, portable, git-friendly, human-readable Markdown with stdlib helper support.
- **Alternatives**: Relying on chat transcripts (too noisy, token-heavy, model-bound) or proprietary agent memory (non-portable).
- **Trade-offs**: Requires concise checkpoint discipline after meaningful changes.
- **Related**: `AGENTS.md`, `docs/handoff.md`, `docs/memory.md`, `docs/sessions/`

## D-002 — Một dòng lịch sử hiện hành cho mỗi truyện
- **Date**: 2026-12-22
- **Status**: Accepted
- **Context**: Luồng ghi lịch sử theo phiên có thể lưu nhiều dòng cho một truyện.
- **Decision**: Đánh dấu các dòng cũ bị thay thế, áp dụng chỉ mục unique có điều kiện cho dòng hiện hành và upsert theo mã truyện.
- **Rationale**: Lịch sử phân trang chính xác và cập nhật một dòng khi đọc tiếp. Dữ liệu lịch sử gốc vẫn được lưu.
- **Alternatives**: Gộp riêng khi render danh sách.
- **Trade-offs**: Cần áp dụng migration 0009 trước khi phục vụ các yêu cầu bằng backend mới.
- **Related**: Migration 0009 và playback service.
