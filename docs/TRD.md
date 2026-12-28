# TRD — SM-Forge-Media

```yaml
doc: TRD
audience: AI agents (Claude Code, Codex). Human summary: SPEC.md
version: 0.2
date: 2026-12-22
companion: PRD.md       # requirement IDs FR-*, QR-*, C-* are defined there
status: APPROVED at CP-0 (2026-12-22). ⏳ PHASE0 items wait for the Phase 0 results (§12)
```

The PRD §0 conventions apply here: RFC 2119 keywords, requirement IDs,
⏳ PHASE0, ❓ OWNER, and "stop on conflict".

## 1. Hard technical constraints

Breaking one of these needs an ADR.

| ID   | Constraint                                                                                                                                                                                                                |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TC-1 | Platform rules apply in full: `platform/plugins/platform-ops/skills/platform-ops/references/rulebook/rules.md` and `naming.md`. Platform changes go through the `platform-ops` skill and its intake.                      |
| TC-2 | Repos are public (ADR 0013). MUST NOT commit secrets, IP addresses, e-mail addresses, `.env` files, voice samples, scripts, renders or brand kits.                                                                        |
| TC-3 | The worker MUST NOT accept inbound connections. It only makes outgoing HTTPS calls to the Studio, R2 and public sources.                                                                                                  |
| TC-4 | The worker MUST NOT connect to Postgres. All its state goes through the Studio API (§4.2).                                                                                                                                |
| TC-5 | LLM calls MUST go through `AgentRunner` (§4.1). No other code spawns `claude` or `codex`, or calls an LLM.                                                                                                                |
| TC-6 | The Studio MUST stay within 256Mi request / 384Mi limit. Any rendering, transcoding or model inference in the Studio is forbidden. The Studio MUST NOT proxy media bytes; all media moves through presigned R2 URLs (§9). |
| TC-7 | Dependencies: only the stack in §2, plus the transitive dependencies of those packages. A new direct dependency needs a justification in its PR, and an ADR if it is runtime-significant.                                 |
| TC-8 | Voice, TTS and lip-sync models MUST have licences that allow commercial use. **Excluded:** XTTS-v2 (CPML) and F5-TTS weights (CC-BY-NC).                                                                                  |
| TC-9 | Video work never needs paid APIs in v1 (PRD C-BUD).                                                                                                                                                                       |

## 2. Stack (approved list)

Pin exact versions in the lockfile. Renovate bumps them.

| Area           | Choice                                                                                                                                                                                                                                                                                                                                                                                           | Notes                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Runtime        | Node 22, TypeScript strict, ESM                                                                                                                                                                                                                                                                                                                                                                  | Same tooling as `template-service-typescript` (ESLint, Prettier, Vitest)                                                |
| Monorepo       | npm workspaces                                                                                                                                                                                                                                                                                                                                                                                   | Turborepo only when CI exceeds 10 min (ADR-M8)                                                                          |
| Local runtime  | Docker Compose (Studio, Postgres, MinIO); launchd (native worker)                                                                                                                                                                                                                                                                                                                                | Local stage, §10.1. MinIO is a **development stand-in** for R2 (same S3 API) until CP-1; it is never used in production |
| Studio API     | Fastify                                                                                                                                                                                                                                                                                                                                                                                          | Serves the API and the built web assets from one container                                                              |
| Studio web     | React, Vite, TanStack Router, TanStack Query                                                                                                                                                                                                                                                                                                                                                     | React is required by `@remotion/player` (ADR-M4)                                                                        |
| Schemas        | Zod                                                                                                                                                                                                                                                                                                                                                                                              | Single source for the storyboard, scene props, API payloads and job payloads                                            |
| Database       | Postgres 17 (platform CNPG), Drizzle ORM + drizzle-kit migrations                                                                                                                                                                                                                                                                                                                                | Migrations run as a chart migration job                                                                                 |
| Queue          | pg-boss, inside the Studio's database                                                                                                                                                                                                                                                                                                                                                            |                                                                                                                         |
| Object storage | Cloudflare R2 (free tier: 10 GB) through its S3-compatible API: `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`                                                                                                                                                                                                                                                                           | Only the Studio holds R2 credentials. Clients get presigned URLs (§9)                                                   |
| Video          | Remotion (`remotion`, `@remotion/player`, `@remotion/renderer`), FFmpeg                                                                                                                                                                                                                                                                                                                          | Remotion licence: free for individuals and companies of up to 3 people. Re-check before selling                         |
| Transcription  | whisper.cpp (Metal on `macos-gpu`, CPU on `linux-cpu`)                                                                                                                                                                                                                                                                                                                                           | Word timestamps, on the worker                                                                                          |
| Lip-sync       | Rhubarb Lip Sync 1.14.0 (MIT), built from pinned source (`apps/worker/rhubarb/build.sh`; the release binaries are x86_64 only)                                                                                                                                                                                                                                                                   | v1.1 (V11-02b); [T3](phase0/T3.md)                                                                                      |
| Fonts          | Fontsource packages (OFL-1.1), bundled at build time, never fetched at render: Inter and JetBrains Mono (V1-13), Instrument Serif italic for the headline captions' accent (V11-02g)                                                                                                                                                                                                             | Same files in the Studio preview and the worker render                                                                  |
| Logos          | `simple-icons` (CC0-1.0): real project logos as SVG data, a curated list in `packages/scenes`                                                                                                                                                                                                                                                                                                    | V1-29c; [ADR-M12](adr/0012-real-logos-simple-icons.md)                                                                  |
| Voice          | Kokoro-82M (Apache-2.0) for library voices on every runtime; Qwen3-TTS 1.7B CustomVoice (Apache-2.0) through `mlx-audio` (MIT) for the directed library voice, `macos-gpu` only (V12-21); Chatterbox (MIT) for the owner's clone, `macos-gpu` only: EN by voice conversion of a Kokoro take, FR by the Multilingual model with a respelling lexicon (T1/T2). OpenVoice v2 dropped (Phase 0, T1a) | [ADR-M7](adr/0007-voice-stack.md), final after T1/T2 (V1-27)                                                            |
| Audio          | FFmpeg filters (`afftdn` or a model-based denoiser chosen in Phase 0, `equalizer`, `silenceremove`, `loudnorm`)                                                                                                                                                                                                                                                                                  |                                                                                                                         |
| Sound effects  | CLAP (`laion/clap-htsat-unfused`, Apache-2.0) through `transformers` and `torch`, both already in the voice projects, in its own uv project (V12-31); numpy for the cuts                                                                                                                                                                                                                         |
| Agents         | `claude` CLI (headless `-p`), `codex` CLI (`exec`)                                                                                                                                                                                                                                                                                                                                               | Verify flags against the installed versions (`--help`); do not rely on memory                                           |
| Notifications  | Telegram Bot API over HTTPS                                                                                                                                                                                                                                                                                                                                                                      | No SDK; use `fetch`                                                                                                     |

## 3. Components and repo layout

```text
media/                         # mono-repo SM-Forge/media (ADR-M8)
├─ apps/studio/                # → container, deployed by the platform (service "media-studio")
│   ├─ src/api/                # Fastify routes; src/api/auth.ts = the single auth hook (§11)
│   ├─ src/web/                # React app
│   └─ src/domain/             # pipeline state machine, mode resolution, TTL sweeper
├─ apps/worker/                # native macOS (local, launchd plist in launchd/) AND container image (production), §10
├─ packages/schema/            # Zod: Storyboard, Channel, Step, Job payloads, API DTOs
├─ packages/scenes/            # Remotion scene library (global scope, code)
├─ packages/agents/            # AgentRunner + ClaudeCliRunner + CodexCliRunner
├─ spikes/                     # Phase 0 only; never imported by apps/ or packages/
└─ docs/                       # SPEC, PRD, TRD, ROADMAP, adr/
```

Rules (enforced in CI with ESLint `no-restricted-imports`, so a violation fails the build):

- `packages/*` MUST NOT import from `apps/*`.
- `apps/worker` MUST NOT import Studio code; it shares only `packages/*`.
- Channel-scoped **scenes** are code too. They live in `packages/scenes/channels/<channel-slug>/`
  and must not contain personal data. Every other channel-scoped item kind is
  data (database + R2).
- Every app and package has its own `AGENTS.md` (scope, local commands,
  invariants). An agent works inside one folder per task, unless the task says
  otherwise.
- Tags are per service: `media-studio/vX.Y.Z`, `media-worker/vX.Y.Z` (platform `naming.md`; names in §10.4).

## 4. Interfaces

### 4.1 AgentRunner (`packages/agents`)

```ts
export type AgentId = "claude-cli" | "codex-cli"; // "claude-api" reserved for v2
export interface AgentTask<T> {
  kind: string; // e.g. "script", "storyboard"
  prompt: string;
  cwd: string; // isolated temp workdir per job
  readOnlyPaths?: string[]; // e.g. app repo for promos (FR-TP-3)
  outputSchema: z.ZodType<T>; // output MUST validate or the run fails
  timeoutMs: number;
  choices?: Partial<Record<AgentId, AgentChoice>>; // the model and the effort of each agent
  onAgent?: (agent: AgentId, after?: AgentId) => void; // who starts, and whom it takes over from
  onActivity?: (activity: AgentActivity) => void; // searching, reading, writing, checking
}
export type AgentResult<T> =
  | { ok: true; output: T; agent: AgentId; durationMs: number }
  | { ok: false; reason: "usage_limit"; agent: AgentId; resetsAt?: string }
  | {
      ok: false;
      reason: "invalid_output" | "timeout" | "error";
      agent: AgentId;
      detail: string;
    };
export interface AgentRunner {
  id: AgentId;
  run<T>(task: AgentTask<T>): Promise<AgentResult<T>>;
}
```

- **Fallback order:** a per-channel setting, `["claude-cli", "codex-cli"]` by
  default. When one agent returns `usage_limit`, try the next. When all are
  limited, the job goes to `paused_usage_limit` until the earliest `resetsAt`
  (FR-NT-1).
