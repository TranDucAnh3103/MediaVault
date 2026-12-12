# ADR-0005 — Sequential Resumable Upload

- Status: Accepted
- Date: 2026-12-11

## Decision

Implement resumable upload with sequential append chunks to a single staging file. Do not accept out-of-order writes in MVP. Start with 8 MiB chunk target and one large active upload; adjust only after measuring client/network/HDD behavior.

## Consequences

- Simple, mostly sequential HDD writes.
- Easy resume from a single current offset.
- A client must resume from server-reported offset.
- Chunk size and fsync policy remain benchmark parameters, not immutable truths.
