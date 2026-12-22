# Phase 0 linux-cpu runtime (TRD §12): approximates the homelab K3s VM.
# Run it capped: docker run --cpus 4 --memory 6g … (spikes/README.md).
# Arch: native arm64 on the Mac; the homelab is amd64 (gap recorded in T4/T1a).
FROM node:22-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298
COPY --from=ghcr.io/astral-sh/uv:0.13.7@sha256:96f40d3904aad8d0bd010539001d36c8e2188b981e1334471a90c4a1d93bb490 /uv /uvx /usr/local/bin/

# FFmpeg, build tools for whisper.cpp, and the libraries Chrome needs (Remotion).
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg python3 python3-venv ca-certificates git cmake g++ make time procps jq \
      libnss3 libdbus-1-3 libatk1.0-0 libatk-bridge2.0-0 libgbm1 libasound2 \
      libxrandr2 libxkbcommon0 libxfixes3 libxcomposite1 libxdamage1 \
      libpango-1.0-0 libcairo2 libcups2 fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*

# whisper.cpp, CPU build, same version as the Mac.
ARG WHISPER_CPP_VERSION=v1.9.6
RUN git clone --depth 1 --branch ${WHISPER_CPP_VERSION} https://github.com/ggml-org/whisper.cpp /opt/whisper.cpp \
 && cmake -S /opt/whisper.cpp -B /opt/whisper.cpp/build -DCMAKE_BUILD_TYPE=Release -DWHISPER_BUILD_TESTS=OFF \
 && cmake --build /opt/whisper.cpp/build -j 4 --config Release \
 && ln -s /opt/whisper.cpp/build/bin/whisper-cli /usr/local/bin/whisper-cli

ENV WORKER_RUNTIME=linux-cpu UV_LINK_MODE=copy
WORKDIR /spikes
