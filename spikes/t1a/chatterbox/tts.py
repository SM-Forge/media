"""T1a Chatterbox: built-in default voice; EN model for en, Multilingual model for fr.
Generates sentence by sentence (the models are tuned for short inputs)."""
import json, os, re, sys, time
os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
import numpy as np, soundfile as sf, torch

text, lang, out = open(sys.argv[1]).read().strip(), sys.argv[2], sys.argv[3]
device = "mps" if torch.backends.mps.is_available() else "cpu"
# The multilingual checkpoint was saved on CUDA; load it on the CPU first.
_load = torch.load
torch.load = lambda *a, **k: _load(*a, **{**k, "map_location": k.get("map_location") or "cpu"})
sentences = [s for s in re.split(r"(?<=[.!?])\s+", text) if s]
t0 = time.perf_counter()
if lang == "en":
    from chatterbox.tts import ChatterboxTTS
    model = ChatterboxTTS.from_pretrained(device=device)
    gen = lambda s: model.generate(s)
else:
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS
    model = ChatterboxMultilingualTTS.from_pretrained(device=torch.device(device))
    gen = lambda s: model.generate(s, language_id=lang)
t1 = time.perf_counter()
parts = [gen(s).squeeze(0).cpu().numpy() for s in sentences]
audio = np.concatenate(parts)
t2 = time.perf_counter()
wav = os.path.join(out, f"chatterbox-{lang}.wav")
sf.write(wav, audio, model.sr)
print(json.dumps({"engine": "chatterbox", "lang": lang, "voice": "default", "device": device, "audioSec": round(len(audio) / model.sr, 2), "loadSec": round(t1 - t0, 2), "genSec": round(t2 - t1, 2), "wav": wav}))
