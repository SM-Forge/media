#!/bin/sh
# usage: build.sh <docker context>: the image, from the repo root. A tar, because
# .dockerignore leaves out the built files this image needs.
set -eu
cd "$(dirname "$0")/../.."
COPYFILE_DISABLE=1 tar cf - package.json package-lock.json packages/*/package.json apps/*/package.json \
  packages/*/dist apps/worker/dist spikes/render-linux |
  docker --context "$1" build -q -f spikes/render-linux/Dockerfile -t media-render-linux -
