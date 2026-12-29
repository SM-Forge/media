# Studio image (service media-studio). Build context: the repo root, because
# the Studio uses the workspace packages (R0-03).
# Multi-arch bases pinned by digest (Renovate bumps them).
FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
WORKDIR /app
COPY . .
RUN npm ci --ignore-scripts \
 && npm run build -w @media/schema -w @media/studio

# Production dependencies only: the Studio's own and those of the workspace
# packages it imports (resolved through node_modules/@media/* links).
FROM node:26-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/schema/package.json packages/schema/
COPY packages/agents/package.json packages/agents/
COPY packages/scenes/package.json packages/scenes/
COPY apps/studio/package.json apps/studio/
COPY apps/worker/package.json apps/worker/
RUN npm ci --omit=dev --ignore-scripts -w @media/studio

# PostgreSQL clients from the same Debian release as the distroless runtime.
# Bring only the clients and their libraries, using the runtime's glibc.
FROM postgres:17-bookworm@sha256:b05ed042e6779f57c6a9b67eb475035c254a7ac8b6dfb1280491aa5bd83da3b8 AS pg-client
RUN mkdir -p /pg-client/bin /pg-client/lib \
 && cp /usr/lib/postgresql/17/bin/pg_dump /usr/lib/postgresql/17/bin/pg_restore /usr/lib/postgresql/17/bin/psql /pg-client/bin/ \
 && ldd /pg-client/bin/* \
    | awk '$2 == "=>" && $1 !~ /^lib(c|m|pthread|resolv|dl|rt)\.so\./ { print $3 }' \
    | sort -u \
    | xargs -r cp -L -t /pg-client/lib

FROM gcr.io/distroless/nodejs22-debian12:nonroot@sha256:13593b7570658e8477de39e2f4a1dd25db2f836d68a0ba771251572d23bb4f8e
WORKDIR /app
ENV NODE_ENV=production PORT=8080
ENV PATH="/opt/pg-client/bin:${PATH}" PG_CLIENT_LIB=/opt/pg-client/lib
COPY --from=pg-client /pg-client /opt/pg-client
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
