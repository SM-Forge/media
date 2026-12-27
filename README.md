# media — SM-Forge-Media studio

A single-user studio that turns a topic into a vertical short video, through a
fixed pipeline with optional approval gates. Docs: [docs/SPEC.md](docs/SPEC.md)
(human summary), [docs/PRD.md](docs/PRD.md), [docs/TRD.md](docs/TRD.md),
[docs/ROADMAP.md](docs/ROADMAP.md) (handover block). Tasks are GitHub Issues.

## Layout (npm workspaces, TRD §3)

| Workspace         | Package         | What                                                                     |
| ----------------- | --------------- | ------------------------------------------------------------------------ |
| `apps/studio`     | `@media/studio` | Fastify API + React web UI (service `media-studio`)                      |
| `apps/worker`     | `@media/worker` | Pulls jobs from the Studio; agents, voice, render (image `media-worker`) |
| `packages/schema` | `@media/schema` | Zod schemas shared by everything                                         |
| `packages/agents` | `@media/agents` | AgentRunner and the `claude` / `codex` CLI adapters                      |
| `packages/scenes` | `@media/scenes` | Remotion scene library                                                   |

Boundaries are enforced by ESLint: packages never import apps, the worker never
imports the Studio, nothing imports `spikes/`.

## Commands

From the root (all workspaces) or inside one workspace:
`npm run lint` · `npm run typecheck` · `npm test` · `npm run build`.
Root only: `npm run format:check`, `npm run test:coverage`.

## Running locally

