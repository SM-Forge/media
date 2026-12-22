"""T1a OpenVoice v2 stock voices: MeloTTS base speakers EN-US (en) and FR (fr)."""
import json, os, sys, time
os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
import soundfile as sf, torch

text, lang, out = open(sys.argv[1]).read().strip(), sys.argv[2], sys.argv[3]
device = "mps" if torch.backends.mps.is_available() else "cpu"
from melo.api import TTS
t0 = time.perf_counter()
model = TTS(language={"en": "EN", "fr": "FR"}[lang], device=device)
speaker = {"en": "EN-US", "fr": "FR"}[lang]
t1 = time.perf_counter()
wav = os.path.join(out, f"openvoice-{lang}.wav")
model.tts_to_file(text, model.hps.data.spk2id[speaker], wav, speed=1.0, quiet=True)
t2 = time.perf_counter()
info = sf.info(wav)
print(json.dumps({"engine": "openvoice-v2 (MeloTTS)", "lang": lang, "voice": speaker, "device": device, "audioSec": round(info.duration, 2), "loadSec": round(t1 - t0, 2), "genSec": round(t2 - t1, 2), "wav": wav}))
