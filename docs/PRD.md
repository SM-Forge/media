# PRD — SM-Forge-Media

```yaml
doc: PRD
audience: AI agents (Claude Code, Codex). Human summary: SPEC.md
version: 0.2
date: 2026-12-22
owner: Mustapha-Smail   # sole product owner and approver
companion: TRD.md       # how; this file is what and why
status: APPROVED at CP-0 (2026-12-22). ⏳ PHASE0 items wait for the Phase 0 results (TRD §12)
```

## 0. Rules for agents reading this file

- **MUST**, **MUST NOT**, **SHOULD** and **MAY** follow RFC 2119.
- Each requirement has an ID. Cite it in commits, PR descriptions and tests
  (`Implements FR-PL-4`).
- `Release:` tags each requirement. Implement only what the current release
  covers (see ROADMAP.md once it exists).
- `⏳ PHASE0` means the requirement depends on a Phase 0 result. **Do not
  implement it** until TRD §12 records that result.
- `❓ OWNER` means the owner decides. **Do not choose for them.** Ask, or leave
  a TODO that references the ID.
- If a request conflicts with this file, stop and report the conflict. Do not
  resolve it silently.

## 1. Product summary

A single-user studio that produces vertical short videos from a topic, through a
fixed pipeline of steps with optional human approval gates. Users: the owner
only (v1). A commercial multi-user product is a possible future (v2+). Design
for it where §6 says so; do not build for it.

## 2. Glossary (use these exact terms in code, UI and docs)

| Term         | Definition                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------ |
| Channel      | One brand identity in exactly one language, posting to a set of platforms                  |
| Brand kit    | A channel's palette, fonts, caption style, logo, CTA keyword                               |
| STYLE.md     | A channel's measurable style rules, plus a never-do list, derived from reference videos    |
| Library      | A store of reusable items. Two scopes: `global` and `channel`                              |
| Library item | A scene, font, icon, music track, sound effect, caption style, palette or prompt           |
| Scene        | A parametrised Remotion component from the library (TRD §4.4)                              |
| Storyboard   | JSON data describing a video as a timed list of scenes, plus captions and audio (TRD §4.3) |
| Step         | One stage of the pipeline for one video (§3.3)                                             |
| Gate         | The point after a step where the step waits for the owner (manual mode)                    |
| Mode         | `manual` (stop at the gate) or `auto` (pass the gate automatically)                        |
| Global auto  | An owner setting that forces `auto` on every step                                          |
| Publish pack | The final deliverable: MP4, cover image, per-platform post text, hashtags                  |
| Studio       | The web UI and API service, running in the cluster                                         |
| Worker       | The process on the owner's Mac that runs the AI CLIs, voice generation and rendering       |

## 3. Functional requirements

### 3.1 Channels — Release v1

- **FR-CH-1** MUST: create, edit and archive channels. A channel has:
  - `name`
  - `language`: `en` or `fr`, exactly one
  - `platforms`: a subset of `instagram`, `tiktok`, `youtube_shorts`
  - a brand kit
  - a voice
  - an avatar: optional, and v1.1 only
  - STYLE.md
  - a CTA keyword
  - topic sources
  - a default mode per step
- **FR-CH-2** MUST: export a channel to one archive file, and import that file
  back. The archive holds the channel's settings, brand kit, STYLE.md and its
  channel-scoped library items.
  - Acceptance: export, delete, import yields an identical configuration.
  - Reason: the platform has no backups.
- **FR-CH-3** SHOULD: generate STYLE.md from 3–5 uploaded reference videos.
  - Input: one frame every 0.5 s, plus a transcript.
  - Output: 15–25 _measurable_ rules (for example "cut every 1.5–2.5 s",
    "≤ 3 caption words on screen"), a never-do list, and the differences
    between the references.
  - The rules MUST instruct "be inspired by, never copy".

### 3.2 Libraries — Release v1

- **FR-LIB-1** MUST: support two scopes, `global` and `channel`. When resolving
  an item, a channel item overrides the global item with the same
  `(kind, key)`.
- **FR-LIB-2** MUST: support these item kinds: `scene`, `font`, `icon`,
  `music`, `sfx`, `caption_style`, `palette`, `prompt`.
- **FR-LIB-3** MUST: record `source` and `licence` for every non-code item.
  MUST reject `music`, `sfx` and `font` items whose licence does not allow
  commercial use.
- **FR-LIB-4** MUST: version scenes (`key@version`). A storyboard pins the
  versions it uses, so old videos still render.

### 3.3 Pipeline — Release v1

