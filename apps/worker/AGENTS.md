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
- Until CP-1 the worker runs in the owner's account on trusted inputs only:
  no live web fetching.
- Never import `apps/studio` or `spikes/` (lint-enforced).
