# Smoke test of the worker image

No AI, no network, no Studio: each program answers with its version, the voice,
whisper.cpp and the sound model load, a sound is found and cut, and both
browsers start. Run it from the repository root with the settings of
production (the image holds this folder as `smoke/`):

```sh
docker run --rm --init --network none \
  --read-only --user 65532:65532 --cap-drop ALL \
  --security-opt no-new-privileges \
  --security-opt seccomp=deploy/poc/seccomp-worker.json \
  --shm-size 1g --tmpfs /tmp:exec --tmpfs /home/worker:uid=65532,gid=65532 \
  <image> node smoke/smoke.mjs
```

`claude` is in no image, so here the test only says that it is not installed.
In a deployed worker, `deploy/poc/poc.sh smoke` runs it with
`--require-claude` (docs/POC.md).

## What the worker needs to run as a container

- **Writable:** `/home/worker` (a volume: `claude`, and `codex`'s login in
  `.codex`) and `/tmp` (the work folder). The store of drawn scenes is
  `/tmp/media-parts-65532`; a volume there keeps it across restarts. The root
  file system can be read-only.
- **`claude`:** a volume at `/opt/claude`, filled once by
  `sh /opt/claude-lock/install.sh` (network needed, no secret), then mounted
  read-only.
- **Sounds:** the library is never in the image (the licences of most sounds do
  not allow publishing them). Mount a copy read-only at `/sounds`, with an empty
  folder `online/` in it, and a writable volume at `/sounds/online` for the
  sounds found online. Without it the worker starts, says so in its log, and
  films get no sound effects.
- **Browser:** the research's browser builds its own sandbox from user
  namespaces. `deploy/poc/seccomp-worker.json` is Docker's default profile and
  the four calls that needs; the host must allow unprivileged user namespaces.
