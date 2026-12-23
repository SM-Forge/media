# AGENTS.md — apps/worker (`@media/worker`, image `media-worker`)

**Scope:** the pull-based worker: claim loop, per-job pipelines (TRD §7),
voice, transcription, rendering. Runs natively on macOS (`macos-gpu`) in the
local stage, and as a container (`linux-cpu`) in production.
Root rules apply: [../../AGENTS.md](../../AGENTS.md).

**Commands:** `npm test` · `npm run lint` · `npm run typecheck` · `npm run build`.

**Invariants:**

- TC-3: no inbound connections; only outgoing HTTPS to the Studio, storage
  (presigned URLs) and, after V1-26, public sources.
- TC-4: never connects to Postgres; all state goes through the Studio API
  (TRD §4.2). Holds no storage credentials.
- TC-5: LLM work only through `AgentRunner` from `@media/agents`.
- Every job runs in its own temporary working directory, deleted afterwards.
- Code paths work on both `WORKER_RUNTIME`s; CI tests `linux-cpu`.
- Until V1-26b the worker runs in the owner's account: live web access only
  as TRD §10.2 AR-2 allows (research agents: web fetch and search, no shell or
  write tool; trend sources: fetched by worker code, scored by an agent with
  no tools). Tests never fetch the live web; they use recorded fixtures.
- Never import `apps/studio` or `spikes/` (lint-enforced).
