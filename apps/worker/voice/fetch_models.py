"""Fetches the voice models at image build time, pinned, so jobs never download (TRD §10.3).

usage: fetch_models.py <kokoro-revision>
Kokoro-82M at the given commit (weights, config, voices), then one short
take per default voice: it fills the caches the engine reads at run time
(spaCy's English model, espeak-ng data) and proves the engine works here.
"""

import os
import subprocess
import sys
import tempfile

from huggingface_hub import snapshot_download

REPO = "hexgrad/Kokoro-82M"
VOICES = {"af_heart": "Git keeps snapshots.", "ff_siwis": "Git garde des instantanés."}


def main() -> None:
    revision = sys.argv[1]
    path = snapshot_download(
        REPO,
        revision="main",
        allow_patterns=["config.json", "kokoro-v1_0.pth", "voices/*.pt"],
    )
    if os.path.basename(path) != revision:
        sys.exit(f"{REPO} main is at {os.path.basename(path)}, pinned {revision}: re-run T1a, then bump the pin")
    here = os.path.dirname(os.path.abspath(__file__))
    with tempfile.TemporaryDirectory() as tmp:
        for voice, text in VOICES.items():
            src = os.path.join(tmp, f"{voice}.txt")
            with open(src, "w", encoding="utf-8") as f:
                f.write(text)
            subprocess.run(
                [sys.executable, os.path.join(here, "kokoro_tts.py"), f"{voice}.txt", voice, f"{voice}.wav"],
                check=True,
                cwd=tmp,
            )


if __name__ == "__main__":
    main()
