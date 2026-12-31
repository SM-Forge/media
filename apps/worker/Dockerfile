# Worker image (service media-worker), the linux-cpu runtime (TRD §10.1, §10.3).
# Built from the repo root because the worker uses the workspace packages.
# The pipeline tasks add their tools here: FFmpeg, whisper.cpp and Kokoro
# for the voice job (V1-17); Chrome's headless shell and the prebuilt
# Remotion bundle for the final render (V1-20); Rhubarb for the avatar's lip
# sync (V11-02b); the codex CLI and the sound library's model (POC-5). Two
# things are never in the image: the sounds, whose folder is mounted read-only
# at /sounds, and `claude`, which the server installs into a volume at
# /opt/claude from the lock the image holds (see test/smoke/README.md).
# Multi-arch bases pinned by digest (Renovate bumps them).
# The image gets its name only when all checks on main passed. If that run failed,
# the runs after it that change only the Studio make none, and a release refuses
# ("Missing image"): run the failed part again, or change something here.
FROM node:22-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298 AS build
WORKDIR /app
COPY . .
RUN npm ci --ignore-scripts \
 && npm run build -w @media/schema -w @media/agents -w @media/scenes -w @media/worker

# whisper.cpp, CPU build, same version as the Mac (T1a, T4); static, so
# the runtime needs no build tools.
FROM node:22-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298 AS whisper
ARG WHISPER_CPP_VERSION=v1.9.6
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git cmake g++ make \
 && rm -rf /var/lib/apt/lists/*
RUN git clone --depth 1 --branch ${WHISPER_CPP_VERSION} https://github.com/ggml-org/whisper.cpp /opt/whisper.cpp \
 && cmake -S /opt/whisper.cpp -B /opt/whisper.cpp/build -DCMAKE_BUILD_TYPE=Release \
      -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF -DGGML_NATIVE=OFF \
 && cmake --build /opt/whisper.cpp/build -j 4 --config Release --target whisper-cli \
 && cp /opt/whisper.cpp/build/bin/whisper-cli /usr/local/bin/whisper-cli

# Rhubarb Lip Sync from its pinned, checked source (V11-02b): the released
# Linux build is x86_64 only, and this image is also arm64.
FROM node:22-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298 AS rhubarb
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git cmake g++ make libboost-dev \
 && rm -rf /var/lib/apt/lists/*
COPY apps/worker/rhubarb/build.sh /tmp/build-rhubarb.sh
RUN sh /tmp/build-rhubarb.sh /opt/rhubarb

# `codex` at the version the Mac's worker runs, checked by the lockfile. No
# install script runs: the package ships its program ready for the target
# platform.
FROM node:22-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298 AS cli
WORKDIR /opt/cli
COPY apps/worker/cli/package.json apps/worker/cli/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && mkdir bin \
 && ln -s ../node_modules/@openai/codex/bin/codex.js bin/codex \
 && rm -rf /root/.npm

# The voice engines (ADR-M7): the pinned uv project, its Python, and the
# models, fetched and checked here so a job never downloads anything.
FROM node:22-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298 AS voice
COPY --from=ghcr.io/astral-sh/uv:0.14.0@sha256:63f073253f2826c7776cfd6072c08003422c4ada0ed87c7edc734ad2358f2c7f /uv /usr/local/bin/
ENV UV_PYTHON_INSTALL_DIR=/opt/uv-python UV_PROJECT_ENVIRONMENT=/opt/voice-venv \
    UV_LINK_MODE=copy UV_COMPILE_BYTECODE=1 HF_HOME=/opt/models/hf
ARG KOKORO_REVISION=f3ff3571791e39611d31c381e3a41a3af07b4987
ARG WHISPER_MODEL_SHA256=1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b
# Of the sound library's model (CLAP, Apache-2.0), at the revision library.py pins.
ARG CLAP_SHA256=1cd3c601bc4afe0fa87be3de4c13dd2cfadd249fac1e29acf74a9b296c3219bb
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app/apps/worker/voice
COPY apps/worker/voice/pyproject.toml apps/worker/voice/uv.lock ./
RUN uv sync --frozen --no-build --no-install-project
# The large models first, before any code of the voice, so that a change of it
# downloads nothing again. The sound library runs in this same environment:
# everything its own lock file asks for is here, at the same versions
# (test/image.test.ts), so PyTorch is in the image once.
RUN curl --proto '=https' --tlsv1.2 -fsSL --retry 5 --retry-delay 10 -o /opt/models/ggml-small.bin --create-dirs \
      https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin \
 && echo "${WHISPER_MODEL_SHA256}  /opt/models/ggml-small.bin" | sha256sum -c -
COPY apps/worker/sounds/library.py /tmp/sounds/
RUN model="$(cd /tmp/sounds && /opt/voice-venv/bin/python -c 'from library import model_dir; print(model_dir())')" \
 && echo "${CLAP_SHA256}  $model/pytorch_model.bin" | sha256sum -c -
COPY apps/worker/voice/*.py apps/worker/voice/lexicon.json ./
RUN uv run --frozen --no-build python fetch_models.py ${KOKORO_REVISION}

# Production dependencies only, resolved through node_modules/@media/* links.
FROM node:22-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/schema/package.json packages/schema/
COPY packages/agents/package.json packages/agents/
COPY packages/scenes/package.json packages/scenes/
COPY apps/studio/package.json apps/studio/
COPY apps/worker/package.json apps/worker/
RUN npm ci --omit=dev --ignore-scripts -w @media/worker

FROM node:22-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298
ENV NODE_ENV=production WORKER_RUNTIME=linux-cpu WORKDIR_ROOT=/tmp \
    UV_PYTHON_INSTALL_DIR=/opt/uv-python UV_PROJECT_ENVIRONMENT=/opt/voice-venv \
    UV_OFFLINE=1 UV_NO_SYNC=1 UV_CACHE_DIR=/tmp/uv-cache \
    HF_HOME=/opt/models/hf HF_HUB_OFFLINE=1 WHISPER_MODEL=/opt/models/ggml-small.bin \
    CODEX_HOME=/home/worker/.codex SOUND_LIBRARY=/sounds
# FFmpeg, the libraries Chrome's headless shell needs (T4), the certificates
# `codex` checks its server with, and fonts for the pages research photographs
# (the scenes bring their own).
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
      libnss3 libdbus-1-3 libatk1.0-0 libatk-bridge2.0-0 libgbm1 libasound2 \
      libxrandr2 libxkbcommon0 libxfixes3 libxcomposite1 libxdamage1 \
      libpango-1.0-0 libcairo2 libcups2 ca-certificates \
      fonts-dejavu-core fonts-liberation fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:0.14.0@sha256:63f073253f2826c7776cfd6072c08003422c4ada0ed87c7edc734ad2358f2c7f /uv /usr/local/bin/
COPY --from=whisper /usr/local/bin/whisper-cli /usr/local/bin/whisper-cli
COPY --from=rhubarb /opt/rhubarb /opt/rhubarb
COPY --from=cli /opt/cli /opt/cli
# Only the lock of `claude`, never the program (its licence grants no
# redistribution). `claude` on PATH is the one installed for exactly this lock.
COPY apps/worker/cli-claude/package.json apps/worker/cli-claude/package-lock.json apps/worker/cli-claude/install.sh /opt/claude-lock/
RUN ln -s "/opt/claude/$(sha256sum /opt/claude-lock/package-lock.json | cut -c1-16)/bin/claude" /opt/cli/bin/claude
# System-wide settings of the two programs: no self-update, no telemetry.
COPY apps/worker/cli/claude-managed-settings.json /etc/claude-code/managed-settings.json
COPY apps/worker/cli/codex-config.toml /etc/codex/config.toml
ENV PATH=/opt/rhubarb:/opt/cli/bin:$PATH
COPY --from=voice /opt/uv-python /opt/uv-python
COPY --from=voice /opt/voice-venv /opt/voice-venv
COPY --from=voice /opt/models /opt/models
# A dedicated non-root user; numeric so Kubernetes runAsNonRoot can verify it.
# The folders volumes are mounted on belong to it, so a new volume does too:
# the home (claude, and codex's login), the store of drawn scenes, the sounds
# found online inside the read-only library, and the installed `claude`.
RUN useradd --uid 65532 --user-group --create-home --shell /usr/sbin/nologin worker \
 && install -d -o 65532 -g 65532 -m 700 /home/worker/.codex /tmp/media-parts-65532 \
 && install -d -o 65532 -g 65532 /sounds /sounds/online /opt/claude
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
# The headless shell, fetched at build time so a render never downloads; before
# our code, so that a change of it does not fetch it again.
COPY apps/worker/package.json apps/worker/
RUN cd apps/worker && node -e "import('@remotion/renderer').then((r) => r.ensureBrowser({ chromeMode: 'headless-shell' }))"
COPY --from=build /app/packages/schema/package.json packages/schema/
COPY --from=build /app/packages/schema/dist packages/schema/dist
COPY --from=build /app/packages/agents/package.json packages/agents/
COPY --from=build /app/packages/agents/dist packages/agents/dist
COPY --from=build /app/packages/scenes/package.json packages/scenes/
COPY --from=build /app/packages/scenes/dist packages/scenes/dist
COPY --from=build /app/apps/worker/dist apps/worker/dist
COPY apps/worker/directed/directed_tts.py apps/worker/directed/
COPY apps/worker/voice/pyproject.toml apps/worker/voice/uv.lock apps/worker/voice/kokoro_tts.py apps/worker/voice/lexicon.py apps/worker/voice/lexicon.json apps/worker/voice/
COPY apps/worker/sounds/pyproject.toml apps/worker/sounds/uv.lock apps/worker/sounds/library.py apps/worker/sounds/sounds.py apps/worker/sounds/online.py apps/worker/sounds/movement.json apps/worker/sounds/
# A test (Sonar reads test/ as tests); in the image it stands beside dist/.
COPY apps/worker/test/smoke apps/worker/smoke
WORKDIR /app/apps/worker
USER 65532:65532
CMD ["node", "dist/main.js"]
