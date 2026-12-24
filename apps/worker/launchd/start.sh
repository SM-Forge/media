#!/bin/sh
# Starts the native worker under launchd as `media-worker` (V1-26b, TRD §10.2).
#
# A daemon has no unlocked Keychain, so it cannot use the `infisical` or
# `claude` logins stored there. It signs in to Infisical as a machine identity
# instead: the identity's client id and secret are in
# ~/.config/media-worker/identity (mode 600, never in Git), and the identity
# can read only the project that holds the worker's own secrets
# (WORKER_TOKEN, CLAUDE_CODE_OAUTH_TOKEN, YOUTUBE_API_KEY), never the
# storage keys (TC-3).
set -eu

# First the update to `main` (V12-12, ADR-M13), before any secret is read; a
# failed one never stops the worker. The update may replace this file, so the
# script starts again from its new version.
if [ -z "${WORKER_SELF_UPDATE:-}" ] && [ -f apps/worker/launchd/update.sh ]; then
  if [ -e "$HOME/.config/media-worker/no-self-update" ]; then
    WORKER_SELF_UPDATE=off
  else
    WORKER_SELF_UPDATE=on
    sh apps/worker/launchd/update.sh || true
  fi
  export WORKER_SELF_UPDATE
  exec /bin/sh "$0"
fi

identity="$HOME/.config/media-worker/identity"
if [ ! -f "$identity" ]; then
  echo "start.sh: $identity is missing (see README, native worker)" >&2
  exit 78
fi
if [ -z "$(find "$identity" -prune -perm 600)" ]; then
  echo "start.sh: $identity must be mode 600" >&2
  exit 78
fi
: "${WORKER_PROJECT_ID:?set by the launchd plist}"

# The file is read as KEY=value lines, never run as shell code: a value with
# shell characters (a pasted `<…>`) stays a value.
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    INFISICAL_UNIVERSAL_AUTH_CLIENT_ID=*) INFISICAL_UNIVERSAL_AUTH_CLIENT_ID="${line#*=}" ;;
    INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET=*) INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET="${line#*=}" ;;
  esac
done <"$identity"
# A client id is a UUID; the value itself is never printed.
uuid='[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f]-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
# shellcheck disable=SC2254
case "${INFISICAL_UNIVERSAL_AUTH_CLIENT_ID:-}" in
  $uuid) ;;
  *)
    echo "start.sh: the client id in $identity is not a UUID (no < > around it; see README)" >&2
    exit 78
    ;;
esac
if [ -z "${INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET:-}" ]; then
  echo "start.sh: $identity has no client secret" >&2
  exit 78
fi
export INFISICAL_UNIVERSAL_AUTH_CLIENT_ID INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET
INFISICAL_TOKEN="$(infisical login --method=universal-auth --silent --plain)"
unset INFISICAL_UNIVERSAL_AUTH_CLIENT_ID INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET
export INFISICAL_TOKEN

# The worker gets the secrets, not the Infisical token (`env -u`).
exec infisical run --projectId="$WORKER_PROJECT_ID" --env=dev --path=/ --silent -- \
  env -u INFISICAL_TOKEN node apps/worker/dist/main.js