- **Model and effort** (V12-37, PRD FR-PL-11): `agent-choices.ts` in the schema
  holds the kinds of work, the models offered and the recommended choice of each
  (`DEFAULT_AGENT_CHOICES`). `settings.agents` stores only what the owner
  changed. The Studio adds the choices to every job it hands out (`agents` in
  the claim), `runAgent` picks the one of the run's kind, and both CLIs take it
  as `--model` and `--effort`. The worker logs both with each run. Only models
  the subscriptions include are offered (2026-12-26: Claude's Fable needs paid
  credits). The recommended choices are not compared on real videos yet
  (#134: the next ones made are the comparison).
- Before a video (V14-3), `GET /api/ai-limits` gives percentages, read and
  reset times (Unix milliseconds), estimated costs, the weekly share and any
  queue pause. The native worker sends each CLI's readings independently on
  its next claim. Codex's `account/rateLimits/read` runs on request at most
  once in three minutes (`x-read-ai-limits`). Its figures expire after two
  intervals. Claude's last valid `rate_limit_event.unifiedWindows` comes
  from each run, even a failed one. It lasts 30 minutes so a planner can use
  recent work throughout the probe cooldown. Either reset invalidates that
  CLI's reading immediately. Unknown figures prevent automatic starts only.
  The Studio keeps two weeks of readings in `ai_usage` to measure videos.
- Only a planner about to start a video can call `planningBudget` to request
  a missing Claude reading. This is the one reading that costs a little.
  An idle claim can carry `x-probe-claude` for one short Haiku run with one
  word and no tools, outside job statistics. The Studio reserves at most one
  per 30 minutes in `ai_probe`. A known exhausted window prevents the probe.
  A page or GET never requests one.
- Usage-limit detection uses the CLI's own error output. When Claude stops at a
  limit, the last rejected `rate_limit_event` supplies the reset in epoch seconds.
  Without a usable event, the adapter reads the error text. Claude may give a
  clock time or a date and time for a weekly limit, with an optional time zone.
  With no zone, the time is local to the worker. Keep the text patterns in one
  file and test them against recorded or reconstructed CLI outputs.
- **What an agent does** comes from the CLI's own stream of events
  (`claude --output-format stream-json`, `codex exec --json`). Codex names a
  page once it has it and does not say when it writes. After 20 s without news
  the phase goes back to `working`, so an old page is not shown as current.
- The runner MUST NOT pass secrets in prompts or arguments, and MUST NOT log
  prompts at info level.

### 4.2 Worker ↔ Studio API (pull-based)

Authentication: `Authorization: Bearer <WORKER_TOKEN>`, with the token at
`infisical:/media/prod/media-studio#WORKER_TOKEN`.

| Method & path                         | Purpose                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/worker/jobs/claim`         | Body `{worker?: {runtime, commit?, keepsDrawings?, keepsSounds?, takesRedraw?, drawsApart?, drawsAhead?}}`. Long-poll for up to 30 s. Returns `200 {job, reportsAttempt?}` or `204`                                                                                                                                                         |
| `POST /api/worker/lanes/:lane/claim`  | The same for the jobs of one lane, `ai`, `voice` or `render` (§7); `404` for another. A claim without a lane gets any job                                                                                                                                                                                                                   |
| `POST /api/worker/jobs/:id/heartbeat` | Body `{progress?: {phase, agent?, percent?, site?, pages?, tookOverFrom?}, attempt?}`. Every 10 s, and at once when the phase, the agent or the page changes. Missing heartbeats for 2 min → the job is re-queued. `409` → the job is no longer the worker's (taken back, or cancelled by the owner): it stops the work and reports nothing |
| `POST /api/worker/jobs/:id/complete`  | Body `{output, assetIds[], attempt?}`; the output is validated against the job kind's schema                                                                                                                                                                                                                                                |
| `POST /api/worker/jobs/:id/fail`      | Body `{reason, detail, retryAt?, cause?, attempt?}`                                                                                                                                                                                                                                                                                         |
| `POST /api/worker/assets`             | Body `{kind, bytes, sha256, mime}` → `{assetId, uploadUrl}`; a presigned R2 PUT, valid 15 min                                                                                                                                                                                                                                               |
| `POST /api/worker/uploads/claim`      | → `{id, from, bytes, mime, to}`, a film or a cover for the address of a platform (FR-PO-6), or `204`. Beside the queue: a post does not wait for a render, and an older version meets no unknown job                                                                                                                                        |
| `POST /api/worker/uploads/:id`        | `{state}`: `sending`, `sent` or `failed`; `409`: nobody wants it any more                                                                                                                                                                                                                                                                   |
| `GET /api/worker/assets/:id/url`      | → a presigned R2 GET, valid 15 min                                                                                                                                                                                                                                                                                                          |

- A step job is idempotent on `(stepId, stepVersion)`. A duplicate `complete`
  is a no-op.
- A worker that says `drawsAhead` can take a `pictures` job (V12-64). It gets
  the final's picture inputs from the preview and channel, with no sounds.
  There is no step to settle and nothing to upload.
- A `drawing` job (V12-62) carries its step's `stepId` and `stepVersion`, and
  is idempotent on those and its scene. It uploads no assets.
- `complete` and `fail` of a step change the step, end or repeat its job, and
  send the next one in one transaction (§6). An error answer means that nothing
  changed: the job is still the worker's.
- `attempt` is the claim's: a report of an older one is ignored (§6). It is
  optional for one release, and the worker sends it only when the claim answered
  `reportsAttempt`, because an older Studio refuses the field.
- A lane has its own address (V12-61, ADR-M17) because an older Studio must not
  hand out a job it did not check: it answers `404`, and the worker then does one
  job at a time, of any kind, until the Studio knows the lanes. An older worker
  names no lane and gets any job, in the order of §7.
- Both claims answer with the header `x-awake-until` while a video waits for its
  hour, or was paused by a usage limit after it (PRD FR-PL-12, §10.2), with a job or without: a `204` has no body. An
  older worker does not read it, and an older Studio does not send it.
- A claim that the worker cut before its job was handed out takes nothing.
- A `trend_scan` job belongs to no video: its claim carries `scanId` instead of
  `stepId`/`stepVersion`, and only a running scan accepts a result. It uploads
  no assets. Retries and usage-limit pauses work as for steps (§6).
- A `voice_test` job (PRD FR-VO-7) belongs to no channel either: its claim
  carries `takeId`. It goes before every job that waits. Every failure uses
  the retries, because no agent takes part.
- On `complete`, the Studio HEADs every asset in `assetIds`. A missing object
  or a size mismatch rejects the completion.
- The worker never holds R2 credentials.
- What a job is doing (PRD FR-PL-10) travels only in the claim and the
  heartbeat, because those two bodies are read tolerantly: the Studio drops
  details it does not know, and never refuses the call. So the worker and the
  Studio can be updated one after the other. `complete` stays strict.
- `site` is the name of the site an agent reads, never the address of the page
  or its text (NFR-5). `pages` counts the pages it read. Both live in `job_run`
  and are gone when the attempt ends.
- `percent` is sent only where it is measured, which is the render. No other
  phase has one.
- On a `409` the worker kills the process group of the tool it runs (agent
  CLI, voice model, FFmpeg) or cancels Remotion's render.

The owner's side of the same facts:

| Method & path                                                     | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/videos`                                                 | The newest 500 videos, query `channelId?`: the step each one is at, the status of every step so far, the length, and the cover while its pack is stored                                                                                                                                                                                                                                                                                                                                                                                     |
| `POST /api/videos`                                                | `{channelId, title, topic, startAt?}`: a new video; `startAt`: an instant, at most 7 days ahead (FR-PL-12). `POST /api/topics/:id/video` takes it too, and an optional `title`                                                                                                                                                                                                                                                                                                                                                              |
| `POST /api/videos/:id/start`                                      | Starts a video that waits for its hour now; one that has started stays as it is                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `PUT /api/videos/:id/start-at`                                    | `{startAt}`: changes the hour; `409` once the video has started                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `POST /api/videos/:id/discard`                                    | Rejects a video that waits for its hour; `409` once it has started                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `DELETE /api/videos/:id`                                          | Permanently deletes one video (§9), 204 on success, 409 if planned or posted                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /api/videos/last-night`                                      | What was made in the last night (§6), by hour: as in `GET /api/videos`, with `night`: `finished`, `failed`, `waiting` or `making`                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /api/search`                                                 | Query `q`, 2 characters or more (FR-UI-6): the videos (title, topic), the lines of the latest scripts and the listed topics that hold every word, whatever the case and the accents; 100 of each at most                                                                                                                                                                                                                                                                                                                                    |
| `GET /api/storage`                                                | The Storage page (§9): the bytes per video, channel and kind with their expiry, the total, the limit and where it is heading                                                                                                                                                                                                                                                                                                                                                                                                                |
| `POST /api/storage/free`                                          | `{videoIds, check?}`: deletes the files of these videos (§9); `check` only answers how much would come back. 409 if one is refused                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET /api/videos/:id/files`                                       | What is still stored of a video: its bytes, whether its files are gone, and its film                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `PUT /api/videos/:id/keep`                                        | `{keep}`: keeps the film past its 60 days, or lets it go (§9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `GET /api/system`                                                 | For the Settings page: whether Telegram is set up, and the bytes stored per TTL class with the limit and the alert (§9). Never a secret                                                                                                                                                                                                                                                                                                                                                                                                     |
| `GET /api/status`                                                 | The workers (`busy`, `idle`, or `offline` after 90 s of silence) and every job that has not finished: `queued`, `running` (phase, agent, percent, start) or `paused` until `retryAt`                                                                                                                                                                                                                                                                                                                                                        |
| `GET /api/events`                                                 | The activity log, newest first. Query `channelId?`, `videoId?`, `before?`, `limit?`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /api/notifications`                                          | The latest 50 notifications, and how many are unread in all                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POST /api/notifications/read`                                    | Body `{id}`, or `{upTo}` for every one up to that id                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `POST /api/notifications/clear`                                   | Body `{upTo}`: every one up to that id leaves the centre, not the activity log. Answers the centre with `clearedAt`                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `POST /api/notifications/restore`                                 | Body `{clearedAt}`: undoes that clear                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `PUT /api/videos/:id/modes/:kind`                                 | The video's own mode for one of its steps, started or not; `null` falls back to the channel's default (§6)                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `PUT /api/videos/:id/voice`                                       | `{choice}`: `{versionId}` of a saved voice, `{libraryVoice}`, or `null` for the channel's (FR-VO-11). A voice step that runs with another voice starts again (§6)                                                                                                                                                                                                                                                                                                                                                                           |
| `PUT /api/library/sounds/ban`                                     | `{about, banned}`: a recording the owner never wants to hear again (FR-SD-4), or that taken back; `about` is what a preview says of it                                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST /api/steps/:id/comments`                                    | A comment at a time of a preview or a final (FR-PL-9): `{atMs, text, context}`; `context` is the scene and the words the player had there. Answers with the video, as do the next two                                                                                                                                                                                                                                                                                                                                                       |
| `PATCH /api/comments/:id`                                         | `{text?, resolved?}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `DELETE /api/comments/:id`                                        | Deletes it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `POST /api/steps/:id/thumbnail`                                   | What the owner asks of a thumbnail (`ThumbnailAction`): `choose`, `words`, `others`, `title_card` (§6)                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST /api/steps/:id/texts`                                       | The texts of a pack (`PackTextsAction`, FR-PP-2): `save` the owner's words, `write` a missing one, `zip` again. Each makes a new version                                                                                                                                                                                                                                                                                                                                                                                                    |
| `POST /api/steps/:id/cancel`                                      | Stops the step's job (§6)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `POST /api/scans/:id/cancel`                                      | Stops a trend scan; a new one can start at once                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `POST /api/topics/:id/restore`                                    | Takes a dismissal back: the topic waits for the owner again. `409` once a video was made from it                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `GET /api/channels/:id/references`                                | The channel's reference videos (FR-CH-5) with what each one measured and its expiry, and its latest STYLE.md run                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `POST /api/channels/:id/references`                               | `{assetId, name}`: gives the channel an uploaded `reference` asset, a video of 200 MB at most; five at most                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `DELETE /api/references/:id`                                      | Deletes the reference and its video; `409` while a STYLE.md is being written from it                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `POST /api/channels/:id/style-runs`                               | Asks for a STYLE.md from the 3 to 5 references; `409` while another one is unfinished                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `POST /api/style-runs/:id/cancel`                                 | Stops it; a new one can start at once                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `POST /api/style-runs/:id/use`, `…/dismiss`                       | The owner's review of a finished one: it becomes the channel's STYLE.md, or the channel keeps the one it has                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /api/voices`                                                 | The named voices (FR-VO-8): their versions, and the channels that use each one                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST /api/voices`                                                | Saves a voice: `{name, language, voice, takeIds?}`; its settings are version 1, and the test takes made before it had a name become its own                                                                                                                                                                                                                                                                                                                                                                                                 |
| `POST /api/voices/:id/versions`                                   | `{voice}`: the next version; `409` when nothing changed. A version never changes, and no channel changes by itself                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `PATCH /api/voices/:id`                                           | `{name}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `DELETE /api/voices/:id`                                          | `409` while a channel uses it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `POST /api/channels`, `PUT /api/channels/:id`                     | The channel's settings (FR-CH-1), the slug fixed after the creation. With `voiceVersionId`, it speaks with that saved version, whatever `voice` says; another voice or language ends the link                                                                                                                                                                                                                                                                                                                                               |
| `GET /api/channels/:id/deletion`                                  | What its deletion takes with it (§9): counts, bytes, and the saved voices no other channel uses                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `POST /api/channels/:id/deletion`                                 | `{name, voiceIds}`: deletes it with all its content (§9), or goes on with that. 422 for another name, 409 for a sample or a voice others use                                                                                                                                                                                                                                                                                                                                                                                                |
| `PUT /api/channels/:id/voice`                                     | `{versionId}`: the channel speaks with this version, which must be in its language                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET /api/avatars`                                                | The versions of every channel's avatar (FR-AV-3), newest first, and which one is in use                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `POST /api/channels/:id/avatars`                                  | Saves a look as the next version, not approved; `409` when nothing changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `PUT /api/channels/:id/avatar`                                    | `{version}`: the owner approves it, and the channel's next videos show it                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET /api/calendar`                                               | Query `from`, `to`, `videoId?` (FR-CA-1): the posts in the range or still to do from before now; the finished videos without a date, each with the reason; the free hours (FR-PO-3)                                                                                                                                                                                                                                                                                                                                                         |
| `PUT /api/videos/:id/posts`                                       | `{platforms, plannedAt}`: plans the finished video on these platforms, moves it there, or with `null` takes it off; `409` for a post that is out. Answers with the video's posts, as does the next one                                                                                                                                                                                                                                                                                                                                      |
| `POST /api/videos/:id/posts`                                      | `{action, platforms}` (FR-PO-3 to FR-PO-7): `next` free hour, `approve`, `stop`, `resume`, `now`, `retry` after a refusal, `look` whether it is online, `not_there`, `taken_back` by the owner; `409` when the post is out or cannot go                                                                                                                                                                                                                                                                                                     |
| `GET /api/posting`, `PUT /api/posting`                            | How every channel posts (FR-PO-3 to FR-PO-7), whether all is stopped, what a platform has not given back, who does not answer, and when the Studio was away; `{stopped}`, `{seen}` or `{tryNow}`                                                                                                                                                                                                                                                                                                                                            |
| `PUT /api/channels/:id/posting`                                   | The hours, the time zone and what comes before a post, together; or `{paused}` alone, which works at once                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET /api/autopilot`, `PUT /api/autopilot`                        | The Autopilot of every channel (FR-AP-1): on or off, the mode, what applies and what the owner changed; for all channels `{dailyMax?, weekShare?}`; the Stop, the pause, and how many videos started today                                                                                                                                                                                                                                                                                                                                  |
| `PUT /api/channels/:id/autopilot`                                 | `{on?, mode?, settings?}`. A mode puts back all it presets, also the mode it has already; `settings` counts after that. With `from` (`{on, mode, settings}`, what the owner saw) it is a `409` once anything else is stored, checked under the lock; every page that saves a draft or switches on sends it. The answer has `decision`, the line it wrote in the log; an Undo sends that as `undoes`, here and for the limits of all channels, and is a `409` after a newer change of the same. An unknown name, a guardrail too, is a `422` |
| `PUT /api/autopilot/stop`, `PUT /api/channels/:id/autopilot/stop` | The one Stop (FR-AP-3), for everything or one channel: `{stopped}`. Answers like `GET /api/autopilot`; `stop.left` names what a platform did not give back                                                                                                                                                                                                                                                                                                                                                                                  |
| `PUT /api/channels/:id/autopilot/pause`                           | `{paused: false}`: the owner ends the pause after failures                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `GET /api/autopilot/log`                                          | The log of decisions (FR-AP-4), newest first: `channelId`, `videoId`, `show (videos\|guardrails)`, `before`, `limit`                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `GET /api/videos/:id/yes`, `POST /api/videos/:id/yes`             | All that one yes approves (FR-AP-5), `404` for a video the owner began; `{seen, at}` says yes to exactly that, `at` its hour, the next free one or `now`; `409` when it changed or cannot go                                                                                                                                                                                                                                                                                                                                                |
| `POST /api/videos/:id/no`, `POST /api/videos/:id/change`          | The owner's No; `{what: "film"}` brings the film back to its gate and keeps the hour. Both answer like `GET …/yes`                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `GET /api/autopilot/day`                                          | The daily view (FR-AP-8): the topics asked about, the steps that wait, what stopped it, the next 7 days and the AI limits as last read. It writes nothing, and asks no AI                                                                                                                                                                                                                                                                                                                                                                   |
| `GET /api/autopilot/count`                                        | For the menu and the Inbox, on every page: the topics asked about, how many steps and notes, how many videos have an hour, and whether everything or the posting is stopped. One query while nothing changes                                                                                                                                                                                                                                                                                                                                |
| `PUT /api/autopilot/notes/seen`                                   | `{key}`: the owner has seen one of its notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `PUT /api/channels/:id/autopilot/hour`                            | `{hour, decision, empty}`: leaves a posting hour empty, or opens it again. The answer has the new `decision`, for its Undo                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `POST /api/channels/:id/autopilot/{pick,topic,refuse}`            | The owner's topic for an hour: one that was offered, their own, or never this one. Each sends the `hour` with the `decision` it saw: `409` after a newer one                                                                                                                                                                                                                                                                                                                                                                                |
| `GET /api/autopilot/waiting`                                      | The finished videos that wait for the owner's yes, the nearest hour first                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `GET /api/videos/:id/posts/:platform`                             | One post and its story (FR-PO-10)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `PATCH /api/videos/:id/posts/:platform`                           | `{posted?, link?}`: the owner posted it, or did not after all, and where it is (FR-CA-3)                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET /api/videos/:id/numbers`                                     | FR-ST-1: for each platform the post is out on: its numbers with the time they are from, why they are not read now, the last reading of each day, and how it compares with the others at the same age                                                                                                                                                                                                                                                                                                                                        |
| `GET /api/channels/:id/numbers`                                   | The followers of the last 29 days, every post that is out with its latest numbers and how it compares, new views of the last 28 days, and the posting hours; platforms are never added up                                                                                                                                                                                                                                                                                                                                                   |
| `GET /api/setup`                                                  | The checklist (FR-UI-7): what is really set up, and whether the sample workspace is there, which counts for nothing                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `POST /api/sample`                                                | Adds the sample workspace; `409` if it is there. Answers with the setup, as does the next one                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `DELETE /api/sample`                                              | Removes the sample workspace and nothing else; asked again, it finishes a removal that stopped half-way                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `PUT /api/settings`                                               | `{postReminders?, agents?}`: the Telegram messages about posts, and the model and effort of each kind of work (all of them, §4.1)                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /api/voice-takes`                                            | The latest 200 test takes of the Voice Lab (FR-VO-7)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `POST /api/voice-takes`                                           | `{language, text, voice, voiceId?}`, up to 400 characters: a test take, spoken without a video                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `DELETE /api/voice-takes/:id`                                     | Deletes a take and its audio; one that is not finished is stopped                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /api/voice-samples`                                          | The recordings of the owner's voice (FR-VO-6), and the voices and channels that need each one                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `POST /api/voice-samples`                                         | `{assetId, name, durationMs, quality}`: keeps an uploaded `voice_sample` asset of 12 s or more; the browser measures the length and the quality                                                                                                                                                                                                                                                                                                                                                                                             |
| `DELETE /api/voice-samples/:id`                                   | Deletes the sample and its recording; `409` while a voice or a channel needs it                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET /api/blind-tests`, `GET /api/blind-tests/:id`                | The latest 50 blind tests (FR-VO-9), or one. Who speaks is in the answer only after the last vote                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `POST /api/blind-tests`                                           | `{language, entries: [two of {versionId} or {libraryVoice}], sentences}`: draws the order and queues two sounds per sentence, up to 8 sentences                                                                                                                                                                                                                                                                                                                                                                                             |
| `POST /api/blind-tests/:id/votes`                                 | `{round, vote: a\|b\|none}`, in the order of the rounds; the last one ends the test                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `DELETE /api/blind-tests/:id`                                     | Deletes a test, its votes and its sounds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

The browser uses the same pattern: `GET /api/assets/:id/url` for playback
(Remotion Player, downloads) and `POST /api/assets` for owner uploads
(references, voice samples).

### 4.3 Storyboard (`packages/schema`), sketch

```ts
Storyboard = {
  schemaVersion: 1,
  channelId: string, language: "en" | "fr",
  width: 1080, height: 1920, fps: 30,
  audio: { assetId: string, durationMs: number },
  captions: { style: string /* library key */, words: { text: string, startMs: number, endMs: number, highlight: boolean }[] },
  scenes: { id: string, scene: `${string}@${number}` /* key@version */, startMs: number, endMs: number, props: unknown /* validated by the scene's propsSchema */ }[],
  look?: "night" | "paper" | "bold" | "print", sober?: boolean, // V12-25; each scene then has side: "dark" | "light"
  music?: { item: string, gainDb: number },
}
```

Invariants (all tested):

- The scenes are contiguous, start at 0 and end at `audio.durationMs`.
- Each scene's duration is within that scene's `[minMs, maxMs]`.
- `props` validate against that scene's `propsSchema`.
- Caption words are monotonic and lie within the audio.

### 4.4 Scene contract (`packages/scenes`)

Every scene exports:

```ts
{ key: string, version: number, propsSchema: z.ZodType, component: React.FC<Props>, minMs: number, maxMs: number, description: string /* for the agent's catalogue */ }
```

- Scenes MUST read colours and fonts from the brand-kit context. MUST NOT
  hardcode them.
  Colours that are not the brand's are data, never literals in a scene: the
  avatar's look, the terminal's theme (`MAC_TERMINAL` in `@media/schema`,
  V1-29c), and the logos' brand colours (Simple Icons).
- **Real-world scenes (V1-29c, from the owner's review on #42):**
  `terminal@1` is a macOS terminal window with a zsh prompt (folder and git
  branch). Commands are typed one by one, each followed by its output.
  `logo-callout@1` shows a tool's real logo (ADR-M12). `code-snippet@1` stays
  for source code, and `icon-callout@1` for generic icons.
- **Scenes that show real things (V12-25, FR-SB-3 to FR-SB-5):** `photo@1`,
  `clip@1`, `page@1`, `photo-cards@1`, `big-number@2`, `big-words@1`,
  `date@1` and `silence@1`.
  - **Cues.** A prop named `on` is a word of the script (`"burst"`,
    `"the #2"`), at any depth. `findCue` finds it in the caption words, so the
    plan is still made before the voice (ADR-M10). `planIssues` refuses a cue
    that is not spoken while its scene is on screen.
  - **Starts.** `PlannedScene.from` is the word a scene starts on.
    `composeStoryboard` puts the cut 70 ms before it, and `fitStarts` moves
    only a neighbour when a scene breaks its bounds. A plan with no `from` and
    no look is timed exactly as before.
  - **Looks.** The colours are data in `packages/scenes/src/looks.ts`.
    `toneFor(look, side, palette)` takes the brand's accent where it can be
    read on that ground, and where it cannot its nearest shade of the same hue
    that can (`readableShade`, in OKLCH), never the look's own (V12-91). It is
    the only colour of the kit a video with a look takes; a drawing gets the
    same shade. `LookProvider`
    also gives the tone as a brand palette, so older scenes follow the look.
    Without a look a scene takes the brand kit's colours as they are.
  - **Finish.** `finish.tsx` gives every shot a moving ground, a slow camera,
    a vignette and grain. `transitions` picks how a shot comes in: never the
    same twice in a row, one flash at most, cuts and dissolves when sober.
  - **Pictures.** `StoryboardInput` and `FinalInput` carry the research's
    `visuals`. A prop named `visual` or `backdrop` is an asset id, and must be
    one of them. The preview and the final render resolve only the ones shown,
    and `SourceNote` writes the credit and the licence from the data. A picture
    that would be enlarged more than 1.9 times is framed as a print.
  - `shows(props)` lists the words a scene writes large: captions that would
    say the same leave. A word that lands on a cue counts from that moment only
    (V12-36), so a caption stays until the scene has written it.
- **How much, where, in what order, who (V12-26):** `size-comparison@1`,
  `crowd@1`, `timeline@1`, `journey@1`, `map@1`, `chain@1`, `grid@1`,
  `before-after@1`, `versus@1`, `steps@1`, `labels@1`, `conversation@1`,
  `app-screen@1`, `quote@1`, `presenter@1` (requires the avatar) and
  `ending@1`. The same cues, looks and finish.
  - They are new keys, not new versions of `compare-split`, `bullet-list`,
    `cta-end` and `avatar-talk`: their props say something else. Those four
    are `retired` since V12-28, like `title-card`, `kinetic-text` and
    `icon-callout`: they still render, and nobody is offered them.
  - **Map.** `src/countries.ts` is made by `scripts/map.mjs` from Natural Earth
    1:50m (public domain), so no video waits for a map service. Borders,
    disputed ones included, are drawn as that dataset draws them.
  - **Small shapes** are data in `src/glyphs.ts`; a scene names one.
  - **Two grounds in one scene.** `OtherSide` draws a part of a scene in the
    look's other side, and `captionsOnOther(props, t, when)` says when the
    captions stand on it.
  - `ending@1` takes a keyword only in its `keyword` style (FR-SC-5).
  - With a look, `Stage` (terminal, logo, code) draws its content larger, under
    the same slow camera. Without one, nothing changes.
- **Real pictures inside the scenes that explain (V12-36, FR-SB-7):**
  `chain@2`, `journey@2`, `steps@2` and `size-comparison@2` show the picture of
  each thing large (`Inset`): a side of its card, a wide disc, the inside of a
  bar or a circle. Without pictures they look like version 1.
  - `page@2` comes only as close as the margins of a web page, so its lines
    stay whole, and what is around the words is dimmed.
    Its label leaves the highlighted words free.
  - In `photo@2` and `labels@2` nothing shows through the credit, and
    `labels@2` is always on the dark side of the look (`captionsOnOther` is told
    the side).
  - `big-number@3`, `big-words@2`, `date@2`, `quote@2`, `ending@2` and
    `presenter@2` are their last version with a backdrop that can be
    recognised (`withClearBackdrop`): the tint is under the words only.
  - A scene says `itself` when it shows the thing without a picture (a
    terminal, code, a map, a screen, somebody, a drawing), and `insets` when
    its `visual` is a small part of the frame.
- **Nothing cut or covered (V12-44):** `versus@2` keeps the side that loses
  between the credit and the captions, `big-number@4` starts a wide number
  small enough to end inside the margins, `crowd@2` lets the marks come out of
  a soft edge above the captions, and `size-comparison@3` gives each name and
  amount a column of its own, a long name on two lines.
- **Words clear of the platforms (V12-98, §8):** every scene a new video can use
  has one more version, made by `withClearText`. The version before it draws
  what it always drew, so a finished video, and a storyboard already made, keep
  their scenes; a storyboard made again gets the new ones.
- **Drawings (V12-27, FR-SB-6, [ADR-M14](adr/0014-drawings-are-data.md)):**
  `drawing@1`.
  - `svg.ts` in the schema is the only reader of an agent's SVG; `drawing.ts`
    holds the shape and `checkDrawing`. The scene's props refuse a drawing
    that has anything left to refuse.
  - `drawing-player.tsx` plays the nodes: planes under one camera, moves on
    spoken words, loops, finishes, particles. Every number is kept in bounds.
  - A scene with `agentProps` shows agents those instead of its full props:
    here the brief and the scene that takes its place. `planIssues` checks
    that scene like any other.
  - `apps/worker/src/drawing.ts` makes them after the plan is valid:
    `withDrawings` runs the agent, checks, renders twelve stills
    (`remotionStills`, one tab per browser), runs the correction with that sheet,
    and checks again against `DRAWING_BAR`. The word times are guesses from
    the script then, since the voice comes later (ADR-M10). The worker's log
    says how each one went and how long it took. For each
    run it also says its way, its seconds and the characters it wrote.
  - **Correction by changes (V12-67), on by default:** with the default
    `WORKER_DRAWING_CORRECTION=changes` (`whole` sets the whole way back; the
    owner compared both ways blind on three drawings on 2026-12-27), the second run
    answers `done`, or what to replace, add and remove
    (`drawing-changes.ts`): elements of the svg by id (those without one are
    given an id for the prompt, not kept), moves, loops, finishes, particles,
    words and camera stops by their place, and `idea`, `ground`, `light`.
    `applyDrawingChanges` applies it to the first version as checked; what is
    not named stays equal and in order, and the result passes the same checks.
    A list that cannot be used, or a result that is not good enough, costs one
    more run the `whole` way, and the log says why.
  - **One that did not change is kept (V12-52).** When a storyboard job starts,
    `drawnBefore` puts the drawings of the step's last version in its input
    (`drawn`), each with what it was made from (`drawnFrom`). The agent that
    plans still sees only their briefs. `withDrawings` keeps one, with no agent
    run, when the new plan gives exactly the same: scene version, brief, words
    spoken over it, look, side, `sober`, language, caption style, script, facts
    and brand kit; a length on the guessed take less than 600 ms
    (`LANDED_MS`) from the saved one; and when it passes today's checks on that
    length untouched. The scene's id, its place and the scene planned instead
    do not count (V12-57): that scene's words move no cut and have no pace, and
    a drawing left out of a partial answer and kept need not name it again.
  - Whether the owner's words concern a drawing is for the agent that plans to
    say: with earlier drawings in its input, its answer has `redraw` for each
    drawing. Only a clear `false` keeps one. The field goes to the worker, not
    into the plan. A drawing the owner left a comment on is not sent at all, so
    it is always drawn again, unless the drawing was made after that comment
    and with it (`answered`): one that stays open counts once. What the owner asks
    of a drawing goes in its brief. One that failed is not in the version
    before, only the scene that took its place, so nothing is kept for it: it
    is drawn if a plan asks for it again.
  - **Each drawing is a job (V12-62).** To a worker that says `drawsApart` in its
    claim, the Studio gives the storyboard job with `drawsApart` in its input.
    The worker then answers with the plan, its kept drawings in place and
    `toDraw`: the scenes still to be drawn. With none, it is the answer of
    before. The Studio keeps such a plan in `step.draft`, never in `output`, and
    sends one `drawing` job for each scene, all in one transaction (§6).
    `drawingHandler` makes one, with the same runs and checks as
    `withDrawings`. It answers `{drawing}`, or `{failed}` for whatever reason, a
    usage limit too: its place then goes to the scene planned instead.
    A worker that says nothing makes its drawings inside the storyboard job, and
    is never given a `drawing` job, which it could not read.
  - `drawn` is optional, and dropped when it cannot be read. A worker says
    `keepsDrawings` in its claim; one that does not gets the job without it,
    since it would refuse the field. The log line `drawings of the storyboard`
    counts `kept`, `made` and `failed`, and `apart`: those that became jobs.
  - `pipeline/drawings.ts` in the Studio adds them to the channel's library
    when `final` is approved, with the props that play them.
- **The agent chooses the scenes (V12-28, FR-SB-7).**
  - **The answer** (`storyboard-answer.ts`) is short: a look, and per scene its
    section, the word it starts on, its side and its props. The props are JSON
    written as text, so the format stays small and closed whatever the number
    of scenes, and Codex takes it. Pictures are named `v1`, `v2`.
    `readStoryboard` fills in the rest and gives the plan, what is `broken`
    (it cannot be shown so) and what is `weak` (worth another try).
  - **Scene revisions (V12-55):** for timecoded scene comments and correction
    rounds, the worker gives the agent the whole previous plan and accepts
    replacements by scene ID. The worker keeps other scenes as written and
    runs the same checks on the complete plan. A replacement that moves a
    neighbour's cut or changes its words must include that neighbour. A new
    look, sober setting or scene structure uses a whole answer, with scene IDs
    assigned by position. An unusable partial reply falls back once to a whole
    answer within the five-run budget. The Studio still receives a full plan.
  - **The guess.** `guessedTake` times the script before there is a voice,
    from the length of its words and its pauses. The rules are checked by
    composing the plan on it: `paceIssues`, `varietyIssues`, `truthIssues`,
    `sharpIssues`, `pictureIssues`. The last one counts the scenes without
    anything real. A picture carries about one scene and a half, so few
    pictures allow more plain scenes. Like the pace, it is worth another run
    and never fails a plan.
  - **What a scene says about itself:** `real` (shows the research's
    pictures), `moves` (needs no word to change on), `bare` (empty until its
    first word). `untrue` names what its valid props get wrong, which breaks
    the plan. `unclear` (V12-44) names what a viewer would not see on the
    pictures it shows: a label of `labels@3` gives the `size` of its thing, and
    one under 100 px on the frame is lost under its own dot.
  - **Remarks (V12-44):** what a rule sees but cannot prove (`unclear`,
    `sourceIssues`). They go with a correction that runs anyway: they never
    refuse a plan, nor ask for a run. `StoryboardInput.sources` holds where the
    facts were found; `sourceIssues` remarks a `source` that names none of those
    sites (http and https only) nor of the captured pages. A quote's is left
    alone: it may be a speech or a book.
  - **On the real voice** `composeStoryboard` drops a scene that is left no
    time (`leftOut`, never the first or the last) and holds a cut until what
    landed last was seen (`LANDED_MS`).
  - **A presenter for the whole video:** with a look, the scenes play full
    size inside a window above the presenter (`PresenterWindow`).
- An agent gets the catalogue `{key@version, description, bounds, props}`, with
  the props as a short signature (`signatureOf`, `text≤22`, `a?` for optional)
  and not as JSON Schema: 28 scenes in about 18 KB. Never the source code, and
  only the latest version of each scene that is not retired. Older
  versions stay in the library so the videos that use them still render
  (ADR-M3).
- **Avatar scenes (V11-02a, FR-AV-2)** declare `requires: "avatar"`. The
  catalogue lists them only for a channel with an avatar. The avatar's look
  is data (`AvatarLook` in `@media/schema`, every colour included), drawn once
  from a seed and the brand by `generateLook`. Its mouth uses Rhubarb's nine
  shapes (A–H, X) on the take's clock: `StoryboardVideo` gives each scene its
  start time. The cues come from the take (V11-02b): the voice job runs
  Rhubarb (`-r phonetic`, so French works too), moves every cue one frame
  earlier, and rests the mouth in each measured pause of 250 ms or more until
  2 frames before speech ([T3](phase0/T3.md)). The voice output carries them
  (`mouthCues`), and so does the Storyboard. Without them (an older take), the
  cues come from the caption words.
- **Captions never cover the presenter's face (V11-02d).** `avatar-talk@2`
  draws the presenter in a portrait window that ends at least 780 px above
  the bottom: the largest safe-zone bottom (420 px) plus two caption lines.
  In `@1` the bust stood on the bottom edge and the captions ran over its
  mouth.
- **A presenter for the whole video (V11-02e, owner decision on #44):**
  `ChannelAvatar.presence` is `scenes` (the default: only the avatar scenes
  the storyboard picks) or `always`. With `always`, StoryboardVideo draws the
  presenter at the bottom (`PRESENTER_HEIGHT` 660 px) for the whole video, the
  captions sit just above it (bottom edge at `PRESENTER_CAPTION_BOTTOM` 640
  px), and `Stage` scales each scene's usual content box into the area above
  them (`PRESENTER_LAYOUT`), so every scene that fits the full frame fits
  there too. Avatar scenes are then neither offered nor accepted.
- **Headline captions (V11-02g, owner decision on #44):** the caption style
  is the channel's choice, from `CAPTION_STYLES` (the Brand kit tab offers
  them; an unknown stored name is kept, and shown as `pop`). `pop` and `calm`
  sit at the bottom. `headline` sits at the top: a mono section label
  (`// 01 — hook`, in the channel's language, from `captions.sections`, which
  `composeStoryboard` takes from the script), then the current phrase. The
  words still to come are greyed, and highlighted words are set in the accent
  serif. `layoutFor({presenter, headline})` gives the scenes' content box:
  under the headline band (top 560 px), and above the presenter when there is
  one; `Stage` scales the box to fit, as for V11-02e.
