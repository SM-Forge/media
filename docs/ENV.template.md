# Environment: every Infisical path, explained

Values never go here, nor anywhere else in Git. Secrets live in the Infisical project `media` (environments `dev`, `staging`, `prod`) under `/<service>/KEY` (platform rule 12). They are injected at start time with `infisical run`; there is never a `.env` file. Before the end-of-v1 checklist (#37), local runs use the non-secret defaults in `compose.yaml`.

## `/media-studio` (the Studio)

| Key                                        | What it is                                                                                                                                                                            | Where it comes from                                          |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `R2_ENDPOINT`                              | S3 API endpoint of the account, without the bucket: `https://<account-id>.r2.cloudflarestorage.com`                                                                                   | R2 → the API token page                                      |
| `R2_BUCKET`                                | `media-dev` (`dev`), then `media-staging` and `media-prod`                                                                                                                            | The bucket name; not secret, kept here with the others       |
| `R2_ACCESS_KEY_ID`                         | Access key of a token limited to that bucket, Object Read & Write                                                                                                                     | R2 → Manage R2 API Tokens                                    |
| `R2_SECRET_ACCESS_KEY`                     | Its secret                                                                                                                                                                            | Same page, shown once                                        |
| `WORKER_TOKEN`                             | Bearer token the worker presents to the Studio (TRD §4.2)                                                                                                                             | `openssl rand -hex 32`, never displayed                      |
| `TELEGRAM_BOT_TOKEN`                       | The notification bot (FR-NT-1); optional, notifications are off without it                                                                                                            | @BotFather `/newbot`                                         |
| `TELEGRAM_CHAT_ID`                         | The owner's chat with the bot (a number); set together with the token                                                                                                                 | The bot's `getUpdates`, once                                 |
| `POSTING_TOKEN_KEY`                        | Encrypts the access to the connected accounts (FR-PO-2): `1:` and 32 bytes in base64. Optional: without it no account can be connected. Keep a copy: it is not in the database backup | `openssl rand -base64 32`, never displayed                   |
| `META_APP_ID`, `META_APP_SECRET`           | The Studio's app at Meta, for Instagram and Facebook (FR-PO-1). Optional, together: without them neither can be connected and Meta is never called                                    | [CONNECT-PLATFORMS.md](CONNECT-PLATFORMS.md), part 1         |
| `META_LOGIN_CONFIG_ID`                     | Optional: the configuration of "Facebook Login for Business", where the app has only that. Not secret                                                                                 | The same, step 9                                             |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | The Studio's app at Google, for YouTube. Optional, together                                                                                                                           | [CONNECT-PLATFORMS.md](CONNECT-PLATFORMS.md), part 2         |
| `POSTING_SIGN_IN_URL`                      | Optional: the https address the companies send the owner back to; default `http://localhost:8080`. It must be in the settings of both apps                                            | Only if `localhost` is refused                               |
| `STUDIO_PHONE_ADDRESS`                     | Optional, `dev` only: this computer's address in the private network, for `compose.phone.yaml`. Never `0.0.0.0`: the Studio has no login                                              | `netbird status --ipv4`                                      |
| `STUDIO_PUBLIC_URL`                        | Optional: the address in Telegram's links; default `http://localhost:8080`. Not secret, but no address goes in this repo                                                              | `http://<name of this computer in the private network>:8080` |
| `WATCH_URL`                                | Optional, production only: the address that a watch service outside the house expects a call at every few minutes ([DEPLOY.md](DEPLOY.md)). Whoever has it can fake "all is well"     | The watch service, once                                      |

Not in Infisical:

- `DATABASE_URL` is the local Compose default; at the production stage the platform provides it.
- `R2_PUBLIC_ENDPOINT` exists only for MinIO in Compose.
- `POSTING_PLATFORMS=simulated` is for development and tests only (FR-PO-8).

## The worker's secrets (`dev` only)

| Key                       | What it is                                                                                                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `WORKER_TOKEN`            | The same value as `/media-studio/WORKER_TOKEN`                                                                                                                                                                                 |
| `MODAL_VOICE_URL`         | Optional HTTPS address of the Aiden service. Set together with `MODAL_VOICE_KEY` or leave both unset for local voices (ADR-M31).                                                                                               |
| `MODAL_VOICE_KEY`         | Worker-only Modal proxy token (the bearer value without its prefix). Never pass it to the Studio, agents or tools.                                                                                                             |
| `CLAUDE_CODE_OAUTH_TOKEN` | From `claude setup-token`, run as `media-worker`: the `claude` login of the launchd daemon, which cannot read the Keychain (V1-26b). Only the `claude` CLI gets it                                                             |
| `YOUTUBE_API_KEY`         | Optional: the `youtube_search` trend source (V11-01, YouTube Data API v3, free quota). Without it that source is reported as skipped. Google Cloud console → APIs & Services → Credentials, restricted to the YouTube Data API |

The worker never gets the storage keys (TC-3). Where these live:

- **The launchd daemon (V1-26b, ADR-M11):** the Infisical project
  `media-worker`, env `dev`, path `/`. A machine identity that is Viewer on
  that project only reads them; its client ID and secret are in
  `~media-worker/.config/media-worker/identity` (mode 600).
- **A worker started by hand on the owner's account:** project `media`,
  folder `/media-worker`:
  `infisical run --env=dev --path=/media-worker -- …`. It can be emptied once
  the daemon runs.

At the production stage the worker's token comes from the other org's secret
manager (TRD §10.3).

## Not secrets, set per host

`STUDIO_URL`, `WORKER_RUNTIME` (`macos-gpu` or `linux-cpu`), `WHISPER_MODEL` (path of `ggml-small.bin`), `WORKDIR_ROOT`, `WORKER_HANDLERS`, `HEARTBEAT_MS`, `WORKER_DRAWING_CORRECTION` (worker: `changes`, the default, or `whole`: how a drawing is corrected), `LOG_LEVEL`, `PORT`, `HOST`, `TREND_SCAN_CRON` (Studio: daily trend scans, UTC cron, `off` to disable).
