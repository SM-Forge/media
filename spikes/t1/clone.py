"""T1/T2 (V1-27): the owner's voice with Chatterbox (MIT), on macos-gpu.

usage:
  clone.py tts <en|fr> <text-file> <ref.wav> <out.wav>
      Zero-shot clone from the reference clip: the English model for en, the
      Multilingual model for fr. Sentence by sentence (T1a finding 7).
  clone.py vc <ref.wav> <out.wav> <in.wav>...
      Voice conversion: each input (a native-English stock take, one per
      sentence) gets the reference speaker's timbre (FR-VO-4, option B).

Prints one JSON line with the timings. Seeded, so a rerun gives the same take.
"""
import json, os, re, sys, time

os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
import numpy as np, soundfile as sf, torch

device = "mps" if torch.backends.mps.is_available() else "cpu"
# The multilingual checkpoint was saved on CUDA; load it on the CPU first (T1a finding 5).
_load = torch.load
torch.load = lambda *a, **k: _load(*a, **{**k, "map_location": k.get("map_location") or "cpu"})
torch.manual_seed(0)
PAUSE = 0.25  # seconds between sentences; the polish chain shapes the gaps later


def sentences(text: str) -> list[str]:
    return [s for s in re.split(r"(?<=[.!?:])\s+", text.strip()) if s]


def tts(lang: str, text_file: str, ref: str, out: str) -> dict:
    t0 = time.perf_counter()
    if lang == "en":
        from chatterbox.tts import ChatterboxTTS

        model = ChatterboxTTS.from_pretrained(device=device)
        model.prepare_conditionals(ref)
        gen = lambda s: model.generate(s)
    else:
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS

        model = ChatterboxMultilingualTTS.from_pretrained(device=torch.device(device))
        model.prepare_conditionals(ref)
        gen = lambda s: model.generate(s, language_id=lang)
    t1 = time.perf_counter()
    gap = np.zeros(int(model.sr * PAUSE), dtype=np.float32)
    parts = []
    for s in sentences(open(text_file).read()):
        parts += [gen(s).squeeze(0).cpu().numpy(), gap]
    audio = np.concatenate(parts)
    sf.write(out, audio, model.sr)
    return {"mode": "tts", "lang": lang, "sr": model.sr, "audioSec": round(len(audio) / model.sr, 2),
            "loadSec": round(t1 - t0, 2), "genSec": round(time.perf_counter() - t1, 2)}


def vc(ref: str, out: str, inputs: list[str]) -> dict:
    from chatterbox.vc import ChatterboxVC

    t0 = time.perf_counter()
    model = ChatterboxVC.from_pretrained(device=device)
    model.set_target_voice(ref)
    t1 = time.perf_counter()
    gap = np.zeros(int(model.sr * PAUSE), dtype=np.float32)
    parts = []
    for f in inputs:
        parts += [model.generate(f).squeeze(0).cpu().numpy(), gap]
    audio = np.concatenate(parts)
    sf.write(out, audio, model.sr)
    return {"mode": "vc", "sr": model.sr, "audioSec": round(len(audio) / model.sr, 2),
            "loadSec": round(t1 - t0, 2), "genSec": round(time.perf_counter() - t1, 2)}


if __name__ == "__main__":
    mode = sys.argv[1]
    if mode == "tts":
        result = tts(*sys.argv[2:6])
    elif mode == "vc":
        result = vc(sys.argv[2], sys.argv[3], sys.argv[4:])
    else:
        sys.exit(__doc__)
    print(json.dumps({"device": device, **result}))