- **Poses and expressions (V11-02f, from the owner's reference on #44):**
  `PresenterBeat` `{startMs, pose, expression}` on the take's clock. The
  poses are `PRESENTER_POSES` (idle, point up, point at the content, present,
  both hands up, shrug, thumbs up, hand on chin, wave), and the expressions
  are `EXPRESSIONS` (neutral, smile, excited, thinking, surprised, worried).
  Each one is data in `packages/scenes/src/avatar/pose.ts`: an arm is
  shoulder → elbow → hand, with the hand's shape and turn, and a face is a
  few numbers (brows, eyes, gaze, the smile at rest, a sweat drop). Between
  two beats everything eases over 300 ms. Arms are drawn only with beats and
  only in head-and-shoulders framing. Without beats the avatar draws exactly
  as before, so published scenes and their snapshots do not change (ADR-M3).
  With a presenter on screen for the whole video, the storyboard plan gives
  every scene `presenter: {pose, expression}`; the Studio and the worker
  refuse a plan that leaves one out, or that gives one with no presenter on
  screen. `composeStoryboard` turns them into the Storyboard's
  `presenterBeats`, one at each scene's start, and only the presenter acts
  them out. Avatar scenes keep a still avatar. The agent's own schema
  (`storyboardAnswerFor`) has `presenter` on every scene only with a
  presenter, and no `music`: the CLIs' strict structured output requires
  every property it is given, so an optional field would always be filled.
  Codex also refuses a schema with a field of no type. A test holds every agent job's schema to these rules
  (`answer-formats.test.ts`), because recorded answers never meet them.
- **The rich style (V11-02f):** `AvatarLook.style` is `flat` (or absent, as
  in looks stored before) or `rich`. Rich adds, all in the look's colours:
  ink outlines on the silhouette (each part drawn once with a wide ink
  stroke, then again on top), a halftone dot pattern (a halo behind the
  presenter, one side of the shirt, the shade under the chin), a shirt collar
  with buttons, and glints on the glasses. The mouth is unchanged, so lip
  sync stays on the cue's frame (T3). The Avatar tab draws new looks rich
  and offers both. The owner had the dots taken out (#189, #193): the designer
  stores `halo: false`, and only rich looks stored before still draw them; `generateLook` is unchanged, so its looks stay flat.
- **The channel's avatar (V11-02c, FR-AV-1)** is `channel.avatar`:
  `ChannelAvatar` `{seed, look}`, or null for none. The Avatar tab draws the
  look from the seed in the brand's colours, and stores it, so a later brand
  change does not change the presenter. From v1.2 the look is designed by
  hand (below). With an avatar, the storyboard input
  has `avatar: true` (the avatar scenes are offered, and a plan that uses one
  without an avatar is refused), the voice input `lipSync: true`, and the final
  input and the preview the look. Channel export and import keep it.
- **The avatar designer (V12-09, FR-AV-3).** `AvatarLook` gains `outfit`
  (`shirt`, `hoodie`, `blazer`), `blinkMs` (2 to 6 s between two blinks) and
  `movement` (0 to 160 % of the usual sway). All three are optional: a look
  without them is drawn exactly as before (`fullLook` fills them in), so
  published scenes and finished videos do not change (ADR-M3). A worker older
  than the look refuses it, so the worker is updated before the Studio.
  `avatar_version` holds the versions of a channel's avatar. A version never
  changes. `POST /api/channels/:id/avatars` saves the next one, not approved.
  `PUT /api/channels/:id/avatar` `{version}` is the owner's approval: it copies
  the version to `channel.avatar`, where the steps read it. The version
  approved last is the one in use; approving an earlier one goes back to it.
  An avatar that comes with the channel's own settings (created, imported,
  turned on again) is the version that looks the same, or a new one, approved:
  the owner put it there. The designer draws with the scenes' own `Avatar`, in
  the browser; two versions side by side share one clock.

## 5. Data model (Drizzle; key fields only)

| Table                | Key fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `settings`           | `global_auto bool` (always false, no longer read; it goes in a later release, ADR-M30), `ttl jsonb`, `telegram_chat_ref text`, `post_reminders bool`, `posting_stopped bool`, `stopped_at null` (the one Stop, FR-AP-3; only with `posting_stopped`), `posting_stopped_alone bool`, `went_on_at null`, `agents jsonb` (what the owner changed, §4.1)                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `channel`            | `id`, `slug unique`, `name`, `language`, `platforms text[]`, `brand_kit jsonb`, `style_md text`, `cta_keyword`, `voice jsonb`, `voice_version_id null`, `avatar jsonb null` (copies of their current versions), `picture_asset_id null`, `picture_source null`, `agent_order text[]`, `default_modes jsonb`, `topic_sources jsonb`, `topic_brief text`, `drawings_per_video int`, `sample bool`, `archived_at`, `deleting_at` (§9)                                                                                                                                                                                                                                                                                                                                                   |
| `avatar_version`     | `id`, `channel_id`, `version`, `avatar jsonb`, `approved_at null` (the latest one is in use), `created_at`. Unique on `(channel_id, version)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `library_item`       | `id`, `scope (global\|channel)`, `channel_id null`, `kind`, `key`, `version`, `meta jsonb`, `asset_id null`, `licence`, `source`. Unique on `(scope, channel_id, kind, key, version)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `video`              | `id`, `channel_id`, `title`, `topic jsonb`, `status (in_progress\|done\|rejected)`, `modes jsonb` (its own mode per step, FR-PL-4), `voice jsonb null` and `voice_version_id null` (a voice of its own, FR-VO-11), `start_at null` and `started_at null` (FR-PL-12), `by_hand_at null` (the owner's last start by hand), `created_at`                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `video_comment`      | `id`, `video_id`, `step_id` (the preview or final version it was left on), `at_ms`, `text`, `context jsonb` (`scene null`, `words`), `resolved_at null`, `created_at`, `updated_at`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `post`               | `video_id`, `platform` (the key together), `planned_at`, `noticed_at null`, `reminded_at null`, `posted_at null`, `link null` (only when posted), `state (hand\|planned\|handed\|sending\|ask\|failed\|stopped)`, `approved_at null`, `remote_ref null`, `sealed_upload null`, `tries`, `retry_at null`, `story jsonb`, `channel_id null` (set on what the Studio posts), `problem null`, `stuck_at null`; what the platform has: `remote (film\|ready\|scheduled\|online) null`, `remote_at`, `remote_texts`, `cover_asset_id`; the call under way: `doing`, `called_at`, `busy_key`, `busy_until`, `looked_at`; its upload: `upload_key`, `upload_until`, `upload_tries`. One post an hour: unique (`channel_id`, `platform`, `planned_at`) while `planned`, `handed` or `sending` |
| `account`            | `id`, `channel_id`, `platform`, `external_id`, `name`, `picture_asset_id null`, `sealed` (its access, encrypted), `ends_at null`, `state (connected\|sign_in\|refused)`, `connected_at`, `checked_at`, `followers_next_at null`, `numbers_after null` (a limit is waited for). Unique on `(channel_id, platform)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `posting_run`        | One row: `seen_at` (the last run), `away_from`, `away_to`, `silent jsonb` (who gives no answer, since when)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `channel_posting`    | `channel_id` (the key), `hours jsonb`, `time_zone`, `before (yes\|stop\|nothing)`, `notice_hours`, `late_hours`, `ai_label`, `paused`, `stopped_at null` (the Stop of the channel; only with `paused`), `paused_alone`, `went_on_at null`. No row: the defaults                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `autopilot`          | One row for all channels: `daily_max` (1 to 3), `week_share` (30 to 90)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `autopilot_channel`  | `channel_id` (the key), `switched_on bool`, `mode (ask\|show\|full)`, `changes jsonb` (only what differs from the mode and the defaults), `failures` (in a row), `paused_at null`. No row: off                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `autopilot_start`    | One row per video the Autopilot began: `channel_id null`, `video_id null` (it outlives both), `started_at`, `ended (failed\|done) null`, `repairs` (0 or 1, which the database holds to), `check_state (repair\|asked\|left_out) null` with `check_step (research\|final)`, `hour null` (the one it is made for), `waits null` (why it needs a yes), `yes jsonb` with `yes_at` and `told jsonb` with `told_at` (a hash by platform), `no_at null`                                                                                                                                                                                                                                                                                                                                    |
| `autopilot_decision` | FR-AP-4, only added to: `id`, `at`, `channel_id null` (all channels; deleted with the channel), `video_id null`, `topic_id null`, `hour null`, `kind`, `details jsonb`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `autopilot_mark`     | FR-AP-7: `channel_id` (deleted with the channel), `text`, `mark jsonb`. Unique on `(channel_id, text)`: what a scan said of an own idea, a video made by hand or an unmarked topic                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `post_message`       | What the owner was asked or told (FR-NT-3): `kind`, `about` (a video, a video and a platform, or an account), `at` (its hour), `platforms`, `seen` (a hash of film, cover and text by platform), `message_id`, `shown`, `muted`, `done_at`. One open row per kind, subject and hour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `post_numbers`       | FR-ST-1, one row per post that is out: `video_id`, `platform` (the key, deleted with the post), `source` (its id or link), `external_id` (the account), `ref null`, `next_at null`, `read_at null`, the numbers (null: not given), `final`, `watching real[]`, `older jsonb` (numbers from before `read_at`), `problem null`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `post_numbers_day`   | The last reading of each UTC day: `video_id`, `platform`, `day` (the key, deleted with `post_numbers`), `at`, the numbers without `watching`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `account_followers`  | `channel_id`, `platform`, `external_id`, `day` (the key), `at`, `followers null`. They outlive a disconnection and go with the channel                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `step`               | `id`, `video_id`, `kind`, `version`, `status`, `input jsonb`, `output jsonb`, `draft jsonb` (a storyboard whose drawings are being made: §6), `comment`, `rationale`, `stale bool`, `keepable bool` (stale, and approved before that: §6). Unique on `(video_id, kind, version)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `asset`              | `id`, `kind`, `object_key`, `ttl_class (keep\|14d\|60d)`, `bytes`, `sha256`, `mime`, `expires_at null`, `video_id null`, `channel_id null`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `voice`              | `id`, `name unique`, `language`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `voice_version`      | `id`, `voice_id`, `version`, `config jsonb` (a `VoiceConfig`; never changed). Unique on `(voice_id, version)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `voice_take`         | A test take: `id`, `voice_id null`, `language`, `text`, `config jsonb`, `pace jsonb`, `status (queued\|running\|done\|failed)`, `output jsonb`, `failure jsonb`, `speech_key`, `audio_asset_id null`, `speech_asset_id null`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `voice_sample`       | `asset_id` (its `voice_sample` asset, deleted with it), `name`, `duration_ms`, `quality (clean\|quiet\|clipped\|noisy)`. A sample from before v1.2 has no row                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `blind_test`         | `id`, `language`, `entries jsonb` (two voices: name, config, saved version), `rounds jsonb` (sentence, vote, and which entry was A), `finished_at null`. Its sounds are `voice_take` rows with `blind_test_id`, `round` and `entry`, which no list of takes shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `trend_scan`         | `id`, `channel_id`, `date`, `status (queued\|running\|paused_usage_limit\|done\|failed)`, `input jsonb`, `candidates`, `sources jsonb` (per-source report), `failure jsonb`, `completed_at`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `trend_topic`        | `id`, `scan_id`, `channel_id`, `rank`, `title`, `url`, `source jsonb`, `signal`, `score`, `why`, `angle`, `keys text[]`, `mark jsonb null` (V14-4), `status (new\|used\|dismissed)`, `video_id null`. Unique on `(scan_id, rank)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `channel_reference`  | `asset_id` (its `reference` asset, deleted with it), `channel_id`, `name`, `measures jsonb null` (numbers only)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `style_run`          | `id`, `channel_id`, `status (queued\|running\|paused_usage_limit\|done\|failed)`, `input jsonb` (the asset ids and the agent order), `guide jsonb`, `failure jsonb`, `decision null (used\|dismissed)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `worker`             | `id` (its runtime), `runtime`, `commit`, `last_seen_at`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `job_run`            | The attempt a worker is running now, deleted when it ends: `job_id`, `kind`, `step_id null` (in several rows for the drawings of one step), `scan_id null`, `take_id null`, `style_run_id null` (exactly one), `worker_id`, `attempt`, `phase`, `percent`, `agent`, `site null`, `pages null`, `took_over_from null`, `started_at`, `seen_at`                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `event`              | `id`, `at`, `type`, `actor (owner\|agent\|worker\|system)`, `agent null`, `channel_id null`, `video_id null`, `step_kind null`, `step_version null`, `data jsonb`, `read_at null` and `cleared_at null` (notifications only)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| pg-boss schema       | Managed by pg-boss; job payload = `{stepId, stepVersion}`, with `sceneId` for a drawing, `{scanId}` for a trend scan, `{takeId}` for a voice test, or `{styleRunId}` for a STYLE.md                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

- An event is written in the transaction of the change it is about. `data`
  has a fixed list of fields (a reason code, an attempt, a time, a count, a
  name) and no free text: an error, a comment or a prompt could carry a secret
  or a presigned URL (NFR-5), so the event links to the step that shows them.
- Notifications are the events of the kinds in PRD FR-NT-1, a post of the
  calendar that is due, and a STYLE.md that waits for the review or that failed
  (in the Studio only, not on Telegram). Two steps
  are made side by side: the storyboard and the voice, then the preview and the
  thumbnail. When one reaches its gate while the other waits, the other's
  notification is marked read and the new event names it (`beside`); Telegram stays
  silent unless the owner acted on the video since the first. An owner action on a step, on a
  STYLE.md or on a due post marks its notifications read.
- **The calendar (V12-10, FR-CA-1 to FR-CA-3).** For the posts by hand (`state`
  `hand`) the Studio plans, reminds and keeps track. A `post` that is out does not move until the
  owner says it is not out after all. Times are stored in UTC; the days and the
  weeks are the browser's. A pg-boss schedule runs every minute: it sets
  `noticed_at` and writes the `post_due` event (the notification centre) in one
  transaction, then sends one Telegram message per video and time and sets
  `reminded_at`. Both are in the database, so a Studio that was off says it when
  it is back, and one that restarts, or a second one, does not say it again. A
  message Telegram refuses is tried again every minute for a day. A stop between
  the send and its commit can repeat a message; losing one would be worse. A
  post that moves is said again; one planned in the past is not, because the
  owner has just chosen it.
- **Posting (V13-1, FR-PO-\*, [ADR-M20](adr/0020-platforms-behind-one-interface.md)).**
  `posting/platform.ts` is the one interface to a platform, and
  `test/helpers/platform-contract.ts` the tests every platform passes. What a
  platform can do is data in `packages/schema/src/posting.ts`, for the pages too.
  The simulated ones come with `POSTING_PLATFORMS=simulated`; the Studio does not
  start with them next to Telegram or real storage, or next to the keys of a real one.
- **Real platforms (V13-9, FR-PO-1, FR-PO-8, [ADR-M23](adr/0023-real-platforms.md)).**
  `posting/real/` has one file for each, on `fetch` alone. Meta (Instagram, Facebook) and
  Google (YouTube) each switch on with their own two keys. Every fact is from the official
  documents of 2026-12-28; what those leave open is a list in the ADR. The tests
  answer from a local server: no test calls a platform. `posting/sign-ins.ts` keeps a sign-in
  in memory for 15 minutes; `GET /api/accounts/back` is where the companies send the owner,
  and is never logged. The end of a Google sign-in (`refresh_token_expires_in`) is kept in
  `account.ends_at`, from the sign-in or from a renewal that names it, and `ACCESS_WARN_MS` before it
  the owner is told; without a name nothing is guessed. For the owner: [CONNECT-PLATFORMS.md](CONNECT-PLATFORMS.md).
- **Yes and Stop in Telegram (V13-6, FR-NT-3, [ADR-M21](adr/0021-answers-from-telegram.md)).**
  `notify/post-messages.ts` compares the posts with `post_message` every minute and after
  news: a message is open as long as what it says holds. `notify/answers.ts` asks Telegram
  with `getUpdates` and hands each press to `CalendarService.act`, which checks it under
  its locks. After a sleep, posting waits up to 8 seconds for the presses that waited.
  It runs only where the Studio posts.
  What stops a platform (FR-PO-11) is `obstacles` there, one function for the pages
  and for what will plan. Where accounts cannot be connected, no account is missed:
  the owner posts by hand. `ai_label` is set with the accounts.
- **Posting hours (V13-4, FR-PO-3 to FR-PO-5).** `posting/planning.ts` gives a video its
  hour in the transaction that finishes it. It locks the video, then the channel's
  `channel_posting` row, then the posts; so two videos that finish together queue for the
  hours, and the unique index on `post` refuses what the lock would miss. A free hour is
  20 minutes to 28 days ahead, and a post by hand takes one too. Hours are kept as the
  owner wrote them, with the time zone, and become UTC with `Intl`: an hour the clocks
  skip moves on by as much, one that comes twice is the first. `phaseOf`
  (`packages/schema`) reads what a post waits for (a yes, a stop, a late hour, a pause)
  from its state, its hour and the settings; it is not stored, so a changed setting
  holds for planned videos at once.
- **Sending (V13-5, FR-PO-5 to FR-PO-7, [ADR-M20](adr/0020-platforms-behind-one-interface.md)).**
  A schedule runs every minute, and after each change of the owner. For each post it
  compares what is wanted with what the platform has: `nextMove`
  (`domain/sending.ts`) is one pure function that knows no past. `posting/sending.ts` then
  takes one step at a time: a transaction decides and writes the call down (`doing`, with
  a lease of 2 minutes), the call is made with no lock and 30 seconds of time, a second
  transaction writes what came of it, if the lease is still its own. A call that finds more
  than 10 seconds gone since the decision is not made. A `doing` that is left over means:
  look first. Locks: video, `channel_posting`, post, then `settings`, shared, so
  that a Stop comes before a decision or is seen by it.
- **A take-back that is not seen yet.** After its hour is removed YouTube can still show it.
  `takeBack` then answers `not_yet`: the Studio looks again every 5 seconds, for 2 minutes at most
  and only while the old hour is more than 3 minutes away; then it is `stuck`, and the owner is
  told. `remote` stays `scheduled` until then, so no page says that it is back.
- **What a platform has.** YouTube gets a film without an hour, so one whose answer got
  lost stays private for good; the hour is given in a second call, after everything is
  checked again. A post that got no clear answer is asked about, and looked for every
  15 minutes. `not_there` publishes the same upload again, never a second one while the first
  is there. A post whose account was disconnected while the platform had it keeps only
  `remote_at`, with `remote` null and `problem` `unsure`: until 10 minutes after that hour
  only `taken_back` closes the question. Restoring a backup stops all posting: it does not know what went out since.
- **Numbers (V13-7, FR-ST-1, [ADR-M22](adr/0022-numbers-of-posts.md)).** `posting/numbers.ts`
  runs every 10 minutes where the Studio has platforms, so on the live one once a key is set. For each
  platform, one call at a time: a short transaction moves `next_at` on by a lease of 5
  minutes, the platform is asked with no lock and 30 seconds of time, and the answer is
  stored only if `next_at` is still that lease. `nextReading` (`domain/numbers.ts`) counts
  from the post, so a sleep costs one reading. At most 10 in a run and platform. A platform
  is left alone within 10 minutes of a post there, while one is sent or waits, and until
  `numbers_after`. `posting/numbers-read.ts` answers the pages from the database alone.
- **Autopilot settings (V14-1, FR-AP-\*, [ADR-M24](adr/0024-autopilot-settings-and-log.md)).**
  The modes, defaults, ranges and rules are pure and in `packages/schema/src/autopilot/`;
  `apps/studio/src/autopilot/` stores them. Its locks come after
  `settings` and before the queue: the channel's `autopilot_channel` row, then the row of
  `autopilot`. `logDecision` writes in the transaction of the decision.
- **Planning (V14-5, FR-AP-6, [ADR-M28](adr/0028-planning-the-week.md)).** Once the Studio
  listens and then every minute, `Planner.run` reads the facts of all channels, calls the pure
  `plan` and checks again inside `startByItself`. `settleHours` writes the decision of an hour
  that is over, also before a change of the hours; `tellNotices` sends one message. Migration 0043 keeps the last pass, reasons still pending, messages
  for the morning and the need for a yes on sensitive topics. Under
  `/api/channels/:id/autopilot`, POST `/week` takes an optional `change` and `posting`
  in the body and returns `previewWeek` (`WeekPreview`: the free hours, those that are
  taken, the ideas and what the week needs of the AIs) without saving or starting work. POST `/pick`
  takes `hour`, `decision`, `title` and `topicId` (null for an own idea) and runs the planner;
  a topic that would not be made is refused with the reason, and nothing is kept. `decision`
  is the number of the latest line of the log about that hour (null: none), without
  `topic_asked`, which decides nothing. Every view, note and Telegram button of an hour
  carries it, and `hold` in `planner.ts` compares it under the channel's lock for every answer
  about an hour, so an older one never wins over a newer decision. "You see it before it
  goes out" (`topic_asked` when it was asked, `seeFirst` when it was chosen; read as one,
  `wasPromised`) belongs to one topic for one hour: another topic there does not
  take it over, and the same one has it again when the owner comes back to it.
- **Pages (V14-8, FR-AP-1, FR-AP-6, [ADR-M30](adr/0030-autopilot-replaces-global-auto.md)).**
  `web/autopilot-channel.tsx` holds one draft for `/autopilot/:id` and `/autopilot/:id/week`;
  the week is asked for that draft, and Save sends the mode, all settings and the state the
  draft was made from. After a `409` the draft stays, what is stored is shown beside it, and
  the owner keeps theirs or takes that. Only Save and "Switch it on" save, and the latter
  only with the week of exactly these settings. A draft left to connect an account or set
  the hours waits in `sessionStorage`; any other way out asks.
  "Another topic" and "Leave it empty" are there only for the plan that holds: the channel
  is on and nothing is unsaved.
  `/autopilot/guardrails` shows what always holds and the limits for all channels.
- **Choosing topics (V14-4, FR-AP-7).** `autopilot/topics.ts` reads the stored facts
  (`topicFacts`), `autopilot/topics-choose.ts` ranks them (`chooseTopics`, pure: no clock, no
  database). Titles are untrusted: a list of words in several languages and a look for orders to
  an AI can only add the sensitive mark, never remove it. A repeat is found by the AI's subject,
  and by the words of both titles. A subject that is too wide leaves out a good topic; one that
  is too narrow lets a repeat pass if the titles differ too. An area counts only if the channel
  has at least two. Words are compared whole, except in scripts without spaces.
- **Stop, pause and daily maximum (V14-2, FR-AP-2, FR-AP-3,
  [ADR-M25](adr/0025-one-stop-and-one-start.md)).** `startByItself` is the only way anything
  begins for the Autopilot. A Stop holds the jobs of what began before it when the worker asks
  for one (`jobs/lanes.ts`), and stops posting through `posting_stopped` and `paused`. Whoever
  begins something calls `readStops` first: it shares the row of `settings`, which every Stop
  changes.
- **Checks that act (V14-7, FR-AP-3, FR-RD-4,
  [ADR-M26](adr/0026-checks-that-act.md)).** `judge` (`autopilot/checks.ts`) decides in the
  transaction that saves a result; `checksOf` reads what a video waits for. `Repairs`
  (`autopilot/repairs.ts`) runs after it and every minute, and starts the one repair through
  `startByItself`. A post with a broken film ends as `failed` with `broken_film` in
  `Sending.claim`, before any call. A film with a fault after its repair goes through
  `videoFailed` like a step that failed, so three in a row pause the channel.
- **The daily view (V14-9, FR-AP-8, [ADR-M29](adr/0029-the-daily-view.md)).** `autopilot/day.ts`
  works out from the plan and the stored readings what the page shows. `notify/autopilot-messages.ts`
  compares the same with `post_message` every 5 minutes and after an answer, writes a row before
  it sends, and sends nothing in the quiet hours; an advisory lock lets one process do it at a
  time. `autopilot/day-view.ts` reads the view once for all windows: one query makes a print of
  what it is made from, and only another print, a minute on the page (5 for the count in the
  menu), or the next hour or last moment for an answer reads it anew. With 5 channels of 365 videos the count is 1 query and the whole 49. `web/autopilot-stop.tsx` is the one Stop
  behind every button.
- **One yes (V14-6, FR-AP-5, [ADR-M27](adr/0027-one-yes.md)).** `planByItself`
  (`autopilot/one-yes.ts`) gives a finished video of the Autopilot its hour. `standingsOf`
  (`autopilot/standing.ts`) says whether its posts may go out; `Sending.claim`, the calendar
  and the messages ask it each time. The answers are `OneYes`, under the locks of the calendar.
  `markTold` counts a message only after Telegram took it; `markAsked` makes a question bind.
  `test/autopilot-yes-acts.test.ts` plays stories in any order against the one rule.
- **Statistics (V13-8, FR-ST-2, [ADR-M22](adr/0022-numbers-of-posts.md)).** `domain/statistics.ts`
  compares each post with the others of the same platform and account, at the greatest age
  (2, 3, 7, 14 or 28 days) that at least 10 of them share; the views at that age lie between
  the readings within 36 hours of it. Views per day are the differences between readings,
  spread evenly over the time between them, on the clock of the channel's posting hours. When
  a platform takes views back, the readings before count no more than the later one, so no
  day is negative. A day is shown once every post in its first four weeks is read past its
  end. A posting hour needs 5 videos, and "better" or "weaker" two thirds of them. The pages
  (`web/video-statistics.tsx`, `web/channel-statistics.tsx`) draw their charts as SVG
  (`web/chart.tsx`, no dependency). The browser takes the pictures of the scenes from the
  film (TC-6).
- **Channel pictures (FR-PO-1, TC-6).** The browser copies the profile picture from the
  platform's public address, or draws the simulated one, and uploads it directly
  to a presigned PUT, just like an owner upload. The Studio verifies the size and
  keeps channel-owned brand assets separate from the logo. Storage counts the
  copies and channel deletion removes them. A picture the browser may not read is left
  out: the owner uploads one.
- **Secrets of accounts (FR-PO-2).** AES-256-GCM with a random nonce for each value,
  the version of the key, and the row's id as additional data, so a value copied
  to another row does not open. The key is `POSTING_TOKEN_KEY`
  (`<version>:<32 bytes in base64>`); a new one goes in front, with a comma. Only
  `posting/accounts.ts` seals and opens. A lost key costs a new sign-in per account.
- **The sample workspace (V12-11, FR-UI-7).** Two made-up channels
  (`channel.sample`) with videos at different steps, topics and planned posts,
  written in `samples/content.ts` to the same rules as the real steps. Nothing
  runs in it: everything that could start a job, move a step or send a message
  refuses a sample channel or passes it by (`samples/guard.ts`), so looking
  around uses no agent. It has no files; the pages say so where one would play.
  Removing it deletes its channels with everything in them, its events too, and
  leaves two lines in the activity: added, and removed.

## 6. Step state machine (`apps/studio/src/domain`)

| From                            | Event                                       | To                           |
| ------------------------------- | ------------------------------------------- | ---------------------------- |
| `pending`                       | queued                                      | `running`                    |
| `running`                       | complete, effective mode `manual`           | `waiting_owner`              |
| `running`                       | complete, effective mode `auto`             | `approved`                   |
| `running`                       | fail after retries                          | `failed`                     |
| `running`                       | all agents limited                          | `paused_usage_limit`         |
| `paused_usage_limit`            | resetsAt reached                            | `running`                    |
| `running`, `paused_usage_limit` | owner cancels                               | `failed`, reason `cancelled` |
| `waiting_owner`                 | approve or edit                             | `approved`                   |
| `waiting_owner`                 | regenerate                                  | `pending` (new version)      |
| `waiting_owner`                 | reject                                      | video becomes `rejected`     |
| `failed`                        | owner retries                               | `pending`                    |
| `failed`                        | reject (the owner discards the video)       | video becomes `rejected`     |
| `approved`                      | a step it needs gets a new approved version | `stale`                      |
| `stale`, was approved           | reached again, nothing it uses changed      | `approved` (same version)    |
| `stale`                         | reached again, any other case               | `pending` (new version)      |
| `approved`                      | owner revises: edit (video in progress)     | `approved` (new version)     |
| `approved`                      | owner revises: regenerate                   | `pending` (new version)      |

- Revising an approved step is how a step gets a new approved version once
  later steps exist (FR-PL-6). The steps that need it, directly or not, go
  stale; a job that runs for one of them is for nothing. One exception: a new script leaves a voice that runs or
  waits, and would be made from the same things, as it is.
- **What each step needs and uses (ADR-M16, V12-54).** `STEP_NEEDS`
  (`packages/schema/src/step-order.ts`, as the pages show it too) and `STEP_USES`
  (`src/domain/uses.ts`):

  | Step           | Needs approved        | Uses, of the steps before it                            |
  | -------------- | --------------------- | ------------------------------------------------------- |
  | `research`     | `topic`               | title, topic                                            |
  | `script`       | `research`            | title, the brief                                        |
  | `storyboard`   | `script`              | script; pictures, facts and their sources of the brief  |
  | `voice`        | `script`              | the spoken text, its beats; its lines, if it reads them |
  | `preview`      | `storyboard`, `voice` | title, plan, script, voice, pictures                    |
  | `thumbnail`    | `storyboard`          | what its chosen option uses (`thumbnailFits`)           |
  | `final`        | `preview`             | plan, script, voice, pictures, sounds heard             |
  | `publish_pack` | `final`, `thumbnail`  | title, script, sound credits, the chosen image          |

- **The thumbnail step (ADR-M19, V12-99).** Its contract is
  `packages/schema/src/thumbnail.ts`, its rules in the Studio
  `pipeline/thumbnail.ts`. `THUMBNAIL_STEP` (`thumbnail-switch.ts` beside the
  contract) still turns it off, as in the release before.
  - `POST /api/steps/:id/thumbnail` takes the owner's own actions; each makes a new
    version. A choice, and the title card, are approved at once, with no job. A
    choice can be of an older version, whatever the latest one's state: a job under
    way is stopped.
  - Changed words are a job without an agent (`task.type = redraw`), with the input
    their options were made from. Approved ahead, it opens no gate. A retry does
    what the failed version was asked to do (`sameTask`).
  - Fresh or not is decided by `thumbnailFits`, for the chosen option only, against
    the input it was made from.
  - `stepsOf`: a video that had its final approved before the step goes on without
    one, until a newer storyboard is approved. One that is further back gets the
    step at the next look, at the latest from the repair pass.
  - A pack that differs from its last version only in its cover gets the texts it had
    in its input (`kept`, `sameTexts`): no agent writes. One that was approved with
    them is approved when it is made.
  - A finished video takes these actions until a post of it is out, `sending` or
    `handed` (`notPosted`), and stays `done`: `advance` and the repair pass then move
    its thumbnail and its pack only. A reject is refused, as nothing may discard it.
  - The lists show the JPEG of the last approved version (`chosenImages`).
  - Its page is `src/web/thumbnail.tsx` (V12-101), and `thumbnail-draw.tsx` is the
    one place that draws an option while its words change. The pack, the Videos
    list and the calendar show the chosen JPEG; a video without one, its cover.
    A finished video can still get another thumbnail until one of its posts is
    out (`thumbnail-open.ts`, read from `GET /api/calendar`).
- **`PipelineService.advance`** goes through the steps in order, and starts each
  one that has all it needs approved, those steps' own needs included: nothing
  starts from a step while an earlier one is made again. The storyboard and the
  voice can so be active together. The lock on the video makes two approvals at
  one moment start the preview once.
- **A stale step is kept** (`approved` again, same version, no job, no gate, a
  `step_kept` event) when all of this holds; else it is made again, and in manual
  mode stops at its gate:
  - it was approved when it went stale (`keepable`);
  - its input's used parts equal those of the input it would get now. The
    channel's settings, version numbers, comments and the memory of other videos
    are not compared; a part an older input lacks is a difference;
  - its output fits today's schema, and its files last another day (TRD §9);
  - its agent reads comments and has none open that this version was not given.
    An edit by hand counts as the answer to those that were there before it;
  - for the voice, the owner gave the video no other one since the take.

  An edit by hand keeps the input of the version it was made from, so it is
  compared, and kept, as any other version.

- A new storyboard leaves the voice approved. When the take's file is
  gone or goes within a day, or the take is in an older format, `advance` has it
  spoken again before a preview reads it.
- A video shown at one step (lists, inbox, its own page) shows the one that waits
  for the owner, then one that failed, before the one that runs (`currentStep`).
  Rejecting a video stops the other step's job and settles all its notifications.
- A video can have its own mode for a step (`video.modes`). It can be set
  before the step starts and holds for all its versions; it does not pass a
  gate that is already open.
- The owner's comment on `regenerate` reaches the agent in its input's
  `comment`, followed by the version to change, as the agent wrote it, without
  the worker's files (`agentAnswer`).
- Timecoded comments (FR-PL-9): a new version of `research`, `script`,
  `storyboard` or `preview` gets every open comment in its input's `comment`, each with its
  time, the scene and the words there, then the version to change
  (`revisionComment`). With one open, the owner's own comment may be empty. When
  a stale step is made again, it gets them too, without its old version. They stay
  open until the owner resolves them. The other steps do not read them: they
  have no agent, or, like the publish pack, do not change the video.
- Mode resolution: see PRD FR-PL-4. Implement it as a pure function and test it
  exhaustively.
- Retries: 2 automatic retries with exponential backoff, then `failed`. A
  cancelled job is not retried; the owner's retry starts a new version.
- **A step and its job are saved together (V12-49).** What changes a step also
  sends, ends or cancels its job, in one transaction (pg-boss writes through the
  Studio's own, `fromDrizzle`). The next step starts in the transaction that
  approves the one before it, by the owner or in auto mode, and `research` in
  the one that creates the video. So a stop at any point leaves all of a change
  or none of it. Telegram messages go out after the commit; a stop right there
  loses the message, never the event in the notification centre.
- **A late report** (V12-50): the worker names the `attempt` it was given. When
  that is no longer the job's (pg-boss's retry count + 1), the heartbeat
  answers `409`, `complete` and `fail` answer `ignored`, and nothing changes: no
  event, no retry used. The Studio holds the job's row locked from that check to
  the end of the change, taking the step, scan, take or run first. Between a
  take-back and the next claim the old attempt is still the current one: its
  report counts, and one that ends or pauses the work also ends the job that
  waits for its retry, so a step never has two.
- **A storyboard whose drawings are being made (V12-62)** is one step, `running`,
  with several jobs. `step.draft` holds the valid plan, the scenes still to be
  drawn, and the agent that planned; `output` stays empty, so no gate, page or
  later step sees half a storyboard. Only `lastOutputs` reads the draft.
  - Each drawing that ends takes the locks of the step and puts its scene in the
    draft; the one that leaves nothing to draw finishes the step. Two that end
    at one moment come one after the other.
  - A drawing has its own attempts. When its worker stops, or the job fails,
    that one is made again; after the last try the scene planned instead takes its
    place. So a drawing never fails the step.
  - At a usage limit (V12-80) the drawing is not given up: a new job of it waits
    for the reset, with all its attempts, and the step is `paused_usage_limit`
    with its draft. A drawing still at work then counts all the same. The first
    one that starts after the reset makes the step `running` again.
  - A cancel, a rejected video, or another approved script ends all of them:
    those at work get `409`, those that wait are dropped at the claim.
  - Reports about the plan's job no longer count. The repair pass sends a drawing
    that has no job, and that one only.
  - The status shows one job for the step: the drawing longest at work.
- **Every agent limited: the AI lane waits as one** (V12-61). As long as the last
  job that hit the limits of all agents waits for its `retryAt`, no job of an
  agent starts, for any worker; voice and render go on. It is read from the queue
  at each claim (`agentsLimited`), and ends with the reset, when the owner stops
  that job, or when an agent's job has started since. A channel that uses only
  some of the agents holds nobody.
- **Roll the Studio back only while no job runs.** A Studio from before V12-50
  refuses the `attempt` of a worker that claimed from the newer one, and the work
  of that job is lost: it expires and is made again.
- **One lock order:** the video, then its steps, then what the library keeps
  (sounds by key), then the queue. Whatever changes a step locks its video first
  (`findStep`), so two changes of one video come one after the other and never
  wait for each other.
- A next step that cannot be built from the approved ones (an older format)
  refuses the owner's approval, and names the step to make again. A worker's
  result stays approved whatever goes wrong with the start of the next step: only
  that start is undone (a savepoint). It is tried again after 2, 10 and 30
  seconds (`pipeline/soon.ts`), then left to the repair pass. The log says the
  reason once, not at every pass.
- **A video at a set hour** (V12-65, PRD FR-PL-12, `pipeline/starts.ts`) waits
  while it has a `start_at` and no `started_at`: `advance` starts nothing for it,
  so no pass takes it for one that stands still. The hour is only in this row.
  Every minute, at the Studio's start and with the repair pass, the Studio starts
  each video whose hour has come, however long ago. A start, a move and a discard
  are each an update on the condition that the video still waits, so of two at
  one moment the second changes nothing. `started_at` and the first job are one
  transaction. Archived and sample channels are left alone.
- Its own modes are set when it is created: `auto` up to the preview, `manual`
  for the final.
- **The last night** (`domain/night.ts`) is the last hour that came, and those
  less than 12 hours before it. It compares instants: the Studio does not know
  the owner's time zone, and a change of the clocks moves nothing.
- **The repair pass** (`PipelineService.repair`) runs at the Studio's start and
  every 5 minutes, for what an older Studio or a lost job left behind. In each
  video in progress it sends the job of a `pending`, `running` or
  `paused_usage_limit` step that has none (a pause at its `retryAt`), and starts
  every step that could start and did not (`canMove`): the voice of a video that
  an older Studio left at its storyboard is one. A job that
  waits, is with a worker, waits for a retry, or used up its retries and is not
  noted yet (`media-jobs-failed`) counts as one. It leaves alone the gates, the
  failed and cancelled steps, and archived and sample channels. It looks at one
  video at a time, with the video locked, and passes by one that is locked: two
  passes start nothing twice. Each repair is a line in the log. A `pending` step
  gets its input built anew, once every step it needs is approved.
- The input of a retry or a `regenerate` is built anew, from the video and the
  channel as they are now and the same approved steps (V12-34). A retry keeps
  the `comment` of the version before.
- The voice (FR-VO-11): `video.voice`, or the channel's. Choosing another one
  while the step runs cancels its job and starts a new version; otherwise the
  choice only counts for the next version. Made again in the same voice, a take
  gets the next `seed` when the voice has one (`voiceAgain`), as the same seed
  gives the same take. A saved voice cannot be deleted while a video in
  progress uses it.
- A failure that cannot fix itself has a `cause` and is not retried:
  `app_folder` (the worker cannot read the app's folder), `bad_input` (the input
  does not fit its schema), `worker_setup` (the worker misses a handler or a
  model). It is a fixed list (`FailCause`), so events and Telegram may say it in
  plain words (NFR-5); the error text stays on the step's page. The Studio drops
  a cause it does not know and counts an ordinary failure.
- `topic` is the only gate with no job. The `preview` job names the storyboard
  and voice versions the browser composes (ADR-M10) and places the sound
  effects on them (§7, ADR-M15). A preview from before V12-31 has none; it
  still plays and renders, and gets them when it is regenerated.

## 7. Worker pipeline per job kind

| Job kind            | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Output                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `research`          | AgentRunner; read-only web and repo access                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Brief, with source URLs                                                                      |
| `script`            | AgentRunner, no tools, with the families of `stories.ts` (story shapes, hooks, endings) and what the channel's last videos used. Two runs: the script, then the same agent reads it as a viewer (`scriptReview`) and is told every rule the first version breaks (FR-SC-7). `sums.ts` checks the calculations a script made (`sums`, FR-SC-6): the result within 10 %, every figure from a fact, an assumption it states, or a change of unit. The Studio reads that memory from their latest scripts when the job starts, not when it is queued, so scripts queued together differ too (PRD FR-SC-4). The CTA keyword is used only for an `offer` ending, which needs the owner's comment (FR-SC-5) | Script plus 2–3 hooks, with its story, the kind of each hook and its ending                  |
| `storyboard`        | AgentRunner, with the scene catalogue, STYLE.md, the research's pictures (lines on every tenth, to place things) and the look and scenes of the channel's last videos, read when the job starts. The plan is checked on a guess of the voice, the agent looks at stills of it once, and corrects it: 5 runs at most, mostly 3, and the last plan that breaks no rule is kept (FR-SB-7). Then a `drawing` job for each drawing it asks for (FR-SB-6), two runs each (a third when a list of changes is of no use, V12-67). The worker's log says what each run used                                                                                                                                   | Validated storyboard plan; the Storyboard (§4.3) is composed from it and the voice (ADR-M10) |
| `voice`             | TTS / clone (V1-27b), again at a fitted speed when the take misses the STYLE.md pace (V1-29a), then the FFmpeg polish chain (PRD FR-VO-2; gaps cut to 0.2 s), then whisper.cpp; a 360 ms beat at each section change; Rhubarb for a channel with an avatar (V11-02b)                                                                                                                                                                                                                                                                                                                                                                                                                                 | Audio asset plus word timings and words per minute; mouth cues with an avatar                |
| `preview`           | The sound effects (V12-31): AgentRunner chooses the moments, the worker's sound library proposes recordings, AgentRunner chooses among them; 2 runs, 3 when it searches again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | The versions to compose, and the placed sounds                                               |
| `final`             | `@remotion/renderer` renderMedia without sound, in parts, **one tab per browser** (V12-38, below), then the mix of the voice and the preview's effects, then an FFmpeg loudness check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | MP4 asset                                                                                    |
| `publish_pack`      | AgentRunner for texts, the chosen thumbnail as cover (`cover`, PNG and JPEG) or renderStill for a title card, zip **without the MP4** (the MP4 is downloaded separately, so it is not stored twice). The Studio sends the CTA keyword only when the script asks for it. With `kept`, the texts stay and only the files are new; `write` names what an agent still writes beside them (FR-PP-2)                                                                                                                                                                                                                                                                                                       | Zip asset                                                                                    |
| `thumbnail`         | AgentRunner: three ideas, then the same agent sees them drawn, large and at 120 px, corrects them and chooses one (FR-PL-1). Two runs, a third only for a rule still broken; `redraw` runs no agent. Below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `trend_scan` (v1.1) | Fetch the sources, then AgentRunner scoring                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Topic list                                                                                   |
| `style` (v1.2)      | FFmpeg and whisper.cpp measure each reference video, then AgentRunner writes the rules from the measures and contact sheets                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | A style guide, and what each reference measured                                              |

Every job runs in its own temporary working directory, deleted afterwards.

One tab per browser (V12-38, V12-51): at most four browsers (half the
cores), each taking the next missing scene in one tab (§8). With a continuous
presenter, or without a usable store, they draw the whole film in equal parts.
Never raise Remotion's `concurrency` above 1: it draws in several tabs
of one browser, and Chrome 158 on macOS then photographs some frames before
all their blocks are there, or without a whole label. It fails nothing and
shows as a flash; 59 of the 1,763 frames of a film had it, more when macOS
gives the worker less power. Two drawings of that film in single tabs, cut at
different places and one of them at low priority, are the same on every
frame. Stills (`remotionStills`) follow the same rule.

What a viewer would notice (V12-46, PRD FR-RD-4): once a final has passed §8,
`apps/worker/src/checks` looks at the MP4 itself, in about 5 s on the Mac.
whisper.cpp transcribes it, voice and effects together, and the transcript is
compared with the script; every frame is measured at 108×192 for a dead
picture, an empty one and missing blocks; the effects are compared with the
voice under them, and the phrases with each other. The limits come from the
films the owner accepted. The findings go in `FinalOutput.checks`. A check that
cannot run is left out of `ran` and named in the worker's log ("final times",
`unable`); the final is kept. A finding with `redo` is a fault, and names the step
that caused it. `FinalInput.check` says that the Studio asking
knows the field, so the worker can be updated first.

Whether the film is broken (V14-7, ADR-M26): before that, `checks/broken.ts` reads
the whole MP4 once with FFmpeg, in 1 to 2 s, every damaged packet an error, as
108×192 grey frames and 8 kHz sound. Broken is: an error (`unreadable`); fewer
frames than the storyboard, or no sound at the last word (`cut_off`); more frames,
or sound over 1 s longer (`length`); 1 s of black, one flat dark colour with a
small label at most (a dark scene that waits for its words has light and grain); a scene whose frames have
next to nothing in them, from its first word on if it waits for one (`missing_scene`); 1.5 s under −50 dBFS while the voice
speaks (`silent`). The result is `FinalOutput.broken`, empty for a whole film.
The 42 finals of 2026-12-28 stay far from each limit: every one had its exact
frames, no black, and 0.4 s of quiet inside speech. A film
that could not be measured fails the job, which is tried again.

The text check (V12-47) cannot read the pixels, so the film reports its texts
while it is drawn: `ReportedVideo` (`packages/scenes`) logs, every 5 frames, each
text on the page with its box, its size, how much of it is visible, its colour
and whether it is a caption, fine print (`data-source`, `data-fine-print`) or the
scene's own. `remotionRender` hands the samples on (`onTexts`); one that fails is
only a warning in the browser. `checks/texts.ts` finds a text under 28 px, gone
sooner than 300 ms and 90 ms a word, less than 85 % visible, or under a caption
for two samples (a third of a second); what is behind a text is read in the film
at half its size (contrast under 2.5; not for a letter alone, as on a drawn key).
Text that is being typed and numbers that count are not timed. The four checks together take 6 to 10 s on the Mac.

Where a final's time goes (V12-42): the worker writes one log line per `final`,
"final times": the downloads, each time the film was drawn (how busy the
computer was, each part, the join), the mix, the check and the upload, in
seconds. It also has the message of a first render that failed, which the
second try hid, and every wait of more than 10 s for one frame, with its number
(`render-times.ts`).

What it showed: every part was evenly slow, with no frozen frame. launchd ran
the worker as `ProcessType` Standard, whose timers macOS delays, so Chrome drew
a frame every 50 to 140 ms instead of every 16. As Interactive, the same film
takes 40 s instead of 122 s. The Mac has no fan: five films in a row went from
39 to 59 s, so a final after long work is slower. Linux in a container on the
same Mac (8 cores, `chrome-headless-shell`) took 105 to 132 s
(`spikes/render-linux`): the render stays on macOS.

Several channels (V11-03, PRD §7 v1.1): videos of different channels run at
the same time. Each step's input is built from its own channel when the step
is created (language, voice, pace, caption style, avatar and presenter,
brand kit, platforms, CTA keyword, agent order), and every asset a job
uploads belongs to its video and channel. In each lane, a video is finished
before the next one starts (V12-41,
`domain/priority.ts`): a voice test goes first, then the style guides and trend
scans, which are short, then the steps, the later step first; jobs of the same
rank go oldest first. A drawing and a thumbnail go before a storyboard and after a
preview: each finishes a video before the next one starts. A storyboard has two
drawings at most, so what waits behind them waits for two jobs, not for a stream of
them. Automatic retries and the return from a usage limit keep the rank. A video that waits (a gate, a retry, a limit) lets the others go on.

Lanes (V12-61, ADR-M17, `domain/lanes.ts`): jobs of different lanes run side by
side, in one worker.

| Lane     | Jobs                                                                                   | At once |
| -------- | -------------------------------------------------------------------------------------- | ------- |
| `ai`     | research, script, storyboard, drawing, preview, thumbnail, publish pack, trends, style | 3       |
| `voice`  | voice, voice tests                                                                     | 1       |
| `render` | final, pictures                                                                        | 1       |

- One script, one storyboard, one preview and one thumbnail at a time in a channel:
  each reads what the channel's last videos used when it starts. The jobs behind a
  waiting one pass it. Drawings read none of that: those of one or of two videos run side
  by side, and the next storyboard starts once the plan is saved.
- A job that is not like the others of its kind has a mark on its label. A thumbnail
  that is only drawn again (`/redraw`) waits for no other one and for no usage
  limit. A pack with a chosen cover (`/cover`), or with the texts it had (`/kept`,
  which waits for no usage limit), waits for a worker that says `takesCover`, and a
  thumbnail for one that says `makesThumbnails`. A final waits for one that says
  `measures` (V14-7).
- The places are settings of the worker: `WORKER_AI_PLACES` (0 to 4),
  `WORKER_VOICE_PLACES` and `WORKER_RENDER_PLACES` (0 or 1); with 0 it leaves the
  lane to another worker. `WORKER_LANES=off` is one job at a time, of any kind.
- What jobs share in the worker is used by one at a time: the sound library
  (`sounds/library.ts`) and the browsers of the stills (`remotionStills`). A
  download that another preview may still choose is not deleted. Each log line
  of a job has its `jobId`.

The voice's pace (V1-29a, from the owner's review on #42): the Studio sends
the STYLE.md pace rule ("195–230 words per minute"; 180–220 when STYLE.md has
none) and the word where each script section starts. The worker speaks once;
if the take's rate, counting the beats to come, is outside the range, it
speaks again at a speed that scales only the speech (the cut pauses do not
scale), clamped to Kokoro's natural 0.8–1.5. Sentence ends keep ≈ 0.2 s; the
pause nearest each section change is drawn out to 360 ms with digital
silence, under FR-VO-2's 0.4 s.

Tech words (V1-29b, from the same review): `apps/worker/voice/lexicon.json`
maps words to Kokoro phonemes per language. English uses misaki's inline
pronunciations (`[word](/phonemes/)`). French goes through espeak, which has
none, so the voice script phonemizes the text around each listed word and
puts in the word's phonemes itself (_git_ /ɡit/, not "jee"). A key with two
or more capitals (`JSON`, `ES`) matches only as written; any other key
matches in any case. Captions keep the script's spelling: only the speech
changes. `voice/phonemes.py <lang> <text>` shows what Kokoro will say.

The owner's clone (V1-27b, ADR-M7, from T1/T2): the voice job downloads
the channel's `voice_sample` assets, converts them to 24 kHz mono WAV, and
picks a 10 s reference clip (the window with the most speech that starts and
ends in a pause). In English, by default (`delivery: native`, FR-VO-4),
Kokoro's `am_michael` speaks the script one sentence per line, fitted to the
pace as above; Chatterbox voice conversion then gives each sentence the
owner's timbre. With `delivery: clone`, and always in French (FR-VO-3),
Chatterbox speaks the script directly, sentence by sentence. In French the
engine reads the tech words respelled (`FRENCH_RESPELLINGS`: _git_ →
"guite", _commit_ → "comite"); captions keep the script's words. Chatterbox
has no speed setting: when the take misses the pace, FFmpeg `atempo` changes
its tempo once, by the same fitted factor, and the polish chain runs again.
The clone runs in its own uv project (`apps/worker/clone`), on `macos-gpu`
only; a `linux-cpu` worker fails such a job with a clear message. Its models
come from one pinned commit of `ResembleAI/chatterbox`
(`pinned_models.REVISION`), fetched once by `fetch_models.py`; the job then
runs with `HF_HUB_OFFLINE=1`, so it never downloads or changes a model
(SEC-1). The project overrides Chatterbox's exact pins that carry known
advisories (torch, torchaudio, Pillow, transformers, diffusers, safetensors)
and excludes Gradio, which only Chatterbox's demo apps use.

The research's visuals (V12-22, FR-RS-2): the agent answers with `visualIdeas`,
and `collectVisuals` turns them into `visuals` and `leftOut`. It tries at most
22 ideas, of them 5 pages and 3 clips, three at a time, for 6 min at most, and
a failure never fails the brief. `sourceFile` reads the licence and the author
from the API of Wikimedia Commons, NASA or Openverse; a file from anywhere else
is left out. Images keep 2560 px at most and 320 px at least on their shorter
side; under 600 px (`isSmallPicture`, V12-36) they are for a card only, which
`sharpIssues` checks. Clips keep their first 30 s, without sound. Openverse
answers about 10 anonymous searches a day (seen on 2026-12-26), so the agent
starts with Wikimedia Commons. A page is pictured as a phone shows it (430 × 860 at
3×), scrolled to the quoted words, whose places are stored as parts of the
picture (`highlights`) for the scenes to come; pictures of the page that did not
load are hidden. Logos come from Simple Icons
(ADR 0012), by exact name, from the whole set. Assets have the kind `visual`.
The rule on children (V12-53, `NO_REAL_CHILD`) is in the research and
storyboard prompts, not in code: it is the agents' judgement. A clip reaches
the storyboard as 6 frames over its length (up to 30 s), so a child who comes
only between two of them is not seen.

The directed voice (V12-21, FR-VO-10, ADR-M7): the library voice `aiden`,
engine `qwen3`. The script step writes `moods` and `pauses`, one per sentence of a section;
the Studio cuts the narration into lines (`scriptLines`: the sentences of one
mood in one breath, up to 16 words, never across a long pause or a section) and sends them as `lines`. The worker gives each line one base
direction (`BASE_DIRECTION`) plus its mood, with its plain numbers in words
(`spokenNumbers`: written in digits they came out flat; the captions keep the
digits), speaks it `TAKES` = 4 times, and whisper.cpp hears every take in one
run. `pickTakes` keeps the takes
within 3 points of the best-understood one, then the one nearest the approved
voice (`distance`): its usual register, no shouted peak, a range of 8.5–14
semitones, not rushed. A line whose best take is still far from it is spoken
again, up to `RETAKES` = 2 times. The picked takes are joined at one level with the pause the script asked for
(`PAUSE_MS`, never the same length twice in a row, except `hold`: a fixed
480 ms, about 0.6 s in the take and above the longest `long`, V12-70; a long pause inside a line
is drawn in, not cut to one length; `rest`, about two seconds, once at most, is the
silence after the strongest moment: the storyboard and the sound prompts are told where it is), and `atempo` plays them at 1.1×, moved
between 1× and 1.2× only as far as the edge of the pace. The polish is its own (`polishGently`): a slower, lighter compressor, then
one gain and a limiter to −14 LUFS, because `silenceremove` and `loudnorm`
made every pause alike and halved the loudness range. The section beats do
not apply. `askedGapMs` in the output is the longest pause asked for, the one
exception to `VOICE_TARGETS.maxGapMs`. A text without moods or pauses (an
older script, the Voice Lab) gets the base direction alone and pauses that
follow its sentences. It runs
in its own uv project (`apps/worker/directed`, Apple silicon only), offline,
with the model at a pinned revision fetched once by `fetch_models.py`; a
worker without the model, or a `linux-cpu` one, fails the job as
`worker_setup`. About 3 min per 60 s of audio on the Mac, up to 6 when lines
are spoken again; 7 GB of memory at the peak.

The ending (V12-40, V12-56): `scriptLines` marks the `cta` section as
`closing`, one line whatever its sentences. `CLOSING_PAUSE_MS` replaces
the script's pause there (about 0.5 s between words at the usual tempo).
The guessed take counts it too, and the cut follows the closing words.
The worker gives the ending `CLOSING_DIRECTION` instead of
the base one, and `distance` puts off a take that ends more than 2 semitones
above its usual pitch (`endSt`). Measured on six kinds of endings, 4 takes
each. The words matter most: a bare question climbed 8 semitones, the same one
after "So, what about you?" none; the script prompt asks for such a turn, and
`repeatIssues` refuses one that opens like a recent video's.

The sound effects (V12-31, FR-SD-1 to FR-SD-3, ADR-M15): the `preview` job
composes the Storyboard as the browser will, so every time is real.
`momentsPrompt` asks for a few moments (one per 7 s at most, one per 15 s in a
sober video), each on a spoken word; `readMoments` keeps them 1.2 s apart, with
one big hit at most. A moment names its scene by id; one that names it by its
kind, as a comment does (`journey`, `journey@2`), is read when only one scene
that may be asked about is meant, by the word it falls on if several are of
that kind (V12-59). The rest are dropped and counted (`unknownScene` in the log
line "sounds of the preview"). `apps/worker/sounds` (its own uv project, offline) then
proposes up to 18 recordings for each: the 10 a listening model (CLAP, at a
pinned revision) hears closest to the words, two per collection at most, and 8
by title. Its score only orders them, it never refuses or accepts one: in the
owner's listening tests it did not tell "fits" from "almost". The agent chooses
up to three, the best first, or gives other words for one second search.
`movements` places the small sounds of transitions and landings, at most 9 a
minute, from the sets in `movement.json`, in an order that is the video's own.

A sound that goes on (V12-39, `goesOn` on a placed sound): a `stretch` the
agent puts on no word starts with its scene and lasts as long as it, up to
10 s, whatever length was asked (`readMoments`). `levelOver` in the schema is
the one place that says how loud a sound is at a moment; the preview and the
mix both ask it. Under the voice, such a sound is never above an ordinary one
(−8 dB, then −4.7); it comes up to its own level over 350 ms, and stays low in
a pause under 0.7 s, or it would pump. Previews made before V12-39 have no `goesOn`
and play as they did.

V12-60 (`sounds/levels.ts`): placement decodes the current take and the cut
choices that could cover speech, reusing local cuts and downloading kept
recordings as needed. It shares the final sound check's 100 ms speech windows,
3 dB clearance and 200 ms threshold. When a choice would be flagged, placement
lowers the shared `gainDb` enough to pass with 1 dB of margin at the threshold,
within the existing gain range. The strictest choice sets the gain; swapping
uses it immediately in both players. The final still checks the saved gain.

The closing breath (V12-56): the same sound agent runs can choose one quiet,
continuous sound specific to the subject or place, outside the ordinary
moment and hit limits. It starts about a second before the last word ends,
peaks in the breath and fades out about 1.4 s into the closing words. The rise
and fade are in the cut file and it plays as a `goesOn` sound. Other effects
stay clear, and a sound already running through the breath takes precedence.
The owner can swap, silence or ban the recording. With no fitting recording
or when silenced, the breath is a short plain pause.

The breaths before a reveal (V12-70): `breathWindows` gives each `hold` of the
script a window that starts as the closing one and ends 400 ms after the next
word starts, two at most, under the reserved ids `hold-breath-1` and
`hold-breath-2`; cut, level, fades and precedence are the same. Other sounds,
the movement ones too, are kept out only up to the reveal word: one that starts
from 100 ms before it stays, and may sound under the fade. A window needs one pause per sentence in its section, a gap of 700 ms at
most (an older take's `hold` is longer: none), and no overlap with another.
They do not count towards the moment limit.

Kept sounds (V12-55, FR-SD-6): a `preview` job gets `before`, the last preview
that has sounds (with the owner's choices) and the plan, script and take it was
composed of, where the owner left a comment it did not read, and the files that
are deleted or expire within a day (only the Studio knows). Not when the owner
asked for the version. As with `drawn`, a worker says `keepsSounds` in its
claim; one that does not gets the job without it. The worker (`sounds/keep.ts`)
composes both and matches scenes by content, never by id or place: format,
props, side and words, and a length within 400 ms or 10 %. A sound of a matched
scene keeps its recordings and choice and moves with its word, or else with the
start of its scene; a voice made again that moves a word across a cut changes
both scenes. A movement sound of a shot that comes in also needs the same scene
before it. Kept files are named again, not uploaded again. A recording that
plays and is banned or gone is chosen anew; a silenced sound stays silent. The
agent is asked only about the other scenes, told what stays, and gets what is
left of the limits; with no such scene it does not run. The closing breath
stays when the scenes from the one it starts in to the end, and the pause, are
unchanged; the breath of a `hold` when the scenes it sounds over, and its pause,
are.

`sounds.py cut` writes each recording from its attack to where it dies away, at
one reference level (its loudest 0.4 s at −12 LUFS, peaks at −1 dBFS), so a
level in dB means the same for every file. `SOUND_LEVELS` and `MOVEMENT_DB` are
measured on the pilot the owner approved. `underVoice` turns the effects down
by 4.7 dB while the voice speaks. The preview plays each file by itself with
these gains; `mixTrack` adds the same files with the same function for the
final, then brings the whole to §8. Only a usage limit pauses the step; any
other failure gives `noSounds` and a preview without effects.

What the owner's choices teach (V12-32, FR-SD-4) is one global `library_item` of
the kind `sfx` per recording: its key is the sound's id, its `meta` is
`SoundMemory` (what it was heard as, whether it is banned), and it has no asset,
as the recordings stay with the worker. `keepSounds` adds them when the final is
approved. `inputAtStart` gives a `preview` job the bans, the channel's last 8
videos' sounds and the kept ones: `sounds.py find` leaves out the first two and
adds a kept one that is nearly as close as what it found; `pickMovements` puts
recent ones last. A swap or a silence is the gate's `edit`, a new approved
version; the Studio refuses one that changes more than `chosen` (`samePreview`).
A ban is saved at once.

What the library lacks (V12-33, FR-SD-5): the moments of the second search, four
at most, are also looked for on Wikimedia Commons (`sounds/online.ts`), within
the limits of §10.2: four searches and eight downloads a moment, one at a time, 2
min in all. `usable` keeps free, short recordings, and leaves out scores and
words read aloud. `sounds.py add` hears each one and refuses what is silent, is
speech or music, or is not close to the words asked for; the agent then chooses
among them and the library's. The agent gives plain titles for it, as the
names it asks a library for are too precise. Only titles are searched
(`intitle:`): the search of
whole pages nearly always answers that it is too busy. When this one does too,
it is asked again twice, then the moments stay silent. A download waits in the library's `online` folder, as a clean copy
of 20 s at most, and no other video is offered it. `sounds.py settle`, at each
preview, keeps those the owner approved and deletes the banned ones, those no
preview uses, and those not approved within 30 days. `soundCredits` gives the
publish pack who to name; `withCredits` writes it under each text.

The library is a folder of the worker (`SOUND_LIBRARY`, by default
`~/media-sounds`), installed once with `install.py`: the files, what is known
of each (source, licence, page) and what the model heard. The sounds are free
for commercial videos but may not be passed on as sounds: they are never in
Git, in an image or in a page, and never used to train a model.

Voice settings (V12-07a, FR-VO-7): `VoiceConfig.settings` in
`packages/schema/src/voice-settings.ts`, all optional. A voice without one
sounds as it did before. The Studio and the worker refuse a setting the voice
does not have (`SETTINGS_OF`) and a value outside `VOICE_RANGES`.

| Setting             | Voices                       | What it changes                                                                                               |
| ------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `speed`             | all                          | Kokoro's speed; `atempo` for a direct clone and a directed voice. It replaces the fit to the channel's pace   |
| `pauseMs`           | all but directed             | The gap the polish chain cuts to (default 200 ms)                                                             |
| `warmth`, `clarity` | all                          | 1.5 dB per step around 250 Hz, 1.25 dB per step around 3.5 kHz, on top of the chain's own EQ                  |
| `noiseReduction`    | all but directed             | `afftdn` strength in dB (default 12, never 0)                                                                 |
| `words`             | all                          | Whole words, in any case, spoken as the owner spells them; they win over the lexicons. Captions do not change |
| `reference`         | clones                       | The one sample the reference clip comes from                                                                  |
| `baseVoice`         | native delivery              | The Kokoro voice under the owner's timbre (default `am_michael`)                                              |
| `expressiveness`    | direct clone                 | Chatterbox `exaggeration`, 0.2–0.8 (50 is its default, 0.5)                                                   |
| `stability`         | direct clone                 | Chatterbox `temperature`, 1.1–0.5 (50 is its default, 0.8)                                                    |
| `seed`              | direct clone, directed voice | Another take with the same settings (default 0)                                                               |

`voice_test` (V12-07a) speaks a text of at most 400 characters through the
same code as the `voice` job (`speakTake`), without word timings or lip sync.
It uploads two `voice_take` assets: the polished take, and the speech before
the polish. `speechKey` names everything the speech depends on; a new take
with the key of an earlier one gets that speech in its input and only runs
the polish again, so a change of tone takes seconds with a clone too. A take
is fitted to the pace of the channel that uses the voice, or to the default
one. `loudnorm` cannot raise a take of a second or two whose peaks are at the
ceiling, so a take that misses the target gets gain and a limiter afterwards.
Test takes expire with their audio, after 14 days; a failed take, which
has none, is deleted at the same age by the daily job.

`trend_scan` (PRD FR-TP-2, V11-01) fetches with worker code, not with an
agent: Hacker News (the free Algolia HN API), GitHub (the search API:
repositories created in the last 7 days, by stars, since GitHub has no
trending API), Product Hunt (its public feed), YouTube
search (the Data API, only when the worker has the optional
`YOUTUBE_API_KEY`) and RSS/Atom feeds. Subreddits were dropped (V11-01d):
Reddit refuses requests without an API login; migration 0005 removed them
from saved channels and scans. Each request is https only, with a
15 s timeout, at most 2 MiB, a generic user agent and no credentials; one
failing source is reported and the scan goes on. Candidates whose keys
(normalised URL, normalised title) the channel already used or was shown are
dropped first. An agent with **no tools** then scores what is left (fit with
the channel first, then momentum, then whether it fits 90 s and can be
checked) and answers with candidate indexes only, so every topic is a
fetched item and its link is never written by the agent. At most 10 topics.

The same run marks each topic (V14-4, FR-AP-7, `packages/schema/src/topic-mark.ts`): sensitive or
not, a reason, a short English subject and area, and which entries of the "never about" list it
touches. It also marks up to 60 other texts the Studio asks about: own ideas, videos without a
subject, topics without a mark. They never cause a run of their own. A mark that is missing or
cannot be read is "unsure" and never fails the scan. The worker sends marks only to a Studio that
asked (`input.check`); an older worker refuses that input, so the worker is updated first.

The Studio starts one scan per live channel with topic sources every day
(`TREND_SCAN_CRON`, UTC, default `30 5 * * *`, `off` to disable) and when the
owner asks. A channel has at most one unfinished scan. The exclude list is the
keys of the channel's videos, all used topics (even after deletion) and
suggestions from the last 30 days;
when the result comes back, topics seen since the scan started are dropped
again. The owner's list is the newest finished scan's topics, best first. A
topic becomes a video as a URL topic (FR-TP-1), or is dismissed, which the
owner can take back; either way no later scan offers it again.

The thumbnail (V12-100, PRD FR-PL-1, FR-PL-8, ADR-M19): `ThumbnailImage` of
`packages/scenes` draws an option from twelve layouts (`THUMBNAIL_LAYOUTS`), in
the look and accent of the video, 1080×1920, as the page and the worker do.
The agent names pictures and crops; the code turns the names into ids and
writes the credit of a picture whose licence asks for one. `thumbnailIssues`
holds the rules of an option: the words fit their places at a size that reads in
a grid, inside the middle square, with a contrast of 4.5 or more, and each
number is said in the video. The worker adds the rules of three: other layouts,
pictures and words, and a choice that has not the layout of the channel's last
two. It measures the contrast of words on a picture on the drawn image. Taste, a
cliché, an ending given away and a real child who can be recognised stay with the
agent, in its prompt and when it looks. Each option goes up as a PNG and a JPEG,
each under 8 MB. When the usage limit comes in the second run, three options that
break no rule are kept; otherwise the step waits for the limit.
Measured on six videos with Claude Opus 5.6 at medium effort, two runs each:
about 100 to 120 s for a video made alone (the agent 73 and 83 s, the rest is
drawing); 16,000 to 47,000 new input tokens, 36,000 to 85,000 from the cache and
3,000 to 9,000 output tokens. Changed words (`redraw`) take 3 to 4 s and no
agent.

STYLE.md from reference videos (PRD FR-CH-3, FR-CH-5): the owner uploads 3 to
5 videos in the new-channel wizard or on the channel's page, and asks for a
`style` job. The worker downloads them into the job's folder, one by one.
FFmpeg measures each one (shots, visual changes, loudness), whisper.cpp
measures the speech, and contact sheets of one frame every 0.5 s go to
AgentRunner as read-only images. A video of more than 5 minutes is refused.
The agent writes 15–25 rules, each with a number, a never-do list and how the
references differ; a rule with no number is dropped. Only this guide and the
measures go back to the Studio: no transcript, no frame. The guide waits for
the owner (`decision` null), who uses or dismisses it; the channel's STYLE.md
changes only then. A new run takes the place of a guide that still waits. The
references are third-party videos: private, deleted after 14 days (§9), never
in Git and never in a channel's archive. The guide stays when they are gone.
The same code runs on local files, without the Studio, as
`node apps/worker/dist/main.js style --out <file> <3–5 videos>` (needs
`ffmpeg`, `ffprobe`, `whisper-cli` and `WHISPER_MODEL`).

## 8. Output specification

- Video: 1080×1920, 30 fps, H.264 (yuv420p, `+faststart`), AAC 48 kHz
  stereo, −14 LUFS integrated (±1), true peak ≤ −1 dBTP.
- Safe zones: one config per platform (px margins: top, bottom, left, right);
  captions and key text MUST stay inside the intersection of the channel's
  platform safe zones (`safeZoneFor`: the largest margin on each side).
  Measured on 2026-12-27 on an iPhone, 402 × 874 points, where the app enlarges
  a 9:16 video and cuts its sides off. Covered → margin, in px of the video:

  | Side   | Instagram      | YouTube Shorts | TikTok (not measured) |
  | ------ | -------------- | -------------- | --------------------- |
  | Left   | 97 (cut) → 120 | 45 (cut) → 90  | 90                    |
  | Right  | 190 → 195      | 156 → 160      | 150                   |
  | Top    | 75 → 260       | 216 → 260      | 260                   |
  | Bottom | 377 → 420      | 170 → 420      | 420                   |

  Top and bottom stay as they were (2026-12-27): the captions
  are good at this height, and it leaves some room for the row of buttons that
  Instagram adds to some posts (476 px). What each app draws is in `SCREENS`
  (the Studio's `platform-ui.tsx`).

- **The words of the scenes (V12-98)** keep the same margins, from the video's
  own zone. The right margin counts from `BUTTONS_FROM` (860 px) down; above it
  only the cut does, as wide on the right as on the left. Grounds, pictures,
  cards and shapes still fill the frame. `clear.tsx` in the scene library does
  the fitting for every scene: `useRoom` says what is clear at a height, under
  the scene's camera and in a presenter's window, and `largest`, `blockFor` and
  `stacked` find the lines, the place and the size at which the words are
  largest. `test/clear.test.ts` measures every scene a new video can use in a
  real browser: example, short, long and one-word texts, each style, over its
  whole time, with and without a presenter. A new scene is measured without
  being added.

- Captions keep their place and size, and only a group too wide for the margins
  shrinks, at the same line breaks, down to 40 px (`caption-fit.ts`, by the real
  widths of Inter's letters). Headline captions, above the buttons, only start
  at the left margin. A final keeps the zone in its own input.
- Length: 30–90 s. Scene duration defaults to 1.5–6 s; STYLE.md may tighten it.

### Reusing the pictures of a final (V12-51, FR-RD-2, FR-RD-4)

**Drawing ahead (V12-64).** With a new preview after storyboard and voice
approval, the Studio sends one optional `pictures` job unless the channel
has a continuous presenter. It starts only when no voice or voice test is
running and no final is waiting. The render lane serves one job at a time.
A final drops its own waiting job and waits for one already drawing.
A new input version, discard or cancellation stops the work. The worker
logs a failure. There is no retry, repair, step change or owner alert.

The worker draws the silent film with the same settings, text samples and
keys as the final. Before keeping parts it checks the video stream against
§8, the exact frame count and the same picture and text checks as the final.
The final joins usable parts, draws any missing scenes and still mixes and
checks the film in full.

A part owns the frames from the scene's rounded start up to, but excluding,
its rounded end. Its first 300 ms can also show the preceding shot. The
worker keeps one silent H.264 transport stream per scene, each independently
encoded from a keyframe. The longest missing shots go first. Remotion's
`combineChunks` copies the streams in film order without re-encoding. Its
fixed chunk length is only for audio. A stream-copy remux aligns both kinds
of video timestamps to the exact frame clock. Sound is mixed for the full
take and muxed once. A continuous presenter always uses the whole-film path.

The key covers the actual scene bundle and fonts, renderer version, OS release, encoder options, dimensions,
frame rate, absolute bounds, scene references with versions and props, the
overlapping shot, both chosen entrances and direction, brand, avatar, look,
safe zone, captions, words and cue times. It includes the caption groups
that can cross a cut and the preceding words a cue can use. The worker serves
the exact pictures and clips it hashed from a private job copy of the bundle.
A renewed storage URL changes nothing. Each part includes its text samples
with absolute frame numbers. Incomplete samples prevent reuse.

The worker uses a private directory (mode 0700, worker UID) under the
configured `WORKDIR_ROOT`, by default its temporary directory. On opening
the store it removes unfinished writes and entries aged 14 days. It evicts
the oldest entries first to stay within 5 GB. Each write uses a temporary
file then a rename. A checksum covers the key, samples and video together.
Missing or damaged records are drawn again. If every part exists, the parts
are only joined, and no browser opens: the pictures were drawn ahead or only a sound changed (V12-59). The
Studio sets `redraw` in the final's input, only for a worker that says it takes
it, when the job starts: true, so that everything is drawn again, when the
owner asked for a new final (`step_regenerated`) and none has been made since,
a retry included. Without the field (an older Studio) a film with every part
kept is drawn whole, as is the second try after a failed render.
The worker, for pictures drawn ahead and for a final, saves new parts only
after the video passes its validation and both the picture and the text check
ran without a picture finding (V12-69). A failed validation or a picture
finding evicts all of the film's parts, including the ones it reused. A text
finding keeps them: a text comes from the storyboard, so drawing it again gives
the same; for a glitched drawing the owner asks for a new final, which draws
everything again (`redraw`). Unavailable or disabled checks skip new cache
writes; pictures drawn ahead are then evicted. A store failure costs only
reuse.

## 9. Storage and TTL

| Asset kind                                              | TTL class              | Object key prefix |
| ------------------------------------------------------- | ---------------------- | ----------------- |
| `voice_sample`, `brand`, `library`, `channel_export`    | `keep` (owner deletes) | `keep/`           |
| `thumbnail_jpeg`                                        | `keep`, with its video | `keep/`           |
| `reference`, `voice_take`, `frames`                     | `14d`                  | `ttl-14d/`        |
| `final`, `publish_pack`, `visual`, `sound`, `thumbnail` | `60d`                  | `ttl-60d/`        |

- **Location:** Cloudflare R2. Use one private bucket per environment:
  `media-staging` and `media-prod` (❓ OWNER may rename). Object key:
  `<prefix><channelSlug>/<assetId>`.
- **Expiry:** R2 lifecycle rules delete objects under `ttl-14d/` and `ttl-60d/`
  by age. A daily Studio job deletes the `asset` rows whose `expires_at` has
  passed. Only explicit deletions, abandoned uploads and letting a kept
  film go remove `keep/` objects.
- **Freeing (V12-94).** `POST /api/storage/free` uses the locks, the test for
  shared files and the queue of the video deletion below, but keeps the videos,
  their steps and their texts. Under the video locks it refuses the whole list
  if one video is in progress, has an unposted post, or has a kept film.
  Planning takes the same lock and refuses a new plan once the film is gone.
- **Keeping (V12-94).** Rules delete by prefix, so a kept final is copied inside
  the bucket (`CopyObject`, TC-6) to `keep/<channelSlug>/<assetId>/<uuid>`.
  1. Commit the new key to `object_deletion`: an orphan is always queued.
  2. Lock that queue row, copy, and compare the size of the copy.
  3. In one commit, point the asset row to the copy (class `keep`, no expiry),
     take the new key out of the queue, and queue the old one.
  4. Delete the old object; the daily sweep retries.
     The sweep skips locked queue rows, so it never deletes a copy being made.
     Letting go is the same move to `ttl-60d/`: the bucket counts an object's age
     from its copy, so the film gets a full 60 days again. The cover and the pack
     are not kept: they expire as usual.
- **Video deletion (V12-92, FR-UI-8).** Check posts under the video lock.
  Lock videos in ID order, then steps, then cancel all their live queue jobs,
  including retries, pictures and drawings. Only assets owned by those videos
  qualify. Keep any UUID mentioned by a remaining step (input, output or
  draft), video topic or voice, library item (file or metadata), channel
  brand, avatar or voice, avatar or voice version, voice sample, take, blind
  test, channel reference or style input. Even UUIDs in stringified props
  count. Shared assets lose the video link and retain their original TTL.
  Library drawings, recording sources and bans survive independently of
  temporary cuts. The cascade removes steps, comments, runs and events.
  Write a channel-only owner event without content. The used topic loses
  its video link and keeps its keys. Deleted videos leave recent history.
- **Channel deletion (V12-93, FR-CH-6).** One request, four stages, each
  committed on its own so that no lock lasts as long as the whole:
  1. Mark: `archived_at` and `deleting_at`, under the channel's row lock alone.
     Creating a video, a scan or a style run holds that row, so each is over
     before the mark or sees it and is refused. Nothing takes the mark back.
  2. Stop: lock its videos, then their steps, cancel their jobs, fail the steps
     that run and discard the videos in progress. No approval, late report,
     set hour or repair pass moves a discarded video. Then lock, stop and
     delete its scans (with their topics) and style runs.
  3. Delete its videos, 20 at a time, by the video deletion above. The calendar
     check is the caller's, so planned and posted ones go.
  4. In one commit: library items, the channel, the voices the owner ticked,
     and the files left that only it used, by the same test for shared files.
     Files in its folder that a deleted video left to another one count too.
     Its events go; one `channel_deleted` line stays.

  A stop at any stage leaves the channel marked, out of the pickers, with a page
  that only offers to go on; asked again, all stages run on what is left.
  **Locks:** stages 2 and 3 never lock the channel. Stage 4 locks what is locked
  before its channel elsewhere (library items, scans, style runs), then the
  channel, then voices, then files. A ticked voice another channel took in the
  meantime stays. The recordings of a deleted voice go when nothing else uses
  them; its finished takes and blind tests do not count as a use. The sample
  workspace keeps its own removal and shares stage 4.

- Commit exclusive object keys in `object_deletion` with the row changes.
  Delete from the bucket after commit and retry outstanding batches in the
  daily sweep. A key stays queued until a successful delete at least a day
  after registration, covering signed PUTs still in flight. Late reports for
  missing steps are ignored, new uploads refused and heartbeats return 409.
- **Capacity guard:** the Studio tracks the total `bytes`, and sends a Telegram
  alert at 8 GB (80% of the free tier). Measured on
  2026-12-27: about 60 MB per video, of which the final is about 49 MB, kept 60
  days. Two videos a day settle at about 7 GB, close to the alert; three a day
  pass the free 10 GB. The Storage page projects the total from what the last 14
  days made and is still stored; it says nothing before two weeks of videos.
- **Bucket CORS:** allow `GET` and `PUT` from the Studio origins only (prod and
  staging hostnames).
- **Presigned URLs** are valid for at most 15 min, and are never logged
  (NFR-5).
- The Studio is stateless (no volume), so the shared app chart needs no change.

### Database backups (FR-BK-1, FR-BK-2)

The Studio checks on startup and every five minutes. It takes a fresh backup
when the newest size-checked copy is at least 24 hours old or none exists.
The Studio streams a compressed PostgreSQL 17 custom archive from a temporary
file to the same private bucket under `backups/`. It verifies the size after
upload and checks the size reported by the bucket when reading backup status.
After a successful upload, the Studio removes only its own backup objects
older than 14 days. Bucket lifecycle rules and CORS are managed separately.
The Settings storage meter and the Storage page measure media assets. Database copies use space
in the same bucket.

The Telegram alert is measured from the first check or the most recent good
backup. Its state is recorded in PostgreSQL so it survives a Studio restart
or a bucket outage. A bad dump, upload or size check leaves prior copies
available. See [ADR-M18](adr/0018-daily-database-backups.md).

#### Restore a database

Download a backup object from the private bucket to a secure local directory.
Choose a copy whose size in bytes matches the number before `.dump` in its
name.
Create a fresh PostgreSQL 17 database and role for the recovered Studio. Keep
the target unused while restoring. With `PGHOST`, `PGDATABASE`, `PGUSER`
and, if needed, `PGPORT`, `PGPASSWORD` or `PGSSLMODE` set in the environment
for that target, run this from the directory with the downloaded file:

```sh
docker run --rm --network <restore-network> \
  -e PGHOST -e PGPORT -e PGDATABASE -e PGUSER -e PGPASSWORD -e PGSSLMODE \
  --mount "type=bind,source=$PWD/<downloaded-file>,target=/backup.dump,readonly" \
  media-studio:local dist/main.js restore-database /backup.dump
```

Use a Docker network that can resolve and reach the target. For a deployed
Studio, use its image in place of `media-studio:local`. The command checks for
existing relations and restores the schema and data in one transaction. It
restores with the target role's ownership and permissions. Point the Studio
at the restored database after the command succeeds. Keep the existing bucket
configuration to use the files referenced by the restored rows.

## 10. Hosting, stages and platform integration

### 10.1 Stages

|                   | Local stage (now)                                                                                                                                                                                                                                                                       | Production stage (later)                                                           |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Studio + Postgres | Docker Compose on the owner's Mac (M5, 24 GB)                                                                                                                                                                                                                                           | M1 cluster (SM-Forge platform), namespace `media-prod` (and `media-staging`)       |
| Worker            | **Native macOS**, under the dedicated user `media-worker`, as a launchd service, `WORKER_RUNTIME=macos-gpu` (MLX/Metal)                                                                                                                                                                 | Homelab K3s (another org owned by the owner), container `WORKER_RUNTIME=linux-cpu` |
| Media             | MinIO container until CP-1, then R2 bucket `media-dev` (V1-28)                                                                                                                                                                                                                          | R2 buckets `media-staging`, `media-prod`                                           |
| Secrets           | Until CP-1: none needed. Local-only containers use non-secret dev defaults written in the Compose file (for example the local Postgres password), never reused anywhere. From CP-1: Infisical project `media`, env `dev`, injected with `infisical run --env=dev -- …` (no `.env` file) | Studio: Infisical `media` staging/prod. Worker: the other org's secret manager     |
| Access            | `localhost` only                                                                                                                                                                                                                                                                        | Netbird                                                                            |

- **Local secrets (V1-28):** the Studio runs with
  `infisical run --env=dev --path=/media-studio` and the overlay
  `compose.r2.yaml`. The native worker runs with `--path=/media-worker`, a
  folder that holds only `WORKER_TOKEN` (the same value), so the worker never
  sees the storage keys (TC-3). `node dist/main.js storage-check` checks the
  bucket: the presigned round trip, CORS from the Studio and the TTL rules.
  **Done (V1-28b, 2026-12-23):** the Studio runs on R2 `media-dev`; the
  project id is in `.infisical.yaml` (not a secret). The R2 token is scoped
  to objects, so it may not read the bucket's lifecycle rules: `storage-check`
  reports them `unreadable`, and they are checked in the dashboard.
  `node dist/main.js notify-test` sends one Telegram test message.
- **When to move to production:** the owner decides; the usual trigger is
  wanting 24/7 auto mode. The local stage is **not** production-identical, on
  purpose.
- **Runtime abstraction:** voice, transcription and encoding engines choose
  their backend from `WORKER_RUNTIME`. Code paths MUST work on both runtimes;
  CI tests `linux-cpu`. Phase 0 measures both (§12).

### 10.2 Security of the local native worker

- The worker MUST run as the macOS user `media-worker`: its own home folder, no
  read access to the owner's home, its own `claude` and `codex` logins.
- Every agent run MUST:
  - use its own temporary working directory
  - be sandboxed by the CLI, writing only inside that directory
  - get only the tools its job kind needs

  Verify the sandbox and permission flags against the installed CLI versions.

- **AR-2, closed on 2026-12-23 by T6 ([T6](phase0/T6.md)):** the
  worker now runs only as `media-worker`. The record below stays for history.
  Until the end of v1 the `media-worker` user did not exist, and the worker
  ran in the owner's account. **Owner decision (2026-12-22), temporary,
  accepted risk AR-2:** live web research is enabled there already (V1-26a).
  A web page could carry instructions aimed at the agent (prompt injection),
  and the agent can read what the owner's account reads. Mitigations that
  stay in place: research agents get read-only tools plus web fetch and
  search, never a shell or write access; each run has its own temporary
  folder; the worker holds no storage or database credentials (§4.2).
  Trend scans (V11-01, §7) are inside AR-2 too: worker code fetches public
  sources, and the agent that scores them has no tools at all.
  The move to `media-worker` closes AR-2 at the end of v1 (V1-26b).
- **What the worker opens on the web (V12-22, FR-RS-2):** the research agent
  names pages and files, so their addresses are untrusted. The owner allowed
  it on 2026-12-24 within these limits, all in `apps/worker/src/visuals/`:
  - **Public addresses only.** https on port 443, no address in digits, no
    login in the address. The name is resolved once, every address found must be
    public, and the connection uses the checked address (`publicLookup`), so a
    name cannot change its answer in between. Each redirect is checked again.
  - **The browser has one way out:** `guardedProxy`, a proxy on this machine
    that applies the same check to every tunnel, 80 MB a page. Scripts, frames
    and redirects all pass there; WebRTC may not go around it.
  - **A fresh, empty browser for each page:** a profile in the job's folder,
    deleted after it, Chrome's own sandbox on, downloads refused, driven over a
    pipe with no debugging port. It says who it is, and never answers a
    "are you human" page: such a site is left out.
  - **Images, videos and page pictures only,** known by their first bytes, at
    most 40 MB and 300 MB, and re-encoded by FFmpeg, which may open that one
    file only (`-protocol_whitelist file`).
  - **Sounds from Wikimedia Commons only (V12-33, FR-SD-5),** through the same
    `PublicWeb`: 15 MB at most, known by their first bytes, under a licence its
    API states, and copied by FFmpeg under the same rule.
- **The daemon (V1-26b, ADR-M11):** `apps/worker/launchd/` holds the plist,
  `start.sh` and `install.sh`. launchd runs the worker as `media-worker` at
  boot (`com.sm-forge.media-worker`). With no Keychain, it signs in to
  Infisical as a machine identity that can read only the project
  `media-worker`; the `claude` CLI gets `CLAUDE_CODE_OAUTH_TOKEN`. On
  `macos-gpu` the worker logs once whether the voice engine reaches the GPU
  (`node dist/main.js gpu-check` does the same on demand).
- **T6 PASS (V1-26b, [T6](phase0/T6.md)):** from the daemon, Kokoro computes
  on the GPU (a voice job in 14.4 s). An agent job and research on live
  sources also ran as `media-worker`, and that user cannot enter the owner's
  home.
- **Self-update (V12-12, ADR-M13):** before a claim the worker notices a new
  commit on `main`; from then on no lane starts a job, and once the jobs at work
  are done it stops; launchd starts it again, and `start.sh` first runs
  `update.sh` (fast-forward, install, build), before it reads any secret. A
  failed update keeps the version that worked. The log's `worker started`
  line has the commit. The file `~/.config/media-worker/no-self-update`
  switches it off.

- **Staying awake (V12-65, PRD FR-PL-12, `awake.ts`):** on macOS the worker runs
  `caffeinate -i -w <its pid>`, one at most, while a job runs and for 3 minutes
  after it, so that the Mac does not sleep between two steps or before a job's
  automatic retry; and until the instant of `x-awake-until`: 5 minutes after the
  last hour that comes in the next 12 hours, or after the end of a usage limit in
  the same 12 hours that paused a video started this way. It needs no `sudo` and changes no
  setting. It ends with the worker, however that ends; when it cannot start, the
  log says so once and the work goes on. It holds off idle sleep only: **closing
  the lid still puts the Mac to sleep.** A limit that
  ends later, or that paused any other video, does not keep the Mac awake.

### 10.3 Production worker (homelab K3s)

- **Image:** built by SM-Forge CI (multi-arch) and published publicly as
  `ghcr.io/sm-forge/media-worker`.
- **Deployment state:** a **private** repo in the other org pins the image
  digest. Renovate there opens update PRs. **No fork** of the source.
- **Release:** a tag `media-worker/vX.Y.Z` builds and pushes the image only. There is
  no `-cd` dispatch, because the deployment repo lives in the other org. This
  needs a release workflow variant ⏳ (at the production stage).
- **Resources:** one job at a time (`WORKER_LANES=off`), memory limit about 6Gi. Phase 0: the render
  peaks at 1.2 GB and Kokoro at 4.2 GB; a Chatterbox clone does not fit on CPU
  (the production gap in `docs/phase0/README.md`).
- **Volume:** a PVC for the model cache and Codex's `auth.json`. The file is
  writable because Codex refreshes it; the secret only seeds it.
- **Claude login:** `CLAUDE_CODE_OAUTH_TOKEN`, created with `claude setup-token`.
- **NetworkPolicy:**
  - ingress: deny all
  - egress: DNS; internet except `10.0.0.0/8`, `172.16.0.0/12`,
    `192.168.0.0/16` and `100.64.0.0/10`; plus the platform's Netbird
    peer `/32`. The IP is allowed here because the repo is private.
- **Netbird:** the homelab VM peer gets a policy to the platform group on TCP
  443 only. The VM receives the DNS zone `s.mustapha.fyi`. Nothing goes from the
  platform to the homelab (platform ADR 0008).
- **Accepted risk AR-1:** other pods on the homelab VM can reach the Studio UI
  (no auth in v1). The owner accepted it on 2026-12-22. Revisit when the
  homelab runs untrusted workloads. No Proxmox firewall rule is needed.

### 10.4 Platform procedure, split (approved by the owner)

Confirmed intake answers for the `project` phase: `project.name=media`;
`project.description="Personal studio that produces short vertical videos from
a topic"`; `project.environments=[staging, prod]` (Infisical also has `dev`,
used locally only); `project.repoLayout=mono`.

| Step (`add-a-project.md`)                                                                                                                               | When             | Who                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ------------------------------------- |
| 1. Add `media` to the org custom property `project`                                                                                                     | now              | agent, after the owner's explicit yes |
| 2. Infisical project `media` with envs `dev`, `staging`, `prod`                                                                                         | now              | owner                                 |
| 4. Public mono-repo `SM-Forge/media` from `template-service-typescript` (properties `project=media`, `repo-kind=service`, topic `project-media`; Sonar) | now              | agent, after the owner's explicit yes |
| 3. `gitops/projects/media/project.yaml` (namespaces, database)                                                                                          | production stage | agent (platform PR)                   |
| 5. DNS records                                                                                                                                          | production stage | owner                                 |
| Service intake for `media-studio` (draft below)                                                                                                         | production stage | agent + owner                         |

**Names (R0-06, decided 2026-12-22 under the documented default; the owner may
override).** Service names are unique across the org (platform `naming.md`), so
both carry the project prefix:

| Thing           | Studio                                                                                      | Worker                                                  |
| --------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Service name    | `media-studio`                                                                              | `media-worker`                                          |
| Source path     | `apps/studio`                                                                               | `apps/worker`                                           |
| Image           | `ghcr.io/sm-forge/media-studio`                                                             | `ghcr.io/sm-forge/media-worker`                         |
| Git tag         | `media-studio/vX.Y.Z`                                                                       | `media-worker/vX.Y.Z`                                   |
| Infisical path  | `/media-studio/<KEY>`                                                                       | none: the worker holds no platform secrets (TC-3, §4.2) |
| Database / role | `media_media_studio`                                                                        | none (TC-4)                                             |
| Hostnames       | `media-studio.media.<baseDomain>`, staging `media-studio.media.<stagingLabel>.<baseDomain>` | none (no inbound, TC-3)                                 |
| Deployment      | `media-studio-cd` repo, ArgoCD apps `media-studio-staging`, `media-studio-prod`             | the other org's private repo (§10.3)                    |

The macOS user that runs the native worker is also named `media-worker`
(§10.2); it is a local account, not a platform name.

Service intake draft for `media-studio` (to confirm at the production stage):
`typescript`, `sourcePath=apps/studio`, exposed, port `8080`, `/health`,
database `true`, memory `256Mi / 384Mi`.

**Platform changes needed at the production stage:**

| ID   | Change                                                                                                                                                                                                                                                                                                                                                     | Who                 |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| PC-1 | R2 buckets `media-staging` and `media-prod`, with lifecycle rules, CORS and a scoped token (`media-dev` is created now)                                                                                                                                                                                                                                    | owner               |
| PC-2 | Infisical `media` staging/prod, `/media-studio/`: `WORKER_TOKEN`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, for a group also `TELEGRAM_USER_ID` (whose answers count), `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ENDPOINT`, `POSTING_TOKEN_KEY`, `META_APP_ID`, `META_APP_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. Never shown to agents | owner               |
| PC-3 | Platform ADR: "an SM-Forge workload running outside the platform (homelab K3s, other org), pull-only, shared image"                                                                                                                                                                                                                                        | agent (platform PR) |
| PC-4 | Netbird policy and DNS distribution for the homelab VM peer (§10.3). Do not weaken any other policy                                                                                                                                                                                                                                                        | owner               |

## 11. Non-functional requirements

| ID    | Requirement                                                                                                                                                                                                                                                                                                                                       |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NFR-1 | Studio memory ≤ 384Mi under normal use (TC-6)                                                                                                                                                                                                                                                                                                     |
| NFR-2 | Final render of a 60 s video ≤ 10 min on `linux-cpu`. Measured in Phase 0 (T4): 69.5 s on `linux-cpu`, 171 s on `macos-gpu`; 45 s there for 59 s of film since V12-38                                                                                                                                                                             |
| NFR-3 | All steps on auto, from topic to publish pack, ≤ 60 min per video, excluding usage-limit pauses. Measured on the first auto run (V1-25, results on #42): ≈ 7 min per video on `macos-gpu` with a stock Kokoro voice (5 videos in 35 min, one worker). Phase 0 estimates: ≈ 10 min on `linux-cpu` (Kokoro), ≈ 16 min on `macos-gpu` with the clone |
| NFR-4 | A worker restart loses no work: heartbeat expiry re-queues jobs, and jobs are idempotent (§4.2)                                                                                                                                                                                                                                                   |
| NFR-5 | Logs are JSON on stdout. MUST NOT log secrets, prompts at info level, voice data or tokens (platform rule 13)                                                                                                                                                                                                                                     |
| NFR-6 | Auth readiness: every `/api/**` route except `/health` passes through `apps/studio/src/api/auth.ts`, a no-op in v1. MUST NOT scatter auth checks                                                                                                                                                                                                  |
| NFR-7 | Multi-user readiness: domain tables carry no user assumptions beyond the single owner. v2 may add `owner_id`; do not add it in v1                                                                                                                                                                                                                 |

## 12. Phase 0: feasibility tests

- **Where:** in `spikes/`. These are throw-away tests; production code never
  imports them.
- **Record:** each test writes its results to `docs/phase0/T<n>.md`: command,
  tool versions, runtime, peak memory, wall time, verdict.
- **Runtimes:** every test runs on `macos-gpu` (the owner's Mac, native,
  owner's account, trusted inputs only). T1a and T4 also run on `linux-cpu`:
  a Docker container capped at 4 CPUs and 6 GB, approximating the homelab VM.
  ⏳ A final check on the homelab VM itself happens at the production stage
  (PR-05).
- **No blocking owner step.** Objective gates are checked automatically. The
  report (P0-05) is posted for the owner to read when they like. Only a failed
  objective gate needs the owner.

| ID      | Test                                                                      | When               | Pass criteria                                                                                                      |
| ------- | ------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------ |
| T5      | Agents: 10 script→storyboard runs per CLI                                 | Phase 0 (P0-02)    | ≥ 9/10 validate on the first or second try; the measured usage projects to 2 videos/day within Pro and Plus limits |
| T4      | Render: a 60 s motion-graphics storyboard built from 6–8 prototype scenes | Phase 0 (P0-03)    | ≤ 10 min on `linux-cpu`, recorded on both runtimes; no out-of-memory                                               |
| T1a     | Voice engines with **stock voices**, EN and FR                            | Phase 0 (P0-04)    | ≤ 5 min of generation per 60 s of audio on `macos-gpu`; recorded on `linux-cpu`; samples kept outside Git          |
| T6      | Worker as the `media-worker` user under launchd, with the GPU (§10.2)     | End of v1 (V1-26b) | Voice generation runs on the GPU from that context. **PASS** ([T6](phase0/T6.md))                                  |
| T1 / T2 | The owner's clone: EN approaches (FR-VO-4) and FR polished (FR-VO-3)      | After CP-1 (V1-27) | The owner says "would post" in a blind listening test                                                              |
| T3      | Avatar: 2D SVG character + Rhubarb + Remotion                             | v1.1 (V11-02)      | Mouth sync within 1 frame; the owner approves the look. Sync **PASS** ([T3](phase0/T3.md)); look pending (#44)     |

**Exit of Phase 0 (P0-05):**

- An engine shortlist (draft ADR-M7). ADR-M7 became final after T1/T2
  ([record](phase0/T1-T2.md)).
- NFR-2 and NFR-3 get their measured values, per runtime.
- The production gap is recorded: whether `linux-cpu` is enough, or the
  production stage needs a GPU option (decided at that stage).

## 13. ADR backlog (project ADRs go in `docs/adr/`; platform ones in the `platform` repo)

| ID      | Decision                                                                                                                                                                                                                        | Status                                                                  |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| ADR-M1  | LLMs through the CLIs on subscriptions, behind AgentRunner. ⏳ Verify the terms for commercial use; assume API keys are needed if the product is sold                                                                           | Accepted: [0001](adr/0001-llm-through-cli-subscriptions.md)             |
| ADR-M2  | Worker: pull-only, no DB access; native `macos-gpu` in the local stage; in production, the homelab K3s through the other org's process, with the image shared (not a fork)                                                      | Accepted: [0002](adr/0002-pull-only-worker.md) (and PC-3)               |
| ADR-M3  | Storyboards are data, scenes are versioned code; no ad-hoc scene code during runs                                                                                                                                               | Accepted: [0003](adr/0003-storyboards-are-data-scenes-are-code.md)      |
| ADR-M4  | React over Angular, because Remotion Player is React-only                                                                                                                                                                       | Accepted: [0004](adr/0004-react-for-the-studio-web.md)                  |
| ADR-M5  | Media in Cloudflare R2 (free tier), with TTL through lifecycle rules and presigned URLs only; never in Git or on a cluster volume; channel export includes settings and bundled files                                           | Accepted: [0005](adr/0005-media-in-r2.md)                               |
| ADR-M6  | Job queue in Postgres (pg-boss), no Redis                                                                                                                                                                                       | Accepted: [0006](adr/0006-job-queue-in-postgres.md)                     |
| ADR-M7  | Voice stack: Kokoro for library voices, Qwen3-TTS for the directed one, the owner's clone with Chatterbox on `macos-gpu`                                                                                                        | Accepted: [0007](adr/0007-voice-stack.md) (V1-27, T1/T2)                |
| ADR-M8  | Mono-repo. Revisit triggers: a part needs different visibility (for example private paid features), its own owner or team, or becomes its own product. Extraction with `git filter-repo`, made cheap by the enforced boundaries | Accepted: [0008](adr/0008-mono-repo.md)                                 |
| ADR-M9  | Local-first stage on the owner's Mac (not production-identical, on purpose); production when 24/7 auto mode is needed                                                                                                           | Accepted: [0009](adr/0009-local-first-stage.md)                         |
| ADR-M10 | The storyboard job outputs a plan (scenes, sections, durations, props); timings and captions come from the voice, and the Storyboard (§4.3) is composed at preview                                                              | Proposed: [0010](adr/0010-storyboard-plan-before-voice.md)              |
| ADR-M15 | The preview is a job: the worker places the sound effects, the browser plays them, and the final mixes the same files itself                                                                                                    | Accepted: [0015](adr/0015-sounds-are-placed-at-the-preview.md) (V12-31) |
| ADR-M16 | Steps depend on what they use: the storyboard and the voice both follow the script, and a new version redoes only the later steps that use what changed                                                                         | Accepted (V12-54, `docs/adr/0016-steps-depend-on-what-they-use.md`)     |
| ADR-M17 | Lanes: voice, AI and render jobs run side by side, from one queue filtered at the claim                                                                                                                                         | Accepted: [0017](adr/0017-lanes.md) (V12-61)                            |
| ADR-M19 | The thumbnail is a step that ships in two releases: the first reads it, the second makes it                                                                                                                                     |
| ADR-M20 | Every platform behind one interface, sending in two halves, tokens sealed, films by link or by the worker                                                                                                                       | Accepted: [0020](adr/0020-platforms-behind-one-interface.md) (V13-1)    |
| ADR-M24 | The Autopilot: a mode and what the owner changed, and a log of kinds                                                                                                                                                            | Accepted: [0024](adr/0024-autopilot-settings-and-log.md) (V14-1)        |
| ADR-M25 | One Stop for everything, and one way for the Autopilot to start                                                                                                                                                                 | Accepted: [0025](adr/0025-one-stop-and-one-start.md) (V14-2)            |
| ADR-M26 | Checks that act: a broken film is blocked, a fault repaired once, a doubt asked                                                                                                                                                 | Accepted: [0026](adr/0026-checks-that-act.md) (V14-7)                   |
| ADR-M27 | One yes for a finished video, kept as what was shown                                                                                                                                                                            | Accepted: [0027](adr/0027-one-yes.md) (V14-6)                           |
| ADR-M28 | How the Autopilot gives a video its hour                                                                                                                                                                                        | Accepted: [0028](adr/0028-planning-the-week.md) (V14-5)                 |
| ADR-M29 | The Autopilot's daily view, and one message for each matter                                                                                                                                                                     |
| ADR-M30 | Autopilot replaces "Global auto"                                                                                                                                                                                                | Accepted: [0030](adr/0030-autopilot-replaces-global-auto.md) (V14-8)    |

## 14. Testing requirements

| ID   | Requirement                                                                                                                                                 |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TS-1 | Unit tests (Vitest) for mode resolution, state transitions, TTL rules and library resolution, with 100% branch coverage on `src/domain`                     |
| TS-2 | Contract tests: every storyboard invariant in §4.3; every scene's `propsSchema` against its default props                                                   |
| TS-3 | Scene snapshots: `renderStill` at fixed frames, compared with stored PNGs within a pixel-diff tolerance. Updating a snapshot needs an explanation in the PR |
| TS-4 | AgentRunner adapters are tested against **recorded** CLI outputs (fixtures), including the usage-limit case. CI never calls a real CLI                      |
| TS-5 | The company CI pipeline (lint, tests, coverage, SonarCloud quality gate, gitleaks) MUST pass; it MUST NOT be weakened                                       |

## 15. Documentation map

Do not create docs outside this map without an ADR. Decided 2026-12-22.

| File                                             | Audience            | Purpose                                                                                                                                                                                                                  | Created               |
| ------------------------------------------------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------- |
| `docs/SPEC.md`                                   | Owner (human first) | Summary of PRD + TRD                                                                                                                                                                                                     | done                  |
| `docs/PRD.md`                                    | Agents              | What and why; requirement IDs                                                                                                                                                                                            | done                  |
| `docs/TRD.md`                                    | Agents              | How; it also holds architecture, data flow, the plain-English model (§1–§3) and the approved stack (§2)                                                                                                                  | done                  |
| `docs/adr/NNNN-*.md`                             | Agents              | One decision per file (company ADR format); the backlog is in §13                                                                                                                                                        | as decisions are made |
| `docs/ROADMAP.md`                                | Agents              | Rules, the **handover block** (Now / Next / Waiting / Last session), owner checkpoints, milestones. **Tasks are not here**                                                                                               | done                  |
| GitHub Issues + Project "SM-Forge Media"         | Agents + owner      | **Source of truth for tasks:** one issue per task, milestones M0–M5, labels (`owner-action`, `checkpoint`, `phase0`, `ai-regression`, `area:*`), dependencies                                                            | done                  |
| `AGENTS.md` + `CLAUDE.md` (a pointer)            | Agents              | Conventions; hard constraints (links to §1); definition of done; dependency rule (TC-7); every commit carries a `Co-Authored-By:` trailer naming its model (Claude **and** Codex); rollback = platform `release-flow.md` | at repo creation      |
| `.github/pull_request_template.md`               | Agents + owner      | Verification checklist, filled in on every PR                                                                                                                                                                            | at repo creation      |
| `.claude/settings.json` deny rules, `CODEOWNERS` | Tooling             | Enforce the constraints instead of only describing them                                                                                                                                                                  | at repo creation      |
| `docs/ENV.template.md`                           | Agents + owner      | Each Infisical path, explained in plain English. **Never values**                                                                                                                                                        | done (V1-25)          |

**Not created, and why:**

| Not created                                                        | Covered by                                                                       |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| BUGS                                                               | GitHub Issues with the label `ai-regression`; lessons go into AGENTS.md as rules |
| DIFFS                                                              | Git history and merged PRs                                                       |
| MODELS                                                             | Commit trailers                                                                  |
| ROLLBACK                                                           | Platform `release-flow.md`                                                       |
| DEPENDENCIES                                                       | The lockfile + TC-7                                                              |
| CONSTRAINTS, CHECKLIST, FLOW, MENTAL-MODEL, ARCHITECTURE, HANDOVER | Merged into the files above                                                      |
