# Studio image (service media-studio). Built from the repo root because the
# Studio uses the workspace packages. R0-03 moves this file to apps/studio/.
# Multi-arch bases pinned by digest (Renovate bumps them).
FROM node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS build
WORKDIR /app
COPY . .
RUN npm ci --ignore-scripts \
 && npm run build -w @media/schema -w @media/studio

# Production dependencies only: the Studio's own and those of the workspace
# packages it imports (resolved through node_modules/@media/* links).
FROM node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/schema/package.json packages/schema/
COPY packages/agents/package.json packages/agents/
COPY packages/scenes/package.json packages/scenes/
COPY apps/studio/package.json apps/studio/
COPY apps/worker/package.json apps/worker/
RUN npm ci --omit=dev --ignore-scripts -w @media/studio

FROM gcr.io/distroless/nodejs22-debian12:nonroot@sha256:13593b7570658e8477de39e2f4a1dd25db2f836d68a0ba771251572d23bb4f8e
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/packages/schema/package.json packages/schema/
COPY --from=build /app/packages/schema/dist packages/schema/dist
COPY --from=build /app/apps/studio/package.json apps/studio/
COPY --from=build /app/apps/studio/dist apps/studio/dist
# SQL migrations, applied by `node dist/main.js migrate` (the chart migration job).
COPY --from=build /app/apps/studio/drizzle apps/studio/drizzle
WORKDIR /app/apps/studio
EXPOSE 8080
# distroless "nonroot"; numeric so Kubernetes runAsNonRoot can verify it
USER 65532:65532
CMD ["dist/main.js"]
