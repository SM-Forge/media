# spikes/ — Phase 0 feasibility tests (TRD §12)

Throw-away code. **Nothing in `apps/` or `packages/` imports it** (lint-enforced),
it is not an npm workspace, and CI does not build it. Results go to
`docs/phase0/T<n>.md`.

Rules while the `media-worker` user does not exist (until CP-1): run in the
owner's account on **trusted inputs only** (no web content given to agents).
Model weights, renders and audio stay outside Git (`spikes/.gitignore`).

## Runtimes

| Runtime     | Where                                                                    | How                                  |
| ----------- | ------------------------------------------------------------------------ | ------------------------------------ |
| `macos-gpu` | Native on the owner's Mac (Apple M5, 10 cores, 24 GB)                    | Run commands directly from `spikes/` |
| `linux-cpu` | Docker image `linux-cpu/Dockerfile`, capped at **4 CPUs, 6 GB, no swap** | `bin/linux-cpu.sh <dir> "<command>"` |

`linux-cpu` runs in a dedicated Colima VM (`colima start --profile media-cpu
--cpu 4 --memory 7 --vm-type vz`), Docker context `colima-media-cpu`, because
the Docker Desktop VM on this Mac has only 4.8 GB, less than the 6 GB cap.
Build the image once: `docker --context colima-media-cpu build -t
media-spikes-linux-cpu:p0 linux-cpu`. Linux `node_modules` and `.venv` live in
Docker volumes, so they never mix with the Mac's. `bin/linux-cpu.sh` prints the
container's peak memory (`memory.peak`, cgroup v2) after each command.

**Gap to production:** the container is native **arm64**; the homelab VM is
**amd64** (i5-12th gen). Timings are indicative until PR-05 measures on the VM
itself.

## Tool versions (P0-01, 2026-12-22)

`bin/versions.sh` prints these rows.

| Tool                 | `macos-gpu`                        | `linux-cpu`                     |
| -------------------- | ---------------------------------- | ------------------------------- |
| OS / arch            | macOS 27.0, arm64                  | Debian 13 (trixie), aarch64     |
| Node                 | 22.15.0                            | 22.24.0                         |
| FFmpeg               | 9.0.2 (Homebrew)                   | 7.1.6 (Debian)                  |
| whisper.cpp          | 1.9.6 (Homebrew, **Metal**)        | 1.9.6 (built from source, CPU)  |
| Remotion             | 4.0.551                            | 4.0.551                         |
| Browser for Remotion | Chrome for Testing (see finding 1) | chrome-headless-shell (default) |
| uv                   | 0.13.7                             | 0.13.7                          |
| Python               | 3.12.6                             | 3.12.16                         |
| PyTorch              | 2.16.0 (**MPS**)                   | 2.16.0+cpu                      |
| MLX                  | 0.33.0 (**Metal GPU**)             | n/a (macOS only)                |

Pins: `remotion/package-lock.json`, `python/uv.lock` (PyTorch CPU wheels on
Linux), base images by digest in `linux-cpu/Dockerfile`.

## Hello checks (P0-01 "Done when")

| Check                                                                     | `macos-gpu`                       | `linux-cpu`                                               |
| ------------------------------------------------------------------------- | --------------------------------- | --------------------------------------------------------- |
| Remotion hello render (`remotion/render-hello.mjs`, 90 frames, 1080×1920) | ✅ render 10.5 s, bundle 1.6 s    | ✅ render 2.4 s, bundle 8.0 s; peak 2.9 GB incl. `npm ci` |
| GPU / CPU backends (`python/hello_gpu.py`)                                | ✅ MLX on `gpu`, PyTorch on `mps` | ✅ PyTorch on `cpu`                                       |
| whisper.cpp word timings (`ggml-small`, a 3.6 s clip)                     | ✅ Metal backend                  | ✅ CPU backend; peak 1.2 GB                               |

## Findings for later tasks

1. **Remotion on macOS 27:** the default `chrome-headless-shell` never fires
   `requestAnimationFrame`, so "Waiting for root component to load" times out.
   `chromeMode: "chrome-for-testing"` works. The worker must make the browser
   mode configurable per runtime (V1-09/V1-20).
2. **Pixel format:** the Mac render came out `yuvj420p` (full range), the Linux
   one `yuv420p`. TRD §8 requires `yuv420p`; T4 pins it explicitly.
3. **PyTorch on Linux** must come from the CPU wheel index; the default wheel
   bundles CUDA (much larger, useless on the homelab).

## Layout

| Path                   | What                                                       |
| ---------------------- | ---------------------------------------------------------- |
| `bin/versions.sh`      | Tool versions as table rows                                |
| `bin/linux-cpu.sh`     | Run a command in the capped `linux-cpu` container          |
| `linux-cpu/Dockerfile` | The `linux-cpu` runtime image                              |
| `remotion/`            | Remotion hello render (P0-01); T4 adds its scenes in `t4/` |
| `python/`              | uv project: MLX, PyTorch; voice engines are added in T1a   |
