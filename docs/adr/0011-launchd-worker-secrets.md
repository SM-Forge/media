# ADR-M11 (0011) — Secrets of the launchd worker

- **Status:** Proposed (V1-26b, 2026-12-23)
- **Requirements:** TRD §10.2, TC-3; ADR-M2, ADR-M9

## Context

At the end of v1 the native worker moves to the macOS user `media-worker` as
a launchd daemon, so it runs at boot with nobody logged in to that account.
A daemon has no unlocked login Keychain. The `infisical` CLI's user login
and the `claude` CLI's login are both kept there, so neither works from the
daemon. (`codex` keeps its login in a file, `~/.codex/auth.json`, and works.)

The worker needs `WORKER_TOKEN`, the `claude` login and, optionally,
`YOUTUBE_API_KEY`. It must never get the storage keys (TC-3).

On Infisical's free plan, roles cannot be limited to one folder or one
environment: a built-in role such as Viewer covers the whole project.
Infisical's documentation recommends a separate project instead.

## Decision

- **An Infisical project `media-worker`**, environment `dev`, holds only the
  worker's secrets: `WORKER_TOKEN` (the same value as the Studio's),
  `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`, run as
  `media-worker`) and `YOUTUBE_API_KEY`.
- **A machine identity** (Universal Auth) is Viewer on that project only. Its
  client ID and secret are in `~media-worker/.config/media-worker/identity`,
  mode 600, owned by `media-worker`. This is the one credential kept on disk,
  like `codex`'s `auth.json`; the owner can revoke it in Infisical at any time.
- **`apps/worker/launchd/start.sh`** signs in as the identity, then runs the
  worker through `infisical run`. The worker gets its secrets, never the
  identity or the Infisical token. The `claude` runner passes
  `CLAUDE_CODE_OAUTH_TOKEN` to the `claude` CLI only; `codex` and the audio
  tools never get it.
- **`apps/worker/launchd/install.sh`**, run once by the owner with sudo,
  installs the daemon `com.sm-forge.media-worker` (logs in
  `/Library/Logs/media-worker`).

## Alternatives

- **A LaunchAgent in `media-worker`'s login session.** The Keychain would be
  unlocked, but someone must log `media-worker` in after every reboot, and
  the Infisical user login would still expire.
- **The identity as Viewer on the project `media`.** One project fewer, but
  the worker could read the R2 keys in `/media-studio` (breaks TC-3).
- **The secrets in a local file.** No sign-in at start, but rotating them
  becomes manual, and secrets would sit on disk outside Infisical.

## Consequences

- `WORKER_TOKEN` exists twice in Infisical (`media/dev/media-studio` and
  `media-worker/dev`): rotating it means updating both.
- The identity counts toward the free plan's 5 identities.
- Updating the daemon means updating `media-worker`'s checkout (`git pull`,
  `npm ci`, build) and restarting it (`sudo launchctl kickstart -k
system/com.sm-forge.media-worker`).
  Since V12-12 it does this by itself (ADR-M13).
