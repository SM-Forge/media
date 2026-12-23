#!/bin/sh
# Builds Rhubarb Lip Sync from its pinned source (V11-02b, TRD §2) and
# installs it as <prefix>/rhubarb with its models in <prefix>/res, where the
# binary looks for them.
#
#   sh apps/worker/rhubarb/build.sh "$HOME/.local/opt/rhubarb"   # the Mac
#   sh apps/worker/rhubarb/build.sh /opt/rhubarb                 # the image
#
# Why from source: the released macOS build is x86_64 only (it would need
# Rosetta on Apple silicon) and the Linux one too (the image is also arm64).
# Needs a C++17 compiler, CMake ≥ 3.30, git, and Boost's headers
# (macOS: `brew install cmake boost`; Debian: `cmake g++ make git libboost-dev`).
set -eu

version=1.14.0
sha256=45acd039782c26f563a331f59769a5be7e0f6f337d8ee99f0cfd8a10da40ccdf
prefix="${1:?usage: build.sh <prefix>}"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
curl --proto '=https' --tlsv1.2 -fsSL --retry 5 --retry-delay 10 -o "$work/src.tar.gz" \
  "https://github.com/DanielSWolf/rhubarb-lip-sync/archive/refs/tags/v$version.tar.gz"
if command -v sha256sum >/dev/null; then
  echo "$sha256  $work/src.tar.gz" | sha256sum -c - >/dev/null
else
  echo "$sha256  $work/src.tar.gz" | shasum -a 256 -c - >/dev/null
fi
tar -xzf "$work/src.tar.gz" -C "$work"
src="$work/rhubarb-lip-sync-$version"

# The build fetches googletest with git; a broken user git config must not break it.
GIT_CONFIG_COUNT=0 cmake -S "$src" -B "$work/build" -DCMAKE_BUILD_TYPE=Release >/dev/null
GIT_CONFIG_COUNT=0 cmake --build "$work/build" --target rhubarb -j 4 >/dev/null

mkdir -p "$prefix"
rm -rf "$prefix/res"
cp "$work/build/rhubarb/rhubarb" "$prefix/rhubarb"
cp -R "$work/build/rhubarb/res" "$prefix/res"
cp "$src/LICENSE.md" "$prefix/LICENSE.md"
"$prefix/rhubarb" --version
