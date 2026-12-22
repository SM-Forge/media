"""T1a Kokoro: stock voices af_heart (EN) and ff_siwis (FR)."""
import json, os, sys, time
os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
import numpy as np, soundfile as sf, torch
from kokoro import KPipeline

text, lang, out = open(sys.argv[1]).read().strip(), sys.argv[2], sys.argv[3]
device = "mps" if torch.backends.mps.is_available() else "cpu"
voice = {"en": "af_heart", "fr": "ff_siwis"}[lang]
t0 = time.perf_counter()
pipe = KPipeline(lang_code={"en": "a", "fr": "f"}[lang], device=device, repo_id="hexgrad/Kokoro-82M")
t1 = time.perf_counter()
audio = np.concatenate([np.asarray(a) for _, _, a in pipe(text, voice=voice, speed=1.0)])
t2 = time.perf_counter()
wav = os.path.join(out, f"kokoro-{lang}.wav")
sf.write(wav, audio, 24000)
print(json.dumps({"engine": "kokoro", "lang": lang, "voice": voice, "device": device, "audioSec": round(len(audio) / 24000, 2), "loadSec": round(t1 - t0, 2), "genSec": round(t2 - t1, 2), "wav": wav}))
