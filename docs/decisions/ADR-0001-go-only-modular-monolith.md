# ADR-0001 — Go-only Modular Monolith

- Status: Accepted
- Date: 2026-12-11

## Context

The application is for one owner on a low-resource home server (Pentium P6200 class, 4 GB RAM, HDD baseline) already running other services. It primarily stores metadata and serves existing media bytes; it does not need distributed compute.

## Decision

Use one Go modular monolith. Do not include Rust in MVP or split Go/Rust worker services.

## Consequences

- Lower operational and memory overhead.
- One deployment artifact and simpler debugging.
- Use bounded goroutines for jobs and controlled subprocesses for FFmpeg/FFprobe.
- If a future task proves a separate worker is needed, revisit through a new ADR with benchmark evidence.
