"""The owner's cloned voice with Chatterbox (MIT), macos-gpu only (ADR-M7, T1/T2).

usage:
  chatterbox_clone.py ref <out.wav> <sample.wav>...
      The 10 s reference clip: the window with the most speech that starts and
      ends in a pause, across the owner's samples.
  chatterbox_clone.py tts <en|fr> <text-file> <ref.wav> <out.wav> <exaggeration> <temperature> <seed>
      A direct clone: the English model for en, the Multilingual model for fr.
      0.5, 0.8 and 0 are Chatterbox's own exaggeration and temperature, and
      the first take.
  chatterbox_clone.py vc <ref.wav> <out.wav> <parts-dir>
      Voice conversion: each `NN.wav` in the parts folder (one stock sentence)
      gets the reference speaker's timbre, in order (FR-VO-4, native English
      delivery).

Every argument is a bare name in the current directory (the job's private
folder): a path with a folder part is refused.
Text goes in sentence by sentence (T1a finding 7), with a short gap between
sentences that the polish chain shapes later. Seeded, so a rerun gives the
same take. Prints one JSON line: the audio length, the device and the timings.
The models come from the cache at their pinned revision, offline: a job never
downloads or changes one (SEC-1; `fetch_models.py` fills the cache).
"""

import json
import os
import re
import sys
import time

os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
os.environ["HF_HUB_OFFLINE"] = "1"

import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402
import torch  # noqa: E402
from pinned_models import model_dir  # noqa: E402

REF_SEC = 10.0
SAMPLE_RATE = 24000
GAP_SEC = 0.25
SENTENCE_END = re.compile(r"(?<=[.!?:])\s+")


def in_job(name: str) -> str:
    """A file of the job's folder, by its bare name; exits on anything else."""
    base = os.path.basename(name)
    if base != name or base in ("", ".", ".."):
        sys.exit(f"{name} is not a name in the working directory")
    return os.path.join(os.getcwd(), base)


def device() -> str:
    return "mps" if torch.backends.mps.is_available() else "cpu"


def cpu_load() -> None:
    """The Multilingual checkpoint was saved on CUDA: load it on the CPU first (T1a finding 5)."""
    load = torch.load
    torch.load = lambda *a, **k: load(*a, **{**k, "map_location": k.get("map_location") or "cpu"})


def sentences(text: str) -> list[str]:
    return [s for s in SENTENCE_END.split(text.strip()) if s]


def join(parts: list[np.ndarray], sr: int) -> np.ndarray:
    gap = np.zeros(int(sr * GAP_SEC), dtype=np.float32)
    return np.concatenate([x for p in parts for x in (p, gap)])


def reference(out: str, samples: list[str]) -> dict:
    import librosa

    hop = 240  # 10 ms at 24 kHz
    win = int(REF_SEC * 100)
    best, best_score, best_y = None, -1, None
    for src in samples:
        y, _ = librosa.load(src, sr=SAMPLE_RATE, mono=True)
        rms = librosa.feature.rms(y=y, frame_length=1024, hop_length=hop)[0]
        db = 20 * np.log10(np.maximum(rms, 1e-9))
        speech = db > np.percentile(db, 10) + 15
        # A cut falls in 150 ms of non-speech.
        quiet = np.convolve(~speech, np.ones(15), "same") >= 15
        for start in range(0, max(len(speech) - win, 0)):
            if not quiet[start]:
                continue
            for end in range(start + win - 150, min(start + win, len(speech) - 1)):
                if quiet[end]:
                    score = int(speech[start:end].sum())
                    if score > best_score:
                        best, best_score, best_y = (start, end), score, y
                    break
    if best is None:
        sys.exit("no 10 s stretch of speech between two pauses in the samples")
    clip = best_y[best[0] * hop : best[1] * hop]
    clip = clip / max(float(np.abs(clip).max()), 1e-6) * 0.7
    sf.write(out, clip, SAMPLE_RATE)
    return {"refSec": round(len(clip) / SAMPLE_RATE, 2), "speechShare": round(best_score / (best[1] - best[0]), 2)}


def number(value: str, low: float, high: float) -> float:
    """A setting inside its range; exits on anything else."""
    n = float(value)
    if not low <= n <= high:
        sys.exit(f"{value} is outside {low}-{high}")
    return n


def tts(lang: str, text_file: str, ref: str, out: str, exaggeration: float, temperature: float, seed: int) -> dict:
    dev = device()
    t0 = time.perf_counter()
    if lang == "en":
        from chatterbox.tts import ChatterboxTTS

        model = ChatterboxTTS.from_local(model_dir("en"), dev)
        model.prepare_conditionals(ref)
        gen = lambda s: model.generate(s, exaggeration=exaggeration, temperature=temperature)  # noqa: E731
    elif lang == "fr":
        cpu_load()
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS

        model = ChatterboxMultilingualTTS.from_local(model_dir("mtl"), torch.device(dev))
        model.prepare_conditionals(ref)
        gen = lambda s: model.generate(s, language_id=lang, exaggeration=exaggeration, temperature=temperature)  # noqa: E731
    else:
        sys.exit(f"{lang} is not en or fr")
    t1 = time.perf_counter()
    with open(text_file, encoding="utf-8") as f:
        text = f.read()
    torch.manual_seed(seed)
    audio = join([gen(s).squeeze(0).cpu().numpy() for s in sentences(text)], model.sr)
    sf.write(out, audio, model.sr)
    return {"audioSec": round(len(audio) / model.sr, 2), "device": dev, "loadSec": round(t1 - t0, 2), "genSec": round(time.perf_counter() - t1, 2)}


def vc(ref: str, out: str, parts: str) -> dict:
    from chatterbox.vc import ChatterboxVC

    inputs = [os.path.join(parts, f) for f in sorted(os.listdir(parts)) if re.fullmatch(r"\d+\.wav", f)]
    if not inputs:
        sys.exit("no sentence to convert in the parts folder")

    dev = device()
    t0 = time.perf_counter()
    model = ChatterboxVC.from_local(model_dir("vc"), dev)
    model.set_target_voice(ref)
    t1 = time.perf_counter()
    torch.manual_seed(0)
    audio = join([model.generate(f).squeeze(0).cpu().numpy() for f in inputs], model.sr)
    sf.write(out, audio, model.sr)
    return {"audioSec": round(len(audio) / model.sr, 2), "device": dev, "loadSec": round(t1 - t0, 2), "genSec": round(time.perf_counter() - t1, 2)}


def main() -> None:
    args = sys.argv[1:]
    mode = args[0] if args else ""
    if mode == "ref" and len(args) >= 3:
        result = reference(in_job(args[1]), [in_job(a) for a in args[2:]])
    elif mode == "tts" and len(args) == 8:
        files = [in_job(a) for a in args[2:5]]
        result = tts(args[1], *files, number(args[5], 0.2, 0.8), number(args[6], 0.5, 1.1), int(number(args[7], 0, 9999)))
    elif mode == "vc" and len(args) == 4:
        result = vc(in_job(args[1]), in_job(args[2]), in_job(args[3]))
    else:
        sys.exit(__doc__)
    print(json.dumps(result))


if __name__ == "__main__":
    main()
