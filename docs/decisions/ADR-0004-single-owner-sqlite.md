# ADR-0004 — Single Owner and SQLite

- Status: Accepted
- Date: 2026-12-11

## Decision

One owner account with private sessions. Use SQLite on a local filesystem. No signup, multi-user schema requirements, MySQL, MongoDB, Redis or external queue in MVP.

## Consequences

- Much smaller resource and operations footprint.
- SQLite runtime version and WAL policy must be verified (see `DATABASE.md`).
- If future multi-user or high concurrent writes become real requirements, reconsider with an ADR and migration plan.