- **FR-PL-1** MUST: run these steps in this fixed order: `topic`, `research`,
  `script`, `storyboard`, `voice`, `preview`, `final`, `publish_pack`.
- **FR-PL-2** MUST: store each step's output as an immutable **version**.
  Regenerating a step creates a new version. Older versions are kept until
  their asset TTL expires (TRD §9).
- **FR-PL-3** MUST: offer these gate actions:
  - `approve`
  - `edit`: the owner edits the output inline; the edit is saved as a new version
  - `regenerate`: takes a required comment, which is passed to the agent
  - `reject`: ends the video with status `rejected`
- **FR-PL-4** MUST: resolve a step's effective mode as follows:
  `globalAuto ? auto : (step override ?? channel default ?? manual)`.
- **FR-PL-5** MUST: in global auto, run every step through `publish_pack` with
  no gate.
- **FR-PL-6** MUST: when step N gets a new approved version, mark every step
  after N as `stale`. Stale steps re-run; in auto mode they re-run on their own.
- **FR-PL-7** MUST: when the owner opens a gate in manual mode, show the
  inputs, the output, and a diff against the previous version.
- **FR-PL-8** MUST: in auto mode, record the rationale for every choice the
  agent makes (for example which hook it picked), for audit.

### 3.4 Topic and research — Release v1 (FR-TP-2 is v1.1)

- **FR-TP-1** MUST: accept a manual topic as free text, a URL, or an app
  reference (a repo path or URL).
- **FR-TP-2** MUST (v1.1): run trend discovery from these sources: Hacker News,
  GitHub Trending, Product Hunt, YouTube search, and RSS feeds. Subreddits
  were dropped by the owner (2026-12-23, V11-01d): Reddit refuses requests
  without an API login, and its Data API terms restrict commercial use.
  - Produce a daily scored list per channel.
  - Remove duplicates against the channel's past videos.
  - Use only free APIs or feeds.
- **FR-TP-3** MUST: for app promos, read the app repo **read-only**. Extract its
  features, benefits, target user and key screens. MUST NOT modify the app repo.
- **FR-RS-1** MUST: produce a research brief: key facts with source URLs, an
  angle, and the claims to avoid. Every number shown in a video MUST trace back
  to a source in the brief.

### 3.5 Script — Release v1

- **FR-SC-1** MUST: produce 2–3 hook variants. The owner picks one at the gate;
  in auto mode the agent picks one and logs why (FR-PL-8).
- **FR-SC-2** MUST: follow this default structure unless the channel's STYLE.md
  overrides it:

  | Time       | Section            |
  | ---------- | ------------------ |
  | 0–2 s      | Hook               |
  | 2–15 s     | Context or problem |
  | ~15–45 s   | 3 points or steps  |
  | —          | Outcome            |
  | last 3–5 s | CTA                |

- **FR-SC-3** MUST: write in the channel's language. Never mix languages within
  a video.

### 3.6 Storyboard — Release v1

- **FR-SB-1** MUST: output JSON that validates against the Storyboard schema
  (TRD §4.3). If validation fails, retry automatically up to 2 times, then fail
  visibly at the gate.
- **FR-SB-2** MUST: use only scenes that exist in the resolved library. If no
  existing scene fits, use the closest one and file a **scene request**: a
  description that becomes a separate code task and PR. MUST NOT generate
  ad-hoc scene code during a video run.

### 3.7 Voice — Release v1

- **FR-VO-1** MUST: support two voice sources: a library AI voice, and the
  owner's cloned voice.
- **FR-VO-2** MUST: polish every voice output with these filters, in this order:
  1. noise reduction
  2. EQ
  3. remove gaps longer than 0.4 s
  4. loudness normalisation to −14 LUFS integrated
- **FR-VO-3** MUST: on `fr` channels, use the owner's clone, polished, with the
  owner's accent preserved.
