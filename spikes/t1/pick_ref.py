"""T1/T2: pick the reference clip for cloning from the owner's sample.

Chatterbox conditions on at most 10 s of reference speech. This picks the
10 s window with the most speech that starts and ends in a pause, normalises
it to -20 LUFS-ish (peak-safe RMS), and reports the speaker's median pitch.
Usage: pick_ref.py <sample.wav> <out.wav>
"""
import json, sys
import librosa, numpy as np, soundfile as sf

src, out = sys.argv[1], sys.argv[2]
y, sr = librosa.load(src, sr=24000, mono=True)
hop = 240  # 10 ms
rms = librosa.feature.rms(y=y, frame_length=1024, hop_length=hop)[0]
db = 20 * np.log10(np.maximum(rms, 1e-9))
floor = np.percentile(db, 10)
speech = db > floor + 15
win = 1000  # 10 s in frames
# Pause frames: 150 ms of non-speech around the cut.
quiet = np.convolve(~speech, np.ones(15), "same") >= 15
best, best_score = None, -1
for start in range(0, len(speech) - win):
    if not quiet[start]:
        continue
    for end in range(start + win - 150, min(start + win, len(speech) - 1)):
        if quiet[end]:
            score = speech[start:end].sum()
            if score > best_score:
                best, best_score = (start, end), score
            break
if best is None:
    best = (0, min(win, len(speech)))
s, e = best[0] * hop, best[1] * hop
clip = y[s:e]
clip = clip / max(np.abs(clip).max(), 1e-6) * 0.7
sf.write(out, clip, sr)
f0, voiced, _ = librosa.pyin(y[: sr * 30], fmin=60, fmax=400, sr=sr, hop_length=480)
print(json.dumps({
    "src": src.split("/")[-1],
    "durationSec": round(len(y) / sr, 1),
    "noiseFloorDb": round(float(floor), 1),
    "refStartSec": round(s / sr, 2), "refEndSec": round(e / sr, 2),
    "speechShare": round(best_score / max(best[1] - best[0], 1), 2),
    "medianF0Hz": round(float(np.nanmedian(f0[voiced])), 0),
}))
