# ROADMAP — SM-Forge-Media

```yaml
doc: ROADMAP
audience: AI agents (Claude Code, Codex). Human summary: SPEC.md
version: 0.2
date: 2026-12-22
repo: SM-Forge/media (local clone: M1-DevOps/media)
tasks: GitHub Issues in SM-Forge/media, one issue per task, IDs in titles ([R0-01] …)
board: GitHub Project "SM-Forge Media" (org SM-Forge)
```

**The source of truth for tasks is GitHub Issues**, with their milestones,
labels and dependencies, shown on the Project board. This file holds only the
rules, the handover block and the checkpoints. Never copy task details here;
they would drift.

## Rules for agents

- **One task = one issue = one branch `task/<ID>-<slug>` = one PR** titled
  `[<ID>] …` with `Closes #<issue>`.
- Start only a task listed under **Now**, or one the owner names. Never start a
  task whose dependencies (in the issue body and the "blocked by" links) are
  still open.
- **Merge policy (CP-0, 2026-12-22):** an agent merges its own PR once CI is
  green and every "Done when" box is ticked. **Exception:** a PR that changes
  guardrails (`.github/workflows/`, AGENTS.md rules, `.claude/settings.json`,
  `CODEOWNERS`, branch protection) is merged only after the owner reviews it;
  label it `owner-action` and continue with other work.
- Issues labelled `owner-action` wait for the owner. Never do them yourself;
  never ask for their inputs earlier than the issue's checkpoint.
- **Deferring owner input is a design rule:** if a task seems to need the owner
  before CP-1, use a stand-in (MinIO for R2, dev defaults for local secrets,
  stock voices, the sandbox channel, offline fixtures) and say so in the PR.
- If a task is bigger than one PR, split the issue first (`V1-06a`, `V1-06b`).
- Bugs introduced by agents become issues labelled `ai-regression`. A lesson
  that should change agent behaviour becomes a rule in AGENTS.md.
- **At the end of every session**, update the handover block below.

## Handover block

|                      |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Now**              | V1-13 (#26) scene library                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Next**             | V1-14 … V1-22, V1-24; R0-05 (#8) once R0-03 (#57) is merged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Waiting on owner** | Review of guardrail PRs #56 (R0-02b) and #57 (R0-03); R0-05 follows #57. Everything else is deferred to CP-1 (#37)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Last session**     | 2026-12-22: P0-02 T5 PASS (#60), V1-02 schema (#61), P0-03 T4 PASS (#62), V1-03 Studio skeleton + Compose (#63), V1-04 data model (#64), V1-05 domain at 100 % coverage (#65), V1-06 pg-boss queue + worker API (#66). V1-07 storage on MinIO (#67). P0-04 T1a PASS: Kokoro ~5 s per 60 s of audio on the Mac, ~18 s on `linux-cpu`; Chatterbox 3–5 min on the Mac, 7 min on CPU; OpenVoice not measurable (`docs/phase0/T1a.md`, #68). V1-08 AgentRunner: Claude and Codex adapters, fallback order, usage-limit patterns, tests on recorded CLI outputs (#69). P0-05: Phase 0 report (all gates PASS, `docs/phase0/README.md`), draft ADR-M7 (Kokoro + Chatterbox), NFR-2/3 values (#70). V1-09 worker skeleton: claim loop, heartbeats, private workdir, `apps/worker/Dockerfile`; no-op smoke job end to end on both runtimes (`node dist/main.js smoke`) (#74). V1-10 web skeleton: React + TanStack channel and video lists, served by the Studio from `dist/web` (#75). V1-11 channels: CRUD pages, logo upload, `.tar.gz` export/import (export → delete → import is identical, ids included), `sandbox` channel (`node dist/main.js sandbox`, Compose service) (#76). V1-12 libraries: resolution (channel overrides global, pinned versions) and the commercial-licence rule in `src/domain`, library API and page, `library` asset kind |

## Owner checkpoints (all human input is grouped here)

| Checkpoint   | When                                                      | What the owner does                                                                                                                                                                             |
| ------------ | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **CP-0**     | Done 2026-12-22 (#7)                                      | Approve the start of implementation, branch protection (R0-05), and the PR merge policy                                                                                                         |
| **CP-1**     | End of M3, once the pipeline works on the sandbox channel | One session of about 1–2 h: macOS user `media-worker` and CLI logins; voice samples; R2 account and bucket; Infisical project and secrets; Telegram bot; first channel name and brand direction |
| V1-27, V1-25 | Right after CP-1                                          | Listening tests; review of the first 5 videos                                                                                                                                                   |
| M4 / M5      | Later                                                     | Avatar look; production deployment, if and when the owner decides                                                                                                                               |

Phase 0 has **no blocking owner step**. Objective gates (timings, validity)
are checked automatically, and the report is posted on its issue for the owner
to read whenever they like. A failed gate turns it into an `owner-action`.

## Milestones

| Milestone          | Scope                                                                                 | Ends with                  |
| ------------------ | ------------------------------------------------------------------------------------- | -------------------------- |
| M0 Repo foundation | Docs in the repo, mono-repo skeleton, CI, Sonar, naming, protection                   | CP-0 + R0-05               |
| M1 Phase 0         | Automated feasibility tests in `spikes/`                                              | Report (non-blocking)      |
| M2 v1 foundations  | Schema, Studio, queue, storage (MinIO), agents, worker, web                           | —                          |
| M3 v1 pipeline     | The full pipeline on the sandbox channel, then CP-1, then the switch to real services | The first 5 videos (V1-25) |
| M4 v1.1            | Trends, avatar, several channels                                                      | —                          |
| M5 Production      | Deployment; only when the owner decides                                               | —                          |
