# AGENTS.md — packages/schema (`@media/schema`)

**Scope:** Zod schemas, the single source for the storyboard, channel, step,
job payloads and API DTOs (TRD §2, §4.3).
Root rules apply: [../../AGENTS.md](../../AGENTS.md).

**Commands:** `npm test` · `npm run lint` · `npm run typecheck` · `npm run build`.

**Invariants:**

- No I/O, no runtime dependency other than Zod.
- Every storyboard invariant in TRD §4.3 has a contract test (TS-2).
- A breaking schema change bumps `schemaVersion`; old storyboards keep
  validating.
- Never import `apps/*` or `spikes/` (lint-enforced).
