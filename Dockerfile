# Studio image (service media-studio). Built from the repo root because the
# Studio uses the workspace packages. R0-03 moves this file to apps/studio/.
# Multi-arch bases pinned by digest (Renovate bumps them).
FROM node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS build
WORKDIR /app
COPY . .
RUN npm ci --ignore-scripts \
 && npm run build -w @media/schema -w @media/agents -w @media/scenes -w @media/studio

FROM gcr.io/distroless/nodejs22-debian12:nonroot@sha256:13593b7570658e8477de39e2f4a1dd25db2f836d68a0ba771251572d23bb4f8e
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY --from=build /app/apps/studio/package.json ./
COPY --from=build /app/apps/studio/dist ./dist
EXPOSE 8080
# distroless "nonroot"; numeric so Kubernetes runAsNonRoot can verify it
USER 65532:65532
CMD ["dist/main.js"]
