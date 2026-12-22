# ADR-M1 (0001) — LLMs through the CLIs on subscriptions, behind AgentRunner

- **Status:** Accepted (2026-12-22)
- **Requirements:** PRD C-AI, C-BUD; TRD TC-5, §4.1

## Context

The studio needs LLM work at every step (research, script, storyboard, post
texts, STYLE.md). The budget is $20/month for the whole project (C-BUD), and
the owner already pays for Claude Pro and ChatGPT Plus. API usage is billed per
token on top of that.

## Decision

- All LLM work runs through the `claude` CLI (headless `-p`) and the `codex`
  CLI (`exec`), logged in with the owner's subscriptions. No API keys, no SDKs.
- Only `AgentRunner` (`packages/agents`) spawns a CLI (TC-5). It validates
  the output against a Zod schema, detects usage limits from the CLI output,
  and falls back along a per-channel order (`claude-cli`, then `codex-cli`).
  When every agent is limited, the job pauses until the earliest reset.
- `AgentId` reserves `"claude-api"` for v2, so a paid backend is one more
  adapter, not a rewrite.

## Alternatives

- **Anthropic/OpenAI APIs:** best control and no usage windows, but a running
  cost that breaks C-BUD at 2 videos/day.
- **Local LLMs:** free, but too weak for research and storyboard quality on
  this hardware (QR-4: quality wins).

## Consequences

- Throughput is bounded by subscription windows; Phase 0 (T5) measures it.
- Output parsing depends on CLI versions: usage-limit patterns live in one
  file with recorded fixtures (TS-4), and CLI flags are checked against
  `--help`, not memory.
- ⏳ **Open:** whether subscription terms allow commercial use. If the product
  is sold, assume API keys are needed and add the `claude-api` adapter under a
  new ADR.
