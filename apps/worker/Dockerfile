# Worker image (service media-worker), the linux-cpu runtime (TRD §10.1, §10.3).
# Built from the repo root because the worker uses the workspace packages.
# The pipeline tasks add their tools here (FFmpeg, Chrome libraries,
# whisper.cpp, the voice engines, the claude and codex CLIs).
# Multi-arch bases pinned by digest (Renovate bumps them).
FROM node:22-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298 AS build
WORKDIR /app
COPY . .
RUN npm ci --ignore-scripts \
 && npm run build -w @media/schema -w @media/agents -w @media/scenes -w @media/worker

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
ENV NODE_ENV=production WORKER_RUNTIME=linux-cpu WORKDIR_ROOT=/tmp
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
WORKDIR /app/apps/worker
USER 65532:65532
CMD ["node", "dist/main.js"]
