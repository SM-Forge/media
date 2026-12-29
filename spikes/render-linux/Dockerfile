# The worker's render alone, on Linux (V12-42). Built from the repo root after
# `npm run build`, for the computer it runs on:
#   sh spikes/render-linux/build.sh <docker context>
FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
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
