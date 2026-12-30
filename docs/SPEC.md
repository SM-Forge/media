# SM-Forge-Media: the spec, for Mustapha

Draft v0.1 · 2026-12-22. This is the human summary. The agents work from
[PRD.md](PRD.md) and [TRD.md](TRD.md).

## In one sentence

Your personal studio: an idea or a trending tech topic goes in, and a vertical
short video ready to post comes out (script, voice, motion graphics, captions).
You approve each step, or let it run on its own.

## What it makes

- **Vertical 9:16 videos, 30–90 s,** for Instagram, TikTok and YouTube Shorts.
  You post them yourself.
- **Two styles:**
  1. Motion graphics, no face. This comes first.
  2. An animated avatar as the presenter. This comes second.
- **Topics:** tech, and promo videos for your own apps and SaaS.
- **Languages:** English and French. Each channel uses one language.

## The big ideas

**Channels.** A channel is one brand in one language. It has its own voice,
avatar, colours, caption style, style rules learned from reference videos, and
call-to-action keyword.

**Libraries.** A shared library plus one library per channel: scenes, fonts,
music, sounds, prompts. A channel uses the shared items and can swap in its own.

**The AI writes storyboards, not videos.** Videos are built from a library of
ready-made animated scenes (hook title, big number, app screen, call to action…).
For each video the AI only picks the scenes and writes their text and timings.
This keeps every video consistent and keeps the AI usage low enough for 1–2
videos a day on Pro and Plus.

## How a video is made

```text
Topic → Research → Script → Storyboard → Voice → Preview → Final → Publish pack
```

- Each step stops and waits for you, unless you switch it to **auto**.
- One switch, **full auto**, runs everything up to the finished video.
- At each stop you can approve, edit, ask for a redo with a comment, or reject.
- **Telegram** pings you when something is waiting for you or a video is ready. A post
  can be allowed or stopped there.
- **Preview** plays live in your browser, with its sound effects, so drafts are
  never rendered. Only the final video is rendered.
- **Publish pack:** the MP4, a cover image, the post text and hashtags, ready
  to download.

## Where it runs

**Now: everything on your Mac (M5, 24 GB), at full power.**

```text
 You (browser, localhost)
        │
        ▼
 ┌──────── Docker on your Mac ───────┐      ┌──── Cloudflare R2 ────┐
 │  Studio (web app)  ─  Postgres     │ ───► │  Media files (expire) │
 └────────────────▲──────────────────┘      └───────────▲───────────┘
                  │ fetches jobs                         │ uploads files
 ┌────────────────┴── your Mac, native ──────────────────┴┐
 │  Worker (its own macOS user): Claude Code / Codex,      │
 │  voices on the GPU, video rendering                     │
 └─────────────────────────────────────────────────────────┘
```

- The worker runs natively so it can use the GPU. It runs as **its own macOS
  user**, so the AI agents can't touch your files, keys or repos.
- This is **not identical to production**, on purpose. We measure the gap from
  day one.

**Later, when you want 24/7 auto mode:** the Studio moves to the M1 cluster,
and the worker to your homelab K3s. There, the worker is deployed by your other
org's process from the image SM-Forge builds; no fork. It runs CPU-only,
isolated from Immich and Nextcloud, and reaches the Studio over Netbird.

**Why one repo for everything (mono-repo):** the preview in your browser and
the final render must use exactly the same scenes. One repo keeps them in sync.
We split it only if a part needs to become private, gets its own team, or
becomes its own product.

## Voices

- **French:** your cloned voice, polished, with your own accent.
- **English:** an AI voice that sounds human, Aiden: the script tells it how to
  say each line. Your own voice, with better English delivery, stays available.
- AI voices from the library are also available for any channel.

## First step: Phase 0 (tests before we build)

Three automatic tests on your Mac. **You don't need to do anything**; I post the
report on GitHub for you to read when you like.

1. **AI usage:** do 2 videos a day fit within the Pro and Plus limits?
2. **Rendering:** a 60 s reel, fast enough?
3. **Voice engines:** speed and quality with stock AI voices, in English and
   French.

Rendering and voices also run in a **CPU-only container sized like the
homelab**, so we know early what production will be able to do. The tests that
need you (your cloned voice, the GPU under the worker's own user, the avatar)
come later, at the moments listed in "When I need you".

## Then the releases

| Release  | You get                                                                                                                       |
| -------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **v1**   | One channel, motion graphics, the full pipeline with approvals and auto modes, EN and FR voices, Telegram                     |
| **v1.1** | The avatar style, several channels, trend discovery                                                                           |
| **v1.2** | The new Studio UI, Voice Lab, avatar designer, posting calendar, onboarding                                                   |
| **v1.3** | Finished videos go out by themselves on Instagram, Facebook, YouTube and TikTok (through Buffer), and their numbers come back |
| **v2**   | Login, a path to selling it                                                                                                   |

**Not planned yet:** comment-to-DM (ManyChat can do it),
carousels or long videos, other users.

## The limits we work within

- **Money:** free tools first, at most $20/month in total, and only if free
  quality isn't good enough. Quality always wins.
- **AI:** Claude Code and Codex on your Pro and Plus subscriptions. No API keys.
- **Privacy:** every repo is public, so your voice, scripts and videos are never
  in Git. They live in a private Cloudflare R2 bucket (free up to 10 GB) and
  expire after a set time (drafts 14 days, finals 60 days, unless you keep one). The MP4 isn't stored
  twice: you download it next to the publish pack.
- **No backups** on the platform today, so v1 lets you export a channel to one
  file.

## When I need you

Everything that needs you is grouped, as late as possible:

| When                                                                  | What you do                                                                                                                                                                                                                        |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Now (CP-0)**                                                        | Approve the start of implementation, branch protection on `main`, and how PRs get merged                                                                                                                                           |
| **End of v1 build (CP-1)**, once the pipeline works on a test channel | One session of about 1–2 h: create the worker's macOS user and its Claude and Codex logins; record voice samples; create the R2 bucket; create the Infisical project and secrets; create the Telegram bot; name your first channel |
| Right after                                                           | Listen to your cloned voices; review the first 5 videos                                                                                                                                                                            |
| Later                                                                 | The avatar's look (v1.1); deployment, only if you decide                                                                                                                                                                           |

Until CP-1, stand-ins replace everything that would need you:

- **MinIO**, a local copy of R2, for storage
- **stock AI voices** instead of your clone
- **a test channel** with a placeholder brand
- **recorded test data** in the automated tests (live web research is on since
  V1-26a, on your account, until the `media-worker` user exists)

**Tracking:** every task is a GitHub issue in `SM-Forge/media`, shown on the
**"SM-Forge Media"** Project board. Issues that need you carry the
`owner-action` label.

**Later (production):** registering the project on the cluster, DNS, the
staging and prod buckets, the Netbird policy for the homelab VM, and a
platform ADR.

## Still to decide (by you)

- Your first channel's name and handle.
- English voice: your polished clone, or native-style delivery? Phase 0 decides.
- The avatar's look (v1.1).

## How we'll know it works

- You post 1–2 videos a day made by the studio, for two weeks in a row.
- In manual mode, a video takes **under 15 minutes** of your attention.
- You never need another editor to fix a final video.
