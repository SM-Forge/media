"""T2: which spelling makes Chatterbox Multilingual say an English tech word right in French.
usage: variants.py <variants.txt> <ref.wav> <out-dir>: one WAV per line."""
import os, sys
os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
import soundfile as sf, torch
_load = torch.load
torch.load = lambda *a, **k: _load(*a, **{**k, "map_location": k.get("map_location") or "cpu"})
from chatterbox.mtl_tts import ChatterboxMultilingualTTS
dev = "mps" if torch.backends.mps.is_available() else "cpu"
m = ChatterboxMultilingualTTS.from_pretrained(device=torch.device(dev))
m.prepare_conditionals(sys.argv[2])
for i, line in enumerate(l.strip() for l in open(sys.argv[1]) if l.strip()):
    torch.manual_seed(0)
    sf.write(os.path.join(sys.argv[3], f"v{i}.wav"), m.generate(line, language_id="fr").squeeze(0).cpu().numpy(), m.sr)
