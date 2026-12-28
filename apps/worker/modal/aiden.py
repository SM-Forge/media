"""ADR-M31. Deploy with Modal 1.7.1 with a worker-only Modal proxy token."""
import base64
import contextlib
import io
import json
import os
import time
import uuid
from unittest.mock import patch

import modal

# Qwen3-TTS CustomVoice, Apache-2.0. No Base model or voice samples.
REPO = "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice"
REV = "0c0e3051f131929182e2c023b9537f8b1c68adfe"


def fetch():
    from huggingface_hub import snapshot_download
    snapshot_download(REPO, revision=REV, local_dir="/model")


image = (modal.Image.debian_slim(python_version="3.12")
         .apt_install("sox", "libsndfile1", "ffmpeg")
         .pip_install("torch==2.9.1", "torchaudio==2.9.1", "qwen-tts==0.1.1")
         .run_function(fetch, timeout=1200))
app = modal.App("media-aiden")
leases = modal.Dict.from_name("media-aiden-jobs", create_if_missing=True)


def valid(job):
    def integer(n, low, high):
        return type(n) is int and low <= n <= high

    def prose(s, limit):
        return (isinstance(s, str) and 0 < len(s) <= limit and s.strip()
                and "base64," not in s.lower() and all(len(w) <= 100 for w in s.split()))

    if not (isinstance(job, dict) and set(job) == {"lines", "voice", "first", "takes", "seed"}
            and job["voice"] == "aiden" and integer(job["seed"], 0, 9999)
            and integer(job["first"], 0, 11) and integer(job["takes"], 1, 4)
            and job["first"] + job["takes"] <= 12
            and isinstance(job["lines"], list) and 1 <= len(job["lines"]) <= 64):
        return False
    seen = set()
    for line in job["lines"]:
        if not (isinstance(line, dict) and set(line) == {"line", "text", "direction"}
                and integer(line["line"], 0, 63) and line["line"] not in seen
                and prose(line["text"], 600) and prose(line["direction"], 600)):
            return False
        seen.add(line["line"])
    return sum(len(line["text"]) for line in job["lines"]) <= 6000


def generate(model, job, line):
    """Transformers samples the batch with one multinomial call per step.
    Give each row its own RNG, including on retakes (directed_tts.py)."""
    import torch

    n = job["takes"]
    seeds = [job["seed"] * 100_000 + t * 1000 + line["line"]
             for t in range(job["first"], job["first"] + n)]
    torch.manual_seed(seeds[0])
    streams = [torch.Generator(device="cuda").manual_seed(s) for s in seeds]
    sample = torch.multinomial

    def rows(probs, *args, **kwargs):
        if probs.ndim != 2 or probs.shape[0] != n or not probs.is_cuda:
            return sample(probs, *args, **kwargs)
        return torch.cat([sample(row, *args, generator=g, **kwargs)
                          for row, g in zip(probs.split(1), streams)])

    # A container serves one input at a time.
    with patch.object(torch, "multinomial", rows):
        return model.generate_custom_voice(
            text=[line["text"]] * n, language=["English"] * n, speaker=["Aiden"] * n,
            instruct=[line["direction"]] * n, temperature=0.75, max_new_tokens=400)


@app.function(image=image, gpu=["L4", "A10"], memory=8192, timeout=420,
              max_containers=1, scaledown_window=2, retries=0)
def speak(job, token, queued):
    start = time.time()

    def alive():
        return time.time() - leases.get(token, ("", 0))[1] < 45

    if not alive():
        return None
    # Model warnings and exceptions can include the input.
    with open(os.devnull, "w") as sink, contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
        try:
            import torch
            import soundfile as sf
            from qwen_tts import Qwen3TTSModel
            chip = "L4" if "L4" in torch.cuda.get_device_name(0) else "A10"
            model = Qwen3TTSModel.from_pretrained(
                "/model", device_map="cuda:0", dtype=torch.bfloat16, attn_implementation="sdpa")
            files = {}
            size = 0
            for line in job["lines"]:
                if not alive():
                    return None
                wavs, sr = generate(model, job, line)
                if sr != 24000 or len(wavs) != job["takes"]:
                    return None
                for t, wav in enumerate(wavs, job["first"]):
                    buf = io.BytesIO()
                    sf.write(buf, wav, sr, format="WAV", subtype="PCM_16")
                    size += buf.tell()
                    if size > 36_000_000:
                        return None
                    files[f"{line['line']:02d}-{t}.wav"] = base64.b64encode(buf.getvalue()).decode()
            return dict(files=files, chip=chip, seconds=time.time()-start, wait=max(0, start-queued))
        except Exception:
            return None


@app.function(image=modal.Image.debian_slim(python_version="3.12").pip_install("fastapi==0.115.12"))
@modal.asgi_app(requires_proxy_auth=True)
def api():
    from fastapi import FastAPI, Request, Response

    web = FastAPI(openapi_url=None)

    @web.post("/")
    async def start(request: Request):
        if request.headers.get("content-type") != "application/json" or request.query_params:
            return Response(status_code=400)
        body = bytearray()
        async for part in request.stream():
            body.extend(part)
            if len(body) > 65536:
                return Response(status_code=413)
        try:
            job = json.loads(body)
        except (ValueError, RecursionError):
            return Response(status_code=400)
        if not valid(job):
            return Response(status_code=400)
        token = uuid.uuid4().hex
        now = time.time()
        await leases.put.aio(token, ("", now))
        call = await speak.spawn.aio(job, token, now)
        await leases.put.aio(token, (call.object_id, now))
        return {"id": token}

    @web.api_route("/{token}", methods=["GET", "DELETE"])
    async def result(token: str, request: Request):
        entry = await leases.get.aio(token)
        if not entry:
            return Response(status_code=404)
        call = modal.FunctionCall.from_id(entry[0])
        if request.method == "DELETE":
            await leases.pop.aio(token, None)
            await call.cancel.aio(terminate_containers=True)
            return Response(status_code=204)
        await leases.put.aio(token, (entry[0], time.time()))
        try:
            value = await call.get.aio(timeout=0)
        except TimeoutError:
            return Response(status_code=202)
        except Exception:
            value = None
        await leases.pop.aio(token, None)
        return value or Response(status_code=502)

    return web
