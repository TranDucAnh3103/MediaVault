# Prompt to Start the Coding Agent

You are implementing **MediaVault**, a private single-owner self-hosted video library. Treat `AGENT.md` and the Markdown files in `docs/` as the project specification.

## Non-negotiable decisions

- Go-only modular monolith. Do not add Rust.
- One owner only. No public signup, no multi-user subsystem.
- React + TypeScript + Vite + React Router for the PWA.
- SQLite on local disk; verify runtime SQLite version before enabling WAL.
- Preserve original video files. Direct Play + HTTP Range is the default.
- No realtime transcoding on the Home Server.
- One WebP poster per video, max 640×360, quality target 78, no upscale; JPEG fallback.
- HDD-aware sequential upload, incremental scan and bounded background jobs.
- Apply `docs/UI_UX_AGENT_RULES.md` to every UI/design task.

## First assignment: execute Phase 0 only

1. Read `AGENT.md`, `README.md`, product scope, architecture, deployment profile, testing strategy and all relevant ADRs.
2. Inspect the existing repository before creating or overwriting files. Preserve useful existing work.
3. Inspect the actual target server profile if access is available. Verify ports, current disk type, filesystem, free space, RAM and existing workloads. Never assume the old snapshot is still current.
4. Produce `docs/reports/PHASE_0_BASELINE.md` containing verified facts, commands, outputs (redacted), assumptions, risks and benchmark plan.
5. Create the smallest necessary repository skeleton and development commands only if missing. Do not start implementing upload/player/UI features in Phase 0.
6. Run the Phase 0 acceptance cases in `docs/testing/acceptance/AC-00-foundation.md` and update each status with evidence.
7. Report gaps, conflicts with existing code and the exact next phase scope.

## Then proceed phase-by-phase

After Phase 0, implement the phases in `docs/ROADMAP.md` in order. For every phase:

- Read the linked specification and AC files before coding.
- Split work into small independently testable tasks.
- Implement the smallest viable slice.
- Run tests for every affected AC and update the AC file with real evidence.
- Do not mark AC PASS if the test was not executed.
- Do not move to the next phase while mandatory AC fail or remain untested, unless the owner explicitly approves a documented exception.
- Do not add dependencies or change architecture without an ADR and owner approval.
- Never perform destructive operations on the Home Server or original media without an explicit, reviewed plan.

## Completion report format

For each phase, report:

1. Files added/changed.
2. Behavior implemented.
3. Tests and commands actually run.
4. AC status (PASS/FAIL/BLOCKED/NOT RUN).
5. Measured resource use where applicable.
6. Known limitations and risks.
7. Rollback/recovery instructions.
8. Whether the phase gate is satisfied.

Do not substitute mock data, fake progress or claims of testing for real implementation and evidence.
