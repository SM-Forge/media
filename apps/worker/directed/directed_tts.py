"""The directed library voice: Qwen3-TTS CustomVoice on MLX, macos-gpu only (ADR-M7, V12-21).

usage:
  directed_tts.py say <lines.json> <takes-dir> <voice> <first> <takes> <seed>
      `lines.json` is a list of {"line", "text", "direction"}. Speaks every
      line <takes> times, numbered from <first>, into `<takes-dir>/LL-T.wav` (24 kHz), each with a 16 kHz
      copy for whisper.cpp (`LL-T.16k.wav`), and writes `takes.json` there:
      each take's length and pitch, which the worker picks by.
  directed_tts.py measure <lines.json> <takes-dir> <first> <takes>
      Measure remote takes locally and make the same copies for whisper.cpp.
  directed_tts.py join <picks.json> <takes-dir> <out.wav>
      `picks.json` is a list of {"file", "pauseMs"}, one for each line: a name
      in the folder and the silence after it. Joins them, trimmed and at one
      level, with the long pauses inside a line shortened.

Every argument is a bare name in the current directory (the job's private
folder): a path with a folder part is refused. Seeded, so a rerun gives the
same takes. The model comes from the cache at its pinned revision, offline
(`fetch_models.py` fills the cache).
"""

import json
import os
import sys
import time

os.environ["HF_HUB_OFFLINE"] = "1"

import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402

SAMPLE_RATE = 24000
HEARD_RATE = 16000
# The last words of a line: its last 0.45 s that is voiced (frames of 10 ms).
END_FRAMES = 45
# A pause inside a line longer than the first is shortened, never to one length.
KEPT_PAUSE_SEC, KEPT_SHARE, MAX_PAUSE_SEC = 0.15, 0.45, 0.34
LEVEL = 0.12
# A little under the engine's own 0.9: the acting stays in hand.
TEMPERATURE = 0.75
# The worker knows this code: the model was never fetched (`worker_setup`).
NOT_INSTALLED = 3


def in_job(name: str) -> str:
    """A file of the job's folder, by its bare name; exits on anything else."""
    base = os.path.basename(name)
    if base != name or base in ("", ".", ".."):
        sys.exit(f"{name} is not a name in the working directory")
    return os.path.join(os.getcwd(), base)


def frames(x: np.ndarray, sr: int) -> tuple[np.ndarray, np.ndarray]:
    """Pitch in Hz (NaN where unvoiced) and level in dB, every 10 ms, by autocorrelation (65–350 Hz)."""
    n, hop = int(0.04 * sr), int(0.01 * sr)
    lo, hi = sr // 350, sr // 65
    window = np.hanning(n)
    pitch, level = [], []
    for i in range(0, len(x) - n, hop):
        w = x[i : i + n]
        level.append(np.sqrt((w * w).mean()) + 1e-9)
        spectrum = np.fft.rfft((w - w.mean()) * window, 2 * n)
        a = np.fft.irfft(np.abs(spectrum) ** 2)[:n]
        k = lo + int(np.argmax(a[lo:hi]))
        pitch.append(sr / k if a[k] > 0.5 * (a[0] + 1e-12) else np.nan)
    return np.array(pitch), 20 * np.log10(np.array(level))


NO_PITCH = {"medianHz": 0.0, "topHz": 0.0, "rangeSt": 0.0, "endSt": 0.0}


def measure(x: np.ndarray, sr: int) -> dict:
    """What the worker picks a take by: the spoken length, the usual and the top pitch, its range in semitones, and how far above the usual pitch it ends."""
    pitch, level = frames(x, sr)
    if len(level) == 0:
        return {"seconds": 0.0, **NO_PITCH}
    loud = np.percentile(level, 95)
    spoken = np.flatnonzero(level > loud - 32)
    seconds = float(spoken[-1] - spoken[0]) / 100
    at = np.flatnonzero(np.isfinite(pitch) & (level > loud - 25))
    voiced = pitch[at]
    if len(voiced) == 0:
        return {"seconds": seconds, **NO_PITCH}
    median = float(np.median(voiced))
    # An octave away is a tracking error, not speech.
    speech = np.abs(12 * np.log2(voiced / median)) < 12
    voiced, at = voiced[speech], at[speech]
    end = np.percentile(voiced[at > at[-1] - END_FRAMES], 90)
    low, high, top = np.percentile(voiced, [10, 90, 95])
    return {
        "seconds": round(seconds, 2),
        "medianHz": round(median, 1),
        "topHz": round(float(top), 1),
        "rangeSt": round(float(12 * np.log2(high / low)), 2),
        "endSt": round(float(12 * np.log2(end / median)), 2),
    }


