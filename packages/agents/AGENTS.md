# AGENTS.md — packages/agents (`@media/agents`)

**Scope:** `AgentRunner` and the `claude` / `codex` CLI adapters (TRD §4.1).
This is the **only** code allowed to spawn an LLM CLI (TC-5).
Root rules apply: [../../AGENTS.md](../../AGENTS.md).

**Commands:** `npm test` · `npm run lint` · `npm run typecheck` · `npm run build`.

**Invariants:**

- No LLM API keys or SDKs (PRD C-AI).
- Never pass secrets in prompts or arguments; never log prompts at info level.
- Usage-limit patterns live in one file, tested against recorded CLI outputs.
- Tests use recorded fixtures only; CI never calls a real CLI (TS-4).
- Verify CLI flags against the installed versions (`--help`), not memory.
- Never import `apps/*` or `spikes/` (lint-enforced).
