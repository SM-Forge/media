# Project ADRs — SM-Forge-Media

Company format: Status · Context · Decision · Alternatives · Consequences. One
decision per file; a superseded ADR keeps its text. Platform decisions live in
the `platform` repo. Backlog: TRD §13.

| ADR     | File                                                 | Decision                                                                                            | Status                  |
| ------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------- |
| ADR-M1  | [0001](0001-llm-through-cli-subscriptions.md)        | LLMs through the `claude` and `codex` CLIs, behind AgentRunner                                      | Accepted                |
| ADR-M2  | [0002](0002-pull-only-worker.md)                     | Pull-only worker without database access; native on the Mac, homelab K3s later                      | Accepted                |
| ADR-M3  | [0003](0003-storyboards-are-data-scenes-are-code.md) | Storyboards are data, scenes are versioned code                                                     | Accepted                |
| ADR-M4  | [0004](0004-react-for-the-studio-web.md)             | React over Angular for the Studio web UI                                                            | Accepted                |
| ADR-M5  | [0005](0005-media-in-r2.md)                          | Media in Cloudflare R2 through presigned URLs, TTL by lifecycle rules                               | Accepted                |
| ADR-M6  | [0006](0006-job-queue-in-postgres.md)                | Job queue in Postgres with pg-boss, no Redis                                                        | Accepted                |
| ADR-M7  | [0007](0007-voice-stack.md)                          | Voice stack: Kokoro and Qwen3-TTS (directed) for library voices, the owner's clone with Chatterbox  | Accepted (V1-27, T1/T2) |
| ADR-M8  | [0008](0008-mono-repo.md)                            | Mono-repo with enforced boundaries and split triggers                                               | Accepted                |
| ADR-M9  | [0009](0009-local-first-stage.md)                    | Local-first stage on the owner's Mac                                                                | Accepted                |
| ADR-M10 | [0010](0010-storyboard-plan-before-voice.md)         | The storyboard step plans against the script; the voice sets the times                              | Proposed (V1-16)        |
| ADR-M11 | [0011](0011-launchd-worker-secrets.md)               | The launchd worker signs in as an Infisical machine identity on its own project                     | Proposed (V1-26b)       |
| ADR-M12 | [0012](0012-real-logos-simple-icons.md)              | Real project logos from Simple Icons (CC0), a curated list                                          | Accepted (V1-29c)       |
| ADR-M13 | [0013](0013-worker-self-update.md)                   | The native worker updates itself from `main`                                                        | Accepted (V12-12)       |
| ADR-M14 | [0014](0014-drawings-are-data.md)                    | An agent's drawing is data that the scene library plays                                             | Accepted (V12-27)       |
| ADR-M15 | [0015](0015-sounds-are-placed-at-the-preview.md)     | The sound effects are placed by the preview job and mixed by the final                              | Accepted (V12-31)       |
| ADR-M16 | [0016](0016-steps-depend-on-what-they-use.md)        | Steps depend on what they use, not on their place in a line                                         | Accepted (V12-54)       |
| ADR-M17 | [0017](0017-lanes.md)                                | Lanes: voice, AI and render jobs work side by side                                                  | Accepted (V12-61)       |
| ADR-M18 | [0018](0018-daily-database-backups.md)               | Daily database backups run in the Studio                                                            | Accepted (V12-90)       |
| ADR-M19 | [0019](0019-thumbnail-step-in-two-releases.md)       | The thumbnail step ships in two releases: first read, then made                                     | Accepted (V12-99)       |
| ADR-M20 | [0020](0020-platforms-behind-one-interface.md)       | Every platform behind one interface, tokens sealed, films by link or by the worker                  | Accepted (V13-1)        |
| ADR-M21 | [0021](0021-answers-from-telegram.md)                | Answers from Telegram are asked for, and checked against what was shown                             | Accepted (V13-6)        |
| ADR-M22 | [0022](0022-numbers-of-posts.md)                     | The numbers of posts: the latest whole, one row a day for a year                                    | Accepted (V13-7)        |
| ADR-M23 | [0023](0023-real-platforms.md)                       | The real platforms: what their documents say, what they do not, and what the Studio does until #374 | Accepted (V13-9)        |
| ADR-M24 | [0024](0024-autopilot-settings-and-log.md)           | The Autopilot: a mode and what the owner changed, and a log of kinds                                | Accepted (V14-1)        |
| ADR-M25 | [0025](0025-one-stop-and-one-start.md)               | One Stop for everything, and one way for the Autopilot to start                                     | Accepted (V14-2)        |
| ADR-M26 | [0026](0026-checks-that-act.md)                      | Checks that act: a broken film is blocked, a fault repaired once, a doubt asked                     | Accepted (V14-7)        |
| ADR-M27 | [0027](0027-one-yes.md)                              | One yes for a finished video, kept as what was shown                                                | Accepted (V14-6)        |
| ADR-M28 | [0028](0028-planning-the-week.md)                    | How the Autopilot gives a video its hour                                                            | Accepted (V14-5)        |
| ADR-M29 | [0029](0029-the-daily-view.md)                       | The Autopilot's daily view, and one message for each matter                                         | Accepted (V14-9)        |
| ADR-M30 | [0030](0030-autopilot-replaces-global-auto.md)       | Autopilot replaces "Global auto"                                                                    | Accepted (V14-8)        |
| ADR-M31 | [0031](0031-proof-on-linux.md)                       | A proof on Linux, with the library voice on a rented graphics chip                                  | Accepted (proof only)   |
| ADR-M32 | [0032](0032-production-on-one-machine.md)            | Production is one Linux machine, with a deployment of this repo's own                               | Accepted                |
| ADR-M33 | [0033](0033-tiktok-through-buffer.md)                | TikTok through Buffer                                                                               | Accepted (V16-1)        |
