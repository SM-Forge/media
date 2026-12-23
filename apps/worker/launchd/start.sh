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

set -a
# shellcheck source=/dev/null
. "$identity"
set +a
INFISICAL_TOKEN="$(infisical login --method=universal-auth --silent --plain)"
unset INFISICAL_UNIVERSAL_AUTH_CLIENT_ID INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET
export INFISICAL_TOKEN

# The worker gets the secrets, not the Infisical token (`env -u`).
exec infisical run --projectId="$WORKER_PROJECT_ID" --env=dev --path=/ --silent -- \
  env -u INFISICAL_TOKEN node apps/worker/dist/main.js
