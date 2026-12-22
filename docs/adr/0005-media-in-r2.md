# ADR-M5 (0005) — Media in Cloudflare R2, presigned URLs only

- **Status:** Accepted (2026-12-22)
- **Requirements:** PRD C-PRIV, C-STORE; TRD TC-6, §9

## Context

Videos, voice takes, frames and publish packs are large, personal and
short-lived. Repos are public, the platform has no backups, and the Studio has
a 384Mi memory limit.

## Decision

- Media lives in private Cloudflare R2 buckets (free tier, 10 GB): one per
  environment (`media-dev` locally after CP-1, then `media-staging`,
  `media-prod`). MinIO stands in for R2 locally until CP-1 (same S3 API).
- Access is only through **presigned URLs** (≤ 15 min, never logged). Only the
  Studio holds bucket credentials; the worker and the browser get URLs.
- **TTL by prefix:** `keep/` (owner deletes), `ttl-14d/`, `ttl-60d/`. R2
  lifecycle rules delete expired objects; a daily Studio job deletes the
  matching `asset` rows.
- The Studio tracks the total bytes and alerts at 8 GB.
- Never in Git, never on a cluster volume. The **channel export** archive is
  the backup.

## Alternatives

- **A cluster PVC:** no backups, eats the scarce cluster disk, and the Studio
  would proxy bytes.
- **Paid object storage:** unnecessary at 3–4 GB steady state.

## Consequences

- The Studio stays stateless and small (TC-6).
- Losing R2 loses only short-lived media; channel exports restore the rest.
- Bucket CORS must allow the Studio origins for browser uploads and playback.