- **Development stack, no secrets:** `docker compose up -d --wait` starts Postgres, MinIO and the Studio on <http://127.0.0.1:8080>. Every credential in `compose.yaml` is a local, non-secret default.
- **On R2 and Infisical** (V1-28b; `.infisical.yaml` names the project, run `infisical login` once):

  ```sh
  # Studio secrets: Infisical env dev, folder /media-studio
  infisical run --env=dev --path=/media-studio -- \
    docker compose -f compose.yaml -f compose.r2.yaml up -d --wait
  # check the bucket: round trip, CORS from the Studio, TTL rules
  # (the scoped token cannot read the TTL rules: "unreadable", check the dashboard)
  infisical run --env=dev --path=/media-studio -- node apps/studio/dist/main.js storage-check
  # one Telegram test message to the owner's chat
  infisical run --env=dev --path=/media-studio -- node apps/studio/dist/main.js notify-test
  ```

  On the owner's phone, in the same private network (temporary, V12-89): with
  `STUDIO_PHONE_ADDRESS` in Infisical, `compose.phone.yaml` opens the Studio on
  that one address; its header has the command. The storage takes uploads only
  from the origins of its CORS rules, so files are added on the computer.
  `storage-check` tests the origin of `STUDIO_PUBLIC_URL`.

  Objects already in MinIO are copied once with the MinIO container's `mc`; the
  keys pass as environment variables, never on a command line (R2 refuses
  `mc mirror`'s listing, so `cp --recursive`):

  ```sh
  infisical run --env=dev --path=/media-studio -- sh -c \
    'export MC_HOST_r2="https://${R2_ACCESS_KEY_ID}:${R2_SECRET_ACCESS_KEY}@${R2_ENDPOINT#https://}";
     docker compose exec -T -e MC_HOST_r2 -e MC_HOST_src=http://media-local:local-dev-only@localhost:9000 \
       minio mc cp --recursive --quiet src/media-local/ r2/media-dev/'
  ```

- **Native worker** (`macos-gpu`): it gets only `WORKER_TOKEN`, from its own folder `/media-worker`, never the storage keys:

  ```sh
  infisical run --env=dev --path=/media-worker -- \
    env STUDIO_URL=http://127.0.0.1:8080 WORKER_RUNTIME=macos-gpu \
    WHISPER_MODEL="$HOME/models/ggml-small.bin" node apps/worker/dist/main.js
  ```

- **Native worker as a launchd daemon** (V1-26b, ADR-M11): it runs as
  `media-worker` at boot, from `~media-worker/media`. It signs in to Infisical
  as a machine identity that reads only the project `media-worker`; the
  identity sits in `~media-worker/.config/media-worker/identity` (mode 600),
  as two `KEY=value` lines that `start.sh` reads as values, never as shell
  code. As `media-worker`, write it from prompts (the secret is not echoed):

  ```sh
  mkdir -p ~/.config/media-worker && chmod 700 ~/.config/media-worker
  read -r "id?Client ID: "; read -rs "secret?Client secret: "; echo
  ( umask 077
    printf 'INFISICAL_UNIVERSAL_AUTH_CLIENT_ID=%s\nINFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET=%s\n' \
      "$id" "$secret" > ~/.config/media-worker/identity )
  unset id secret
  ```

  The owner installs it once from their own checkout, and can remove it:

  ```sh
  sudo sh apps/worker/launchd/install.sh <project id of media-worker>
  sudo sh apps/worker/launchd/install.sh --remove
  tail -f /Library/Logs/media-worker/worker.log     # look for "msg":"gpu"
  sudo launchctl kickstart -k system/com.sm-forge.media-worker   # restart it
  ```

  It follows `main` by itself (V12-12, ADR-M13): a few minutes after a merge,
  and never during a job, it updates its checkout, builds it and starts again;
  the log says `worker started` with the commit. To switch that off, as
  `media-worker`: `touch ~/.config/media-worker/no-self-update`.
  It works on several jobs at once (ADR-M17). `WORKER_AI_PLACES`,
  `WORKER_VOICE_PLACES` and `WORKER_RENDER_PLACES` set how many of each kind, and
  `WORKER_LANES=off` goes back to one at a time: add them to the Infisical
  project the daemon reads, then restart it.
  An update never changes the installed daemon file: when
  `com.sm-forge.media-worker.plist` changes, the owner runs `install.sh` again.

  `node apps/worker/dist/main.js gpu-check` prints whether the voice engine
  computes on the GPU (`mps`) or falls back to the CPU.

- **Cloned voice** (a channel with `voice.source: "clone"`, ADR-M7): only on `macos-gpu`. The clone has its own pinned uv project, `apps/worker/clone` (Chatterbox, with the same torch as Kokoro since SEC-1). As the user the worker runs as (`media-worker` for the daemon), sync it once and fetch its models (a few GB, once), so no voice job downloads them (the job runs offline, and fails if they are missing):

  ```sh
  uv sync --frozen --no-build --project apps/worker/clone
  uv run --frozen --no-build --project apps/worker/clone python apps/worker/clone/fetch_models.py   # prints ok three times, at the pinned revision
  ```

- **Directed voice** (Aiden, ADR-M7): only on a Mac with Apple silicon. It has its own pinned uv project, `apps/worker/directed`. As the user the worker runs as, sync it once and fetch its model (about 4.5 GB, once); until then, a job with this voice fails and says that the model is not installed. Later changes of the project are followed by the self-update:

  ```sh
  uv sync --frozen --no-build --project apps/worker/directed
  uv run --frozen --no-build --project apps/worker/directed python apps/worker/directed/fetch_models.py   # prints ok, at the pinned revision
  ```

- **Sound effects** (V12-31, ADR-M15): the library is a folder of recordings that never enters Git. As the user the worker runs as, sync its uv project once, then give the installer a copy of the library; it copies it into that user's home (`~/media-sounds`, or `SOUND_LIBRARY`) and fetches the model that hears it (about 600 MB, once). Until then, previews come without effects and say so:

  ```sh
  uv sync --frozen --no-build --project apps/worker/sounds
  uv run --frozen --no-build --project apps/worker/sounds python apps/worker/sounds/install.py <folder>   # prints ok, with the number of sounds
  ```

- **Lip sync** (a channel with an avatar): the worker needs `rhubarb` on its `PATH`. Build it once from its pinned source (`brew install cmake boost` first), then add `~/.local/opt/rhubarb` to `PATH`. The launchd daemon already has `~media-worker/.local/opt/rhubarb` on its `PATH`: build it there, as `media-worker`. The worker image builds it the same way:

  ```sh
  sh apps/worker/rhubarb/build.sh "$HOME/.local/opt/rhubarb"
  ```

- **STYLE.md from references:** `node apps/worker/dist/main.js style --out <file> <3–5 videos>` (needs `ffmpeg`, `whisper-cli` and `WHISPER_MODEL`).
