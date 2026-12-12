# ADR-0002 — Original-first Direct Play

- Status: Accepted
- Date: 2026-12-11

## Decision

Original media is preserved. Ordinary playback never triggers transcoding. Direct Play with HTTP Range is the default. A remux copy may be prepared offline only when stream codecs are compatible but container compatibility is the problem. Unsupported codecs require a client that supports them or a variant prepared on a stronger machine.

## Consequences

- Low CPU cost on the server.
- No automatic quality ladder or adaptive bitrate in MVP.
- Browser/device compatibility is visible to the user.
- Optional variants must be explicit and never replace the original.
