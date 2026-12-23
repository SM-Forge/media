# AGENTS.md — packages/scenes (`@media/scenes`)

**Scope:** the Remotion scene library (global scope, code), and channel-scoped
scenes in `channels/<channel-slug>/` (TRD §3, §4.4).
Root rules apply: [../../AGENTS.md](../../AGENTS.md).

**Commands:** `npm test` · `npm run lint` · `npm run typecheck` · `npm run build`.

**Invariants:**

- Every scene exports `{key, version, propsSchema, component, minMs, maxMs,
description}`; scenes are versioned (`key@version`) and a published version
  never changes (PRD FR-LIB-4).
- Colours and fonts come from the brand-kit context; never hardcode them.
- Contract tests for every scene, snapshot tests at fixed frames (TS-2, TS-3).
  Updating a snapshot needs an explanation in the PR.
- No personal data, no third-party footage; be inspired by references, never
  copy them.
- Never import `apps/*` or `spikes/` (lint-enforced).
