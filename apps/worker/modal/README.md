# Aiden on Modal (ADR-M31)

Use the Modal CLI (tested with 1.7.1) from the repository root. Deploy
with `modal deploy apps/worker/modal/aiden.py`. The image contains the
[Apache-2.0 CustomVoice model](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice).
The GPU function uses the pinned Torch and Qwen packages. FastAPI is in
the small CPU image only, to check requests before starting the GPU.

Create a separate [Modal proxy token](https://modal.com/docs/guide/webhook-proxy-auth)
for the worker. Capture the JSON output of `modal workspace proxy-tokens create`
directly into a secret manager. Allow it in the deployment environment with
`modal workspace proxy-tokens allow`. The worker needs the HTTPS function
address in `MODAL_VOICE_URL` and the token's Authorization value without the
Bearer prefix in `MODAL_VOICE_KEY`. Never give either to the Studio. Unset both
and restart the worker to return to local generation.

The worker starts a batch with POST, polls its opaque ID with GET and cancels
with DELETE. Polling renews a 45-second lease. After a lost worker the GPU
checks the lease before loading the model and between lines. A batch has a
420-second hard limit. The worker allows ten minutes including scheduling.
Each round logs elapsed GPU function time and queue time (including cold
start). The estimate uses [Modal rates](https://modal.com/pricing) for the
chip, one CPU core and 8 GiB. It excludes idle time, startup and the web
function. Use `modal billing report --for today` for actual charges.

Run `python3 apps/worker/modal/test_aiden.py` for the CPU admission rules.
The worker tests use a fake HTTP service. Neither test needs an account.
