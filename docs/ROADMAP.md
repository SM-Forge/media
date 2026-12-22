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

|                      |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Now**              | P0-04 (#12, T1a voice engines: Mac runs done, Linux runs and report left), then P0-05 (#13)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Next**             | V1-07 (#20) MinIO; V1-07 (#20); V1-08 (#21); V1-13 (#26); R0-05 (#8) once R0-03 (#57) is merged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Waiting on owner** | Review of guardrail PRs #56 (R0-02b) and #57 (R0-03); R0-05 follows #57. Everything else is deferred to CP-1 (#37)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Last session**     | 2026-12-22: P0-02 T5 PASS (#60). V1-02 schema package (#61). P0-03 T4 PASS (#62). V1-03 Studio skeleton: Fastify `/health` `/ready` `/metrics`, one auth hook on `/api/**`, Drizzle on Postgres 17, `compose.yaml` (Studio + Postgres + MinIO, dev-only defaults) (#63). V1-04 data model: TRD §5 tables, migrations run by `node dist/main.js migrate` (#64). V1-05 domain: FR-PL-4 mode resolution, TRD §6 state machine, retries, at 100 % coverage enforced by a Vitest threshold (#65). V1-06 job queue: pg-boss `media-jobs` (heartbeat 120 s, 2 retries, dead letter) and the worker API, bearer token in `auth.ts` |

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
