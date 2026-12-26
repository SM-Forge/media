# The worker's render alone, on Linux (V12-42). Built from the repo root after
# `npm run build`, for the computer it runs on:
#   sh spikes/render-linux/build.sh <docker context>
FROM node:22-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates ffmpeg \
      libnss3 libdbus-1-3 libatk1.0-0 libatk-bridge2.0-0 libgbm1 libasound2 \
      libxrandr2 libxkbcommon0 libxfixes3 libxcomposite1 libxdamage1 \
      libpango-1.0-0 libcairo2 libcups2 fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/schema/package.json packages/schema/
COPY packages/agents/package.json packages/agents/
COPY packages/scenes/package.json packages/scenes/
COPY apps/studio/package.json apps/studio/
COPY apps/worker/package.json apps/worker/
RUN npm ci --omit=dev --ignore-scripts -w @media/worker
RUN cd apps/worker && node -e "import('@remotion/renderer').then((r) => r.ensureBrowser({ chromeMode: 'headless-shell' }))"
COPY packages/schema/dist packages/schema/dist
COPY packages/agents/dist packages/agents/dist
COPY packages/scenes/dist packages/scenes/dist
COPY apps/worker/dist apps/worker/dist
COPY spikes/render-linux/render.mjs /spike/render.mjs
ENV REPO=/app
