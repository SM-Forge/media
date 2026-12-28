"""Makes a two-sound library in the given folder, for the smoke test: no real
sound, only what the model needs to prove that it loads and hears (POC-5)."""

import json
import sys
import wave
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "sounds"))

import numpy as np  # noqa: E402

from library import RATE, Words  # noqa: E402

root = Path(sys.argv[1])
(root / "sounds").mkdir(parents=True)
noise = np.random.default_rng(1).uniform(-0.5, 0.5, RATE)
tone = 0.5 * np.sin(2 * np.pi * 880 * np.arange(RATE) / RATE)
words = Words()
sounds, heard = {}, []
for name, samples, title in (("smoke-noise", noise, "Soft whoosh of air"), ("smoke-tone", tone, "Electronic beep tone")):
    with wave.open(str(root / "sounds" / f"{name}.wav"), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(RATE)
        out.writeframes((samples * 32767).astype("<i2").tobytes())
    sounds[name] = {"file": f"{name}.wav", "title": title, "collection": "smoke", "source": "generated",
                    "licence": "CC0-1.0", "credit": None, "page": None, "seconds": 1.0}
    heard.append(words.hear([samples.astype(np.float32)])[0])
(root / "sounds.json").write_text(json.dumps(sounds), "utf8")
np.savez(root / "ears.npz", e=np.array(heard), id=np.array(list(sounds)), at=np.zeros(len(sounds), np.float32))
np.save(root / "titles.npy", words([s["title"] for s in sounds.values()]))