- **FR-VO-4** MUST: on `en` channels, choose between the owner's clone
  (polished) and the owner's timbre with native English delivery. Make this
  configurable per channel. Owner decision after T1/T2 (2026-12-23, #39):
  the default is the owner's timbre with native English delivery.
- **FR-VO-5** MUST: produce word-level timestamps for captions.

### 3.8 Preview, final and captions — Release v1

- **FR-RD-1** MUST: render the preview client-side in the Studio with Remotion
  Player. MUST NOT render a preview on the server.
- **FR-RD-2** MUST: render the final video to the output spec in TRD §8.
- **FR-RD-3** MUST: show captions word by word, with the current word
  highlighted. The maximum number of words on screen comes from the channel's
  caption style. Captions stay inside the platform safe zones (TRD §8).

### 3.9 Publish pack — Release v1

- **FR-PP-1** MUST: offer two downloads, so the MP4 is not stored twice:
  the final MP4 on its own, and a zip containing:
  - a cover PNG (1080×1920)
  - post text per platform in `channel.platforms`, within each platform's
    length limit
  - a hashtag set
  - the CTA keyword

### 3.10 Notifications — Release v1

- **FR-NT-1** MUST: send a Telegram message when:
  - a gate is waiting
  - a video is done
  - a job has failed (after retries)
  - the worker is paused on a usage limit, with the reset time
- Messages MUST contain no secrets. Include the video title and a link to the
  Studio.

### 3.11 Avatar — Release v1.1

- **FR-AV-1** MUST: support one 2D vector avatar per channel, with mouth shapes
  driven by lip-sync data, plus blinking and idle motion.
  - ❓ OWNER: head only, or upper body.
  - The look comes from the brand kit and MUST stay identical across the
    channel's videos.
- **FR-AV-2** MUST: offer avatar scenes as library scenes, so storyboards
  combine the avatar with motion-graphics scenes.

## 4. Quality requirements

- **QR-1** The owner approval rate for finals SHOULD reach "post as-is" for
  ≥ 9 out of 10 videos by the end of v1.
- **QR-2** Use redrawn UI mockups. MUST NOT use raw screen recordings, unless
  the owner uploads them as an asset on purpose.
- **QR-3** Respect the channel's STYLE.md rules. A rule violation found at a
  gate is a bug.
- **QR-4** When quality and cost or speed conflict, **quality wins**. Report
  the trade-off to the owner; do not degrade silently.

## 5. Constraints (product level; the technical ones are in TRD §1)

- **C-BUD** Free tools only. A paid service needs an ADR, must keep the total
  ≤ $20/month, and is allowed only after a Phase 0 test showed free quality
  isn't enough.
- **C-AI** LLM work runs **only** through the `claude` and `codex` CLIs, on the
  owner's Claude Pro and ChatGPT Plus subscriptions. MUST NOT add LLM API keys
  or SDK calls in v1.
- **C-VOL** Throughput target: 2 videos/day in total, within the subscription
  usage limits.
- **C-PRIV** Personal data (voice samples, scripts, renders, brand kits) MUST
  NOT enter Git. Every repo is public (platform ADR 0013). Media lives in private
  Cloudflare R2 buckets (TRD §9).
- **C-STORE** Stay within the R2 free tier (10 GB). Any overage counts toward
  C-BUD.
- **C-ACCESS** Private access only: `localhost` in the local stage, Netbird in
  production (TRD §10.1). No authentication in v1. The
  code MUST keep a single place where auth can be added later (TRD §11).

## 6. Explicit non-goals — MUST NOT implement in v1

| Non-goal                                             | Planned               |
| ---------------------------------------------------- | --------------------- |
| Auto-posting to any platform                         | v2                    |
| Analytics, metrics import, performance feedback      | v2, with auto-posting |
| Comment-to-DM automation                             | never (external tool) |
| Carousels, static posts, long-form, horizontal video | later, unplanned      |
| Multi-user, login, OAuth, billing                    | v2+                   |
| Paid AI, TTS or avatar APIs                          | only through C-BUD    |

## 7. Releases

| Release | Requirements in scope                                                                                                                                   |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phase 0 | None. Feasibility tests only (TRD §12)                                                                                                                  |
| v1      | FR-CH-_, FR-LIB-_, FR-PL-_, FR-TP-1, FR-TP-3, FR-RS-1, FR-SC-_, FR-SB-_, FR-VO-_ (FR-VO-4 after Phase 0), FR-RD-*, FR-PP-1, FR-NT-1. One channel in use |
| v1.1    | FR-TP-2, FR-AV-*, several channels in use                                                                                                               |
| v2      | The non-goals marked v2                                                                                                                                 |

## 8. Success metrics

- **SM-1** The owner publishes ≥ 1 studio video per day for 14 consecutive days.
- **SM-2** In manual mode, owner attention is ≤ 15 min per video, measured as
  time spent at the gates.
- **SM-3** No final video needs editing in an external tool.

## 9. Open questions — ❓ OWNER (do not decide)

| ID   | Question                                                                                                    |
| ---- | ----------------------------------------------------------------------------------------------------------- |
| OQ-1 | First channel's name and handle (project name decided: `media`)                                             |
| OQ-2 | English voice approach (FR-VO-4): decided 2026-12-23, native English delivery with the owner's timbre (#39) |
| OQ-3 | Avatar look and framing (FR-AV-1)                                                                           |