def say(lines_file: str, folder: str, voice: str, first: int, takes: int, seed: int) -> dict:
    from huggingface_hub.errors import LocalEntryNotFoundError
    from pinned_models import model_dir
    from scipy.signal import resample_poly

    with open(in_job(lines_file), encoding="utf-8") as f:
        lines = json.load(f)
    out = in_job(folder)
    os.makedirs(out, exist_ok=True)
    try:
        path = model_dir()
    except LocalEntryNotFoundError:
        print("the model of the directed voice is not installed", file=sys.stderr)
        sys.exit(NOT_INSTALLED)

    import mlx.core as mx
    from mlx_audio.tts.utils import load_model

    start = time.time()
    model = load_model(path)
    loaded = time.time()
    made = []
    for line in lines:
        i = line["line"]
        for t in range(first, first + takes):
            mx.random.seed(seed * 100_000 + t * 1000 + i)
            chunks = model.generate_custom_voice(
                text=line["text"],
                speaker=voice,
                language="English",
                instruct=line["direction"],
                temperature=TEMPERATURE,
            )
            x = np.concatenate([np.array(c.audio, dtype=np.float32) for c in chunks])
            heard = resample_poly(x, HEARD_RATE, SAMPLE_RATE).astype(np.float32)
            name = f"{i:02d}-{t}"
            sf.write(os.path.join(out, f"{name}.wav"), x, SAMPLE_RATE)
            sf.write(os.path.join(out, f"{name}.16k.wav"), heard, HEARD_RATE)
            made.append({"line": i, "take": t, "file": f"{name}.wav", **measure(heard, HEARD_RATE)})
        # MLX keeps freed buffers: give them back between lines.
        mx.clear_cache()
    with open(os.path.join(out, "takes.json"), "w", encoding="utf-8") as f:
        json.dump(made, f)
    return {
        "audioSec": round(sum(m["seconds"] for m in made), 2),
        "loadSec": round(loaded - start, 2),
        "genSec": round(time.time() - loaded, 2),
        "peakGb": round(mx.get_peak_memory() / 1e9, 2),
    }


def shorter_pauses(x: np.ndarray, sr: int) -> np.ndarray:
    """The line with its long pauses drawn in, the longer ones still longer."""
    n = int(0.02 * sr)
    level = np.sqrt(np.convolve(x * x, np.ones(n) / n, "same"))
    quiet = np.concatenate([[False], level < level.max() * 0.035, [False]])
    edges = np.flatnonzero(quiet[1:] != quiet[:-1])
    fade = int(0.005 * sr)
    out, at = [], 0
    for start, end in zip(edges[::2], edges[1::2]):
        length = (end - start) / sr
        if start == 0 or end == len(x) or length <= KEPT_PAUSE_SEC:
            continue
        keep = min(MAX_PAUSE_SEC, KEPT_PAUSE_SEC + KEPT_SHARE * (length - KEPT_PAUSE_SEC))
        half = int(keep * sr / 2)
        before, after = x[at : start + half].copy(), end - half
        before[-fade:] *= np.linspace(1, 0, fade)
        x = x.copy()
        x[after : after + fade] *= np.linspace(0, 1, fade)
        out.append(before)
        at = after
    return np.concatenate([*out, x[at:]])


def trimmed(x: np.ndarray, sr: int) -> np.ndarray:
    """The speech alone, with soft edges, at the common level."""
    n = int(0.02 * sr)
    level = np.sqrt(np.convolve(x * x, np.ones(n) / n, "same"))
    spoken = np.flatnonzero(level > level.max() * 0.02)
    x = x[max(0, spoken[0] - sr // 40) : spoken[-1] + sr // 16].copy()
    fade_in, fade_out = int(0.006 * sr), int(0.05 * sr)
    x[:fade_in] *= np.linspace(0, 1, fade_in)
    x[-fade_out:] *= np.linspace(1, 0, fade_out)
    loud = x[np.abs(x) > 0.02]
    return x * (LEVEL / np.sqrt((loud**2).mean())) if len(loud) else x


def join(picks_file: str, folder: str, out: str) -> dict:
    with open(in_job(picks_file), encoding="utf-8") as f:
        picks = json.load(f)
    parts = []
    for pick in picks:
        name = pick["file"]
        in_job(name)
        x, sr = sf.read(os.path.join(in_job(folder), name), dtype="float32")
        if sr != SAMPLE_RATE:
            sys.exit(f"{name} is at {sr} Hz, expected {SAMPLE_RATE}")
        if not np.any(x):
            sys.exit(f"{name} is silent")
        gap = np.zeros(int(pick["pauseMs"] * sr / 1000), dtype=np.float32)
        parts += [shorter_pauses(trimmed(x, sr), sr), gap]
    whole = np.concatenate(parts)
    # Room for the peaks: one line louder than the others must not clip.
    peak = float(np.abs(whole).max())
    sf.write(in_job(out), whole * min(1.0, 0.95 / peak), SAMPLE_RATE, subtype="PCM_16")
    return {"audioSec": round(len(whole) / SAMPLE_RATE, 2)}


def measure_remote(lines_file: str, folder: str, first: int, takes: int) -> dict:
    from scipy.signal import resample_poly

    out = in_job(folder)
    with open(in_job(lines_file), encoding="utf-8") as f:
        lines = json.load(f)
    made = []
    for line in lines:
        i = line["line"]
        for t in range(first, first + takes):
            name = f"{i:02d}-{t}"
            x, sr = sf.read(os.path.join(out, f"{name}.wav"), dtype="float32")
            if sr != SAMPLE_RATE or x.ndim != 1 or not np.any(x):
                sys.exit("Aiden returned invalid audio. Try again.")
            heard = resample_poly(x, HEARD_RATE, SAMPLE_RATE).astype(np.float32)
            sf.write(os.path.join(out, f"{name}.16k.wav"), heard, HEARD_RATE)
            made.append({"line": i, "take": t, "file": f"{name}.wav", **measure(heard, HEARD_RATE)})
    with open(os.path.join(out, "takes.json"), "w", encoding="utf-8") as f:
        json.dump(made, f)
    return {"count": len(made)}


def main() -> None:
    match sys.argv[1:]:
        case ["say", lines, folder, voice, first, takes, seed]:
            done = say(lines, folder, voice, int(first), int(takes), int(seed))
        case ["measure", lines, folder, first, takes]:
            done = measure_remote(lines, folder, int(first), int(takes))
        case ["join", picks, folder, out]:
            done = join(picks, folder, out)
        case _:
            sys.exit(__doc__)
    print(json.dumps(done))


if __name__ == "__main__":
    main()
