"""Kokoro-82M with a stock voice (TRD §7 voice job, ADR-M7).

usage: kokoro_tts.py <text-file> <voice> <out.wav> [speed] [parts-dir]
Every path must be inside the current directory (the job's private folder).
With a parts folder (a bare name in the current directory), each of Kokoro's
chunks is also written there as
`NN.wav`: one per line of the text, so one per sentence when the text has one
sentence per line (the input of the clone's voice conversion, ADR-M7).
The voice's first letter is Kokoro's language code (a, b: English; f: French).
Prints one JSON line: the audio length, the device and the timings.
"""

import json
import os
import re
import sys
import time

os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402
import torch  # noqa: E402
from kokoro import KPipeline  # noqa: E402

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lexicon  # noqa: E402

SAMPLE_RATE = 24000
REPO = "hexgrad/Kokoro-82M"


def inside_cwd(path: str) -> str:
    """The resolved path, if it is inside the current directory; exits otherwise."""
    here = os.path.realpath(os.getcwd())
    resolved = os.path.realpath(os.path.join(here, path))
    if os.path.commonpath([here, resolved]) != here:
        sys.exit(f"{path} is outside the working directory")
    return resolved


def main() -> None:
    text_file, voice, out = sys.argv[1:4]
    # The speaking rate (V1-29a): 1.0 is Kokoro's own.
    speed = float(sys.argv[4]) if len(sys.argv) > 4 else 1.0
    if not 0.5 <= speed <= 2.0:
        sys.exit(f"speed {speed} is outside 0.5-2.0")
    parts = None
    if len(sys.argv) > 5:
        name = os.path.basename(sys.argv[5])
        if name != sys.argv[5] or name in ("", ".", ".."):
            sys.exit(f"{sys.argv[5]} is not a name in the working directory")
        parts = os.path.join(os.getcwd(), name)
    text_file, out = inside_cwd(text_file), inside_cwd(out)
    if not re.fullmatch(r"[a-z][fm]_[a-z0-9]+", voice):
        sys.exit(f"{voice} is not a Kokoro voice name")
    with open(text_file, encoding="utf-8") as f:
        text = f.read().strip()
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    t0 = time.perf_counter()
    pipe = KPipeline(lang_code=voice[0], device=device, repo_id=REPO)
    # Tech words as developers say them (V1-29b).
    text = lexicon.apply(pipe, voice[0], text)
    t1 = time.perf_counter()
    chunks = [np.asarray(a) for _, _, a in pipe(text, voice=voice, speed=speed)]
    if not chunks:
        sys.exit("kokoro produced no audio")
    audio = np.concatenate(chunks)
    t2 = time.perf_counter()
    sf.write(out, audio, SAMPLE_RATE)
    if parts is not None:
        os.makedirs(parts, exist_ok=True)
        for i, chunk in enumerate(chunks):
            sf.write(os.path.join(parts, f"{i:02d}.wav"), chunk, SAMPLE_RATE)
    print(
        json.dumps(
            {
                "audioSec": round(len(audio) / SAMPLE_RATE, 2),
                "speed": speed,
                "parts": len(chunks) if parts is not None else 0,
                "device": device,
                "loadSec": round(t1 - t0, 2),
                "genSec": round(t2 - t1, 2),
            }
        )
    )


if __name__ == "__main__":
    main()
