#!/bin/sh
# Installs `claude` from the lock next to this script into a volume (POC-5):
# its licence grants no redistribution, so no image of ours holds the program.
#
#   sh install.sh [folder of the volume, /opt/claude]
#
# Each lock has a folder of its own, named by its hash, and the image's
# /opt/cli/bin/claude points into the one of its lock: an older image finds its
# own version again. A folder gets its name only once everything is in it, and
# one that is there is not downloaded again, so a start needs no network then.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
root=${1:-/opt/claude}
want=$(sha256sum "$here/package-lock.json" | cut -c1-16)
target=$root/$want

# A download that was cut off.
rm -rf "$root"/new.*

if [ -x "$target/bin/claude" ]; then
  echo "claude: $want is installed"
else
  echo "claude: installing $want ..."
  new=$(mktemp -d "$root/new.XXXXXX")
  cp "$here/package.json" "$here/package-lock.json" "$new"
  (
    cd "$new"
    HOME=/tmp npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
      --no-update-notifier --cache "$new/.cache"
    rm -rf .cache node_modules/@anthropic-ai/claude-code-linux-*-musl
    mkdir bin
    ln -s "../node_modules/@anthropic-ai/claude-code-linux-$(node -p process.arch)/claude" bin/claude
    # It starts, or it is not installed.
    HOME=/tmp bin/claude --version
  )
  rm -rf "$target"
  mv "$new" "$target"
  echo "claude: $want installed"
fi

# Kept: this one and the one used before it, so going back needs no download.
touch "$target"
previous=
for folder in "$root"/????????????????; do
  [ -d "$folder" ] && [ "$folder" != "$target" ] || continue
  if [ -z "$previous" ]; then
    previous=$folder
  elif [ -n "$(find "$folder" -maxdepth 0 -newer "$previous")" ]; then
    rm -rf "$previous"
    previous=$folder
  else
    rm -rf "$folder"
  fi
done
