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

Where the project stands, in a few lines. What each task did is in its PR and
in the git history; keep it out of here.

- **Now:** M0 to M2 are closed. M3 and M4 are built; one issue is open in each
  (the first real channel #37, the presenter's look #44). In M6 the new Studio
  (#124), the quality pass (#134), the plan that makes videos faster, the
  Studio on a phone and the thumbnail step (#351) are built. In M7, posting and
  statistics (#364), everything up to the real platforms (#373) is built and
  tested against simulated or fake ones. Nothing has been posted for real, and
  without the app keys no platform is called.
- **Next, in the owner's order (2026-12-27):** the real connection test with
  the owner (#374, steps in [CONNECT-PLATFORMS.md](CONNECT-PLATFORMS.md)); a
  talk about production; full auto; learning from the statistics; promo videos
  for apps. Each one needs the owner's go before it starts.
- **TikTok through Buffer (V16, #465):** connecting, posting, numbers and pages
  are built (#466 to #470) and tested against a stand-in for Buffer. The switch
  is off by default. Next is #471, with the owner: switch it on, paste a key,
  and check the first real post.
- **The Studio whole at every size (V17, #481):** the audit of 2026-12-31 found
  54 layout faults, and the owner said yes to repairing all of them. First the
  safety net: the browser check (#482) and the design rules (#483). Then the
  repairs, in three releases. Tablet repairs wait for the owner's yes on a
  clickable prototype.
- **Parked by the owner:** CTA products (#125), Instagram trial reels, a login
  for the Studio.
- **Production** runs on the homelab since 2026-12-29 ([DEPLOY.md](DEPLOY.md));
  the Mac's Studio is off.
- **Waiting on the owner:** the connection test (#374), one night of the Studio
  working alone, the first real channel (#37), the presenter's look (#44), the
  final yes on the new Studio (#124).

- **V15, topic discovery and library:** built and merged (#437 to #447, #454);
  V15-12, its end-to-end verification (#448), is in review. Not deployed by
  this task. Settings, rollout and rollback: [TOPICS.md](TOPICS.md). Deploying
  it needs the owner's yes.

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

| Milestone          | Scope                                                                                                                                | Ends with                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| M0 Repo foundation | Docs in the repo, mono-repo skeleton, CI, Sonar, naming, protection                                                                  | CP-0 + R0-05               |
| M1 Phase 0         | Automated feasibility tests in `spikes/`                                                                                             | Report (non-blocking)      |
| M2 v1 foundations  | Schema, Studio, queue, storage (MinIO), agents, worker, web                                                                          | —                          |
| M3 v1 pipeline     | The full pipeline on the sandbox channel, then CP-1, then the switch to real services                                                | The first 5 videos (V1-25) |
| M4 v1.1            | Trends, avatar, several channels                                                                                                     | —                          |
| M5 Production      | Deployment; only when the owner decides                                                                                              | —                          |
| M6 v1.2            | The new Studio UI and its features (PRD v1.2, #124), CTA products (#125), the quality pass (#134); before M5 by the owner's decision | —                          |
| M7 v1.3            | Posting to Instagram, Facebook and YouTube, and statistics (#364); before M5 by the owner's decision                                 | #374                       |
