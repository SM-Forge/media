# ADR-M9 (0009) — Local-first stage on the owner's Mac

- **Status:** Accepted (2026-12-22)
- **Requirements:** TRD §10.1, §10.2

## Context

Production needs a platform project, a service intake, DNS, Netbird policies,
R2 buckets and the homelab deployment: a lot of setup before the pipeline is
even proven. The owner's Mac (M5, 24 GB) has a GPU and enough memory for the
heavy work.

## Decision

- **Now:** everything runs on the owner's Mac. Studio, Postgres and MinIO run
  in Docker Compose; the worker runs natively for the GPU. Access is
  `localhost` only. This stage is **not** production-identical, on purpose.
- **Secrets locally:** none until CP-1 (non-secret dev defaults in the Compose
  file, for local containers only); from CP-1, Infisical env `dev` through
  `infisical run --env=dev -- …`, never a `.env` file.
- **Production** (M1 cluster for the Studio, homelab K3s for the worker) comes
  when the owner decides, usually when 24/7 auto mode is wanted.

## Alternatives

- **Production first:** weeks of platform work before the first video.
- **A production-identical local stack (k3d, Linux worker):** loses the Mac's
  GPU, which is the main reason to run locally.

## Consequences

- Runtime abstraction (`WORKER_RUNTIME`) is required from day one; CI tests
  `linux-cpu`, Phase 0 measures both.
- The production gap is measured in Phase 0 (T4, T1a on `linux-cpu`) and on
  the homelab VM itself later (PR-05).
