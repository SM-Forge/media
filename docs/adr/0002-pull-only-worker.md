# ADR-M2 (0002) — Pull-only worker, no database access

- **Status:** Accepted (2026-12-22)
- **Requirements:** TRD TC-3, TC-4, §4.2, §10; platform change PC-3

## Context

Voice generation, transcription and rendering need a GPU or several CPU cores
and gigabytes of memory. The M1 cluster has about 3.4 GiB for all apps, so the
heavy work cannot run next to the Studio. The worker also runs AI CLIs that
read untrusted web content, so its blast radius must stay small.

## Decision

- The worker **pulls** jobs from the Studio API (long-poll claim, heartbeat,
  complete, fail) and never accepts inbound connections.
- It never connects to Postgres and never holds storage credentials: state
  goes through the Studio API, media through presigned URLs.
- **Local stage:** native macOS on the owner's Mac (`WORKER_RUNTIME=macos-gpu`,
  MLX/Metal), as a launchd service under the dedicated user `media-worker`
  (at the end of v1, V1-26b). Until then it runs in the owner's account, with
  live web research enabled by the owner's decision of 2026-12-22 (TRD §10.2,
  AR-2).
- **Production stage:** a container (`linux-cpu`) in the owner's homelab K3s,
  deployed by the other org's process from the public image
  `ghcr.io/sm-forge/media-worker`, pinned by digest in that org's private
  repo. No fork of the source.

## Alternatives

- **Worker in the M1 cluster:** no memory budget for rendering.
- **Push model (Studio calls the worker):** needs an inbound port on the Mac
  or the homelab and a route back through Netbird; more attack surface.
- **Worker with direct DB access:** simpler, but couples the schema to two
  deployments and widens the worker's privileges.

## Consequences

- Jobs are idempotent on `(stepId, stepVersion)` and re-queued on missing
  heartbeats, so a restart loses no work (NFR-4).
- The worker image is built by SM-Forge CI but deployed elsewhere; the
  platform needs an ADR for that (PC-3, at the production stage).
- Both runtimes must stay supported; CI tests `linux-cpu`.
