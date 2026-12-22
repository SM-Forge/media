#!/usr/bin/env bash
# Prints the Phase 0 tool versions as Markdown table rows (P0-01).
# usage: bin/versions.sh  (run from spikes/, natively or inside the linux-cpu image)
set -uo pipefail
cd "$(dirname "$0")/.."
row() { printf '| %s | %s |\n' "$1" "$2"; }
row "runtime" "${WORKER_RUNTIME:-macos-gpu} ($(uname -s) $(uname -m))"
row "node" "$(node --version)"
row "ffmpeg" "$(ffmpeg -version | head -1 | awk '{print $3}')"
row "whisper.cpp" "$(whisper-cli --version 2>&1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1)"
row "uv" "$(uv --version | awk '{print $2}')"
row "remotion" "$(node -p "require('./remotion/node_modules/remotion/package.json').version" 2>/dev/null || echo 'not installed')"
row "python (spikes env)" "$(cd python && uv run -q python -c 'import platform; print(platform.python_version())' 2>/dev/null)"
row "torch" "$(cd python && uv run -q python -c 'import torch; print(torch.__version__)' 2>/dev/null)"
row "mlx" "$(cd python && uv run -q python -c 'import mlx.core as m; print(m.__version__)' 2>/dev/null || echo 'n/a (macOS only)')"
