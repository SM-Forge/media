#!/usr/bin/env bash
# Prints one "<service>=true|false" line per deployable workspace (R0-03).
# A service is "changed" when the diff touches its folder or shared inputs
# (packages/, the root manifests, the workflows). Without a usable base (a
# new branch, a force push), every service counts as changed.
# usage: changed-services.sh <base-sha> <head-sha>
set -euo pipefail
base="${1:-}"
head="${2:-HEAD}"
shared='^(packages/|package\.json$|package-lock\.json$|tsconfig\.base\.json$|\.dockerignore$|\.github/workflows/|\.github/scripts/)'

if [[ -z "$base" || "$base" =~ ^0+$ ]] || ! git cat-file -e "${base}^{commit}" 2>/dev/null; then
  files="*"
else
  files="$(git diff --name-only "$base" "$head")"
fi

for svc in media-studio:apps/studio media-worker:apps/worker; do
  name="${svc%%:*}"
  dir="${svc#*:}"
  changed=false
  # A workspace without a Dockerfile has no image yet.
  if [[ -f "$dir/Dockerfile" ]]; then
    if [[ "$files" == "*" ]] || grep -qE "^${dir}/|${shared}" <<<"$files"; then
      changed=true
    fi
  fi
  echo "${name}=${changed}"
done
