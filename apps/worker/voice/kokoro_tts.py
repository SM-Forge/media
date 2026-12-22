"""Kokoro-82M with a stock voice (TRD §7 voice job, ADR-M7).

usage: kokoro_tts.py <text-file> <voice> <out.wav>
The voice's first letter is Kokoro's language code (a, b: English; f: French).
Prints one JSON line: the audio length, the device and the timings.
"""

import json
import os
import sys
import time

os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402
import torch  # noqa: E402
from kokoro import KPipeline  # noqa: E402

SAMPLE_RATE = 24000
REPO = "hexgrad/Kokoro-82M"


def main() -> None:
    text_file, voice, out = sys.argv[1:4]
    with open(text_file, encoding="utf-8") as f:
        text = f.read().strip()
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    t0 = time.perf_counter()
    pipe = KPipeline(lang_code=voice[0], device=device, repo_id=REPO)
    t1 = time.perf_counter()
    chunks = [np.asarray(a) for _, _, a in pipe(text, voice=voice, speed=1.0)]
    if not chunks:
        sys.exit("kokoro produced no audio")
    audio = np.concatenate(chunks)
    t2 = time.perf_counter()
    sf.write(out, audio, SAMPLE_RATE)
    print(
        json.dumps(
            {
                "audioSec": round(len(audio) / SAMPLE_RATE, 2),
                "device": device,
                "loadSec": round(t1 - t0, 2),
                "genSec": round(t2 - t1, 2),
            }
        )
    )


if __name__ == "__main__":
    main()
