# Worker image (service media-worker), the linux-cpu runtime (TRD §10.1, §10.3).
# Built from the repo root because the worker uses the workspace packages.
# The pipeline tasks add their tools here: FFmpeg, whisper.cpp and Kokoro
# for the voice job (V1-17); Chrome's headless shell and the prebuilt
# Remotion bundle for the final render (V1-20); Rhubarb for the avatar's lip
# sync (V11-02b); the claude and codex CLIs come with their task.
# Multi-arch bases pinned by digest (Renovate bumps them).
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

# The voice engines (ADR-M7): the pinned uv project, its Python, and the
# models, fetched and checked here so a job never downloads anything.
FROM node:22-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298 AS voice
COPY --from=ghcr.io/astral-sh/uv:0.13.7@sha256:96f40d3904aad8d0bd010539001d36c8e2188b981e1334471a90c4a1d93bb490 /uv /usr/local/bin/
ENV UV_PYTHON_INSTALL_DIR=/opt/uv-python UV_PROJECT_ENVIRONMENT=/opt/voice-venv \
    UV_LINK_MODE=copy UV_COMPILE_BYTECODE=1 HF_HOME=/opt/models/hf
ARG KOKORO_REVISION=f3ff3571791e39611d31c381e3a41a3af07b4987
ARG WHISPER_MODEL_SHA256=1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app/apps/worker/voice
COPY apps/worker/voice/pyproject.toml apps/worker/voice/uv.lock ./
RUN uv sync --frozen --no-build --no-install-project
COPY apps/worker/voice/*.py apps/worker/voice/lexicon.json ./
RUN uv run --frozen --no-build python fetch_models.py ${KOKORO_REVISION}
RUN curl --proto '=https' --tlsv1.2 -fsSL --retry 5 --retry-delay 10 -o /opt/models/ggml-small.bin \
      https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin \
 && echo "${WHISPER_MODEL_SHA256}  /opt/models/ggml-small.bin" | sha256sum -c -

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
    HF_HOME=/opt/models/hf HF_HUB_OFFLINE=1 WHISPER_MODEL=/opt/models/ggml-small.bin
# FFmpeg, and the libraries Chrome's headless shell needs (T4).
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
      libnss3 libdbus-1-3 libatk1.0-0 libatk-bridge2.0-0 libgbm1 libasound2 \
      libxrandr2 libxkbcommon0 libxfixes3 libxcomposite1 libxdamage1 \
      libpango-1.0-0 libcairo2 libcups2 fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:0.13.7@sha256:96f40d3904aad8d0bd010539001d36c8e2188b981e1334471a90c4a1d93bb490 /uv /usr/local/bin/
COPY --from=whisper /usr/local/bin/whisper-cli /usr/local/bin/whisper-cli
COPY --from=rhubarb /opt/rhubarb /opt/rhubarb
ENV PATH=/opt/rhubarb:$PATH
COPY --from=voice /opt/uv-python /opt/uv-python
COPY --from=voice /opt/voice-venv /opt/voice-venv
COPY --from=voice /opt/models /opt/models
# A dedicated non-root user; numeric so Kubernetes runAsNonRoot can verify it.
RUN useradd --uid 65532 --user-group --create-home --shell /usr/sbin/nologin worker
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/packages/schema/package.json packages/schema/
COPY --from=build /app/packages/schema/dist packages/schema/dist
COPY --from=build /app/packages/agents/package.json packages/agents/
COPY --from=build /app/packages/agents/dist packages/agents/dist
COPY --from=build /app/packages/scenes/package.json packages/scenes/
COPY --from=build /app/packages/scenes/dist packages/scenes/dist
COPY --from=build /app/apps/worker/package.json apps/worker/
COPY --from=build /app/apps/worker/dist apps/worker/dist
# The headless shell, fetched at build time so a render never downloads.
RUN cd apps/worker && node -e "import('@remotion/renderer').then((r) => r.ensureBrowser({ chromeMode: 'headless-shell' }))"
COPY apps/worker/directed/directed_tts.py apps/worker/directed/
COPY apps/worker/voice/pyproject.toml apps/worker/voice/uv.lock apps/worker/voice/kokoro_tts.py apps/worker/voice/lexicon.py apps/worker/voice/lexicon.json apps/worker/voice/
WORKDIR /app/apps/worker
USER 65532:65532
CMD ["node", "dist/main.js"]
