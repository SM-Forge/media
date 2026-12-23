#!/bin/sh
# Installs, or removes, the media-worker launchd daemon (V1-26b, TRD §10.2).
# The owner runs it once, with sudo, from their own checkout of the repo:
#   sudo sh apps/worker/launchd/install.sh <project id of the Infisical project media-worker>
#   sudo sh apps/worker/launchd/install.sh --remove
# It copies the plist to /Library/LaunchDaemons, creates the log folder
# /Library/Logs/media-worker (readable by the staff group: the logs hold no
# secret), and starts the daemon. Running it again replaces the daemon.
set -eu

label=com.sm-forge.media-worker
plist=/Library/LaunchDaemons/$label.plist
logs=/Library/Logs/media-worker
here="$(cd "$(dirname "$0")" && pwd)"

if [ "$(id -u)" != 0 ]; then
  echo "install.sh: run it with sudo" >&2
  exit 1
fi

if [ "${1:-}" = "--remove" ]; then
  launchctl bootout "system/$label" 2>/dev/null || true
  rm -f "$plist"
  echo "removed $label (the logs stay in $logs)"
  exit 0
fi

project="${1:-}"
if ! printf '%s' "$project" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'; then
  echo "usage: sudo sh $0 <Infisical project id> | --remove" >&2
  exit 1
fi
id media-worker >/dev/null

mkdir -p "$logs"
chown media-worker:staff "$logs"
chmod 750 "$logs"

launchctl bootout "system/$label" 2>/dev/null || true
sed "s/@PROJECT_ID@/$project/" "$here/$label.plist" >"$plist"
chown root:wheel "$plist"
chmod 644 "$plist"
plutil -lint "$plist" >/dev/null
launchctl bootstrap system "$plist"
echo "started $label; logs: $logs/worker.log"
