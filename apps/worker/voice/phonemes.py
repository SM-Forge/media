"""The phonemes Kokoro would speak for a text, with the lexicon (V1-29b).

usage: phonemes.py <lang-code> <text> [<text> ...]
Prints one JSON line per text: its phonemes, and any symbol that Kokoro's
vocabulary lacks (it would be dropped silently). No model is loaded.
"""

import json
import os
import sys
import warnings

warnings.filterwarnings("ignore")

from huggingface_hub import hf_hub_download  # noqa: E402
from kokoro import KPipeline  # noqa: E402

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lexicon  # noqa: E402

REPO = "hexgrad/Kokoro-82M"


def main() -> None:
    lang_code, texts = sys.argv[1], sys.argv[2:]
    with open(hf_hub_download(REPO, "config.json"), encoding="utf-8") as f:
        vocab = set(json.load(f)["vocab"])
    pipe = KPipeline(lang_code=lang_code, model=False, repo_id=REPO)
    for text in texts:
        spoken = lexicon.apply(pipe, lang_code, text)
        phonemes = " ".join(r.phonemes for r in pipe(spoken))
        unknown = sorted({c for c in phonemes if c not in vocab and not c.isspace()})
        print(json.dumps({"text": text, "phonemes": phonemes, "unknown": unknown}, ensure_ascii=False))
        # apply() wraps the French G2P each time; undo it for the next text.
        if isinstance(pipe.g2p, lexicon.LexiconG2P):
            pipe.g2p = pipe.g2p.inner


if __name__ == "__main__":
    main()
