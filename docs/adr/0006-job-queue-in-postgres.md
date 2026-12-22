# ADR-M6 (0006) — Job queue in Postgres (pg-boss), no Redis

- **Status:** Accepted (2026-12-22)
- **Requirements:** TRD §2, §4.2, §6; NFR-4

## Context

The pipeline needs a durable queue with retries, back-off and visibility
timeouts, at a volume of a few dozen jobs a day. The platform already provides
one Postgres database per service (CNPG); it offers no Redis.

## Decision

Use **pg-boss** inside the Studio's database. The worker never touches the
queue directly: the Studio claims jobs on its behalf through the worker API,
and maps heartbeats and completions onto pg-boss.

## Alternatives

- **Redis + BullMQ:** another stateful component to run and back up, for no
  gain at this volume.
- **A hand-written jobs table:** reinvents retries and locking.

## Consequences

- One stateful dependency (Postgres) for data and jobs; transactional
  enqueue with domain writes is possible.
- Throughput limits of Postgres-based queues are far above the 2 videos/day
  target.
