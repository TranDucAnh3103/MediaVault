# ADR-0003 — Single Standard Thumbnail

- Status: Accepted
- Date: 2026-12-11

## Decision

Generate one poster per media item: WebP, max bounding box 640×360, no upscale, preserve aspect ratio, quality target 78. Use JPEG fallback if FFmpeg lacks WebP support. Generate asynchronously after upload/import, not on page request.

## Consequences

- Predictable disk use and low job concurrency.
- No timeline thumbnail strip in MVP.
- Poster failure is independent from media readiness.
- Quality/size distribution must be measured on a representative sample before changing the standard.
