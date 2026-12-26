"""Finds sounds in the worker's library, and cuts them to their moments (V12-31).

usage:
  sounds.py find <ask.json> <found.json>
      `ask.json` is {"moments": [{"id", "hear", "names"}],
      "without": [ids], "kept": [ids]}.
      For each moment: the sounds that fit `hear` best by ear, then those whose
      titles do. The ear is a good filter, but its score does not tell "fits"
      from "almost" (the owner's listening tests, 2026-12-25): it only orders.
      A sound the owner kept before is proposed too when it is nearly as close.
  sounds.py about <ids.json> <about.json>
      What the library knows of these sounds, by id, without hearing anything.
  sounds.py cut <cuts.json> <cut.json>
      `cuts.json` is a list of {"file", "sound", "at", "shape", "maxMs"}.
      Writes each `file` (FLAC, 48 kHz stereo) at the reference level, and to
      `cut.json` its length and where its attack is.

  sounds.py add <new.json> <added.json>
      `new.json` is {"moments": [{"id", "hear", "names", "sounds": [ids]}],
      "sounds": [{"file", "sound", "title", ...}]}: downloads, to hear before
      they may be chosen (`online.py`).
  sounds.py settle <known.json> <settled.json>
      `known.json` is {"kept": [ids], "banned": [ids], "unused": [ids]}: which
      sounds found online stay.

Every file argument is a bare name in the current directory (the job's private
folder). Offline: the library and the model were installed before.
"""

import json
import math
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

import numpy as np

import online
from library import RATE, Library, Words

BY_EAR, BY_TITLE, PER_COLLECTION = 10, 8, 2
# A kept sound this near to the last one picked by ear is proposed as well.
KEPT, KEPT_WITHIN = 4, 0.05
# Someone speaking would talk over the voice, whatever they say.
SPEECH = ["This is a sound of a person speaking.", "This is a sound of a narrator reading words."]
SPEECH_FROM = 0.3
MUSIC = ["This is a sound of a song.", "This is a sound of music played by instruments."]
# Below this, not even its title makes a sound worth proposing.
HEARD_FROM = 0.25

# The reference level of a cut: its loudest 0.4 s, with its peaks under the
# ceiling. Whoever plays it only turns it down, by moment. A key or a drop is
# all peak: a limiter may hold it by this much, or it would be lost under the
# voice at any level.
REFERENCE_LUFS, CEILING_DB, HELD_DB = -12.0, -1.0, 9.0
WINDOW_S = 5.0


def in_job(name: str) -> Path:
    """A file of the job's folder, by its bare name; exits on anything else."""
    if Path(name).name != name or name in ("", ".", ".."):
        sys.exit(f"{name} is not a name in the working directory")
    return Path.cwd() / name


STOP = set("a an the of on in and to that one with at from into sound sounds library vol pack sfx fx ext int mono stereo".split())


def stems(text: str) -> set[str]:
    words = re.findall(r"[a-z]+", re.sub(r"([a-z])([A-Z])", r"\1 \2", text).lower())
    return {
        re.sub(r"(ings?|ers?|ed|es|s)$", "", w) if len(w) > 4 else w
        for w in words
        if len(w) > 2 and w not in STOP
    }


def find(ask: dict) -> dict:
    lib, words = Library(), Words()
    without, kept = set(ask["without"]), set(ask["kept"])
    allowed = np.array([i not in without for i in lib.ear_ids])
    speech = (lib.ears @ words(SPEECH).T).max(1)
    index = {sound: j for j, sound in enumerate(lib.ids)}
    of_title = np.array([index[i] for i in lib.ear_ids])
    titles = [stems(f"{s['title']} {s['collection']}") for s in lib.sounds.values()]
    seen = Counter(w for t in titles for w in t)

    def rare(word: str) -> float:
        return math.log(len(titles) / (1 + seen[word])) if seen[word] else 0.0

    found = {}
    for moment in ask["moments"]:
        said = [moment["hear"], *moment["names"]]
        heard = words([f"This is a sound of {s}." for s in said])
        # The description counts most; a short name may say it better.
        close = lib.ears @ heard.T
        ear = np.maximum(close[:, 0], close.max(1) - 0.02)
        talks = (speech > ear) & (speech > SPEECH_FROM)
        ear = np.where(allowed & ~talks, ear, -1.0)
        best = np.full(len(lib.ids), -1.0)
        at = np.zeros(len(lib.ids))
        for w in np.argsort(ear):
            best[of_title[w]], at[of_title[w]] = ear[w], lib.ear_at[w]

        picked: list[tuple[int, str]] = []
        by_collection: Counter = Counter()
        for j in np.argsort(-best):
            collection = lib.sounds[lib.ids[j]]["collection"]
            if best[j] < 0 or len(picked) == BY_EAR:
                break
            if by_collection[collection] < PER_COLLECTION:
                by_collection[collection] += 1
                picked.append((int(j), "ear"))

        least = min((best[j] for j, _ in picked), default=1.0) - KEPT_WITHIN
        already = {j for j, _ in picked}
        known = [j for j in index.values() if lib.ids[j] in kept and best[j] >= least and j not in already]
        picked += [(j, "ear") for j in sorted(known, key=lambda j: -best[j])[:KEPT]]

        by_ear = len(picked)
        wanted = stems(" ".join(said))
        total = sum(rare(w) for w in wanted) or 1.0
        shared = np.array([sum(rare(w) for w in wanted & t) for t in titles]) / total
        named = shared + 0.5 * (lib.titles @ words(said).T).max(1)
        taken = {j for j, _ in picked}
        for j in np.argsort(-named):
            if len(picked) == by_ear + BY_TITLE:
                break
            if best[j] >= HEARD_FROM and int(j) not in taken:
                picked.append((int(j), "title"))
        found[moment["id"]] = [
            candidate(lib, lib.ids[j], by, float(at[j])) for j, by in picked
        ]
    return found


def candidate(lib: Library, sound: str, by: str, at: float) -> dict:
    known = {k: v for k, v in lib.sounds[sound].items() if k != "file"}
    return {"sound": sound, "by": by, "at": round(at, 2), **known}


def about(sounds: list[str]) -> dict:
    lib = Library(waiting=True)
    return {s: candidate(lib, s, "title", 0.0) for s in sounds if s in lib.sounds}


def decode(file: Path, most_s: float | None = None) -> np.ndarray:
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-protocol_whitelist", "file,pipe", "-i", str(file)]
        + (["-t", str(most_s)] if most_s else [])
        + ["-ac", "2", "-ar", str(RATE), "-f", "f32le", "-"],
        capture_output=True,
        check=True,
    ).stdout
    return np.frombuffer(raw, np.float32).reshape(-1, 2).astype(np.float64)


def k_weighted(x: np.ndarray) -> np.ndarray:
    """The two filters of ITU-R BS.1770 at 48 kHz, as one response."""
    n = 2 ** math.ceil(math.log2(len(x) + RATE))
    z = np.exp(-2j * np.pi * np.fft.rfftfreq(n))
    shelf = (1.53512485958697 - 2.69169618940638 * z + 1.19839281085285 * z**2) / (
        1 - 1.69065929318241 * z + 0.73248077421585 * z**2
    )
    high = (1 - 2 * z + z**2) / (1 - 1.99004745483398 * z + 0.99007225036621 * z**2)
    return np.fft.irfft(np.fft.rfft(x, n, axis=0) * (shelf * high)[:, None], n, axis=0)[: len(x)]


def loudest(x: np.ndarray) -> float:
    """The loudest 0.4 s, in LUFS."""
    window = int(0.4 * RATE)
    power = (k_weighted(np.concatenate([x, np.zeros((window, 2))])) ** 2).sum(1)
    total = np.concatenate([[0.0], np.cumsum(power)])
    return -0.691 + 10 * math.log10(float((total[window:] - total[:-window]).max()) / window + 1e-12)


def at_reference(x: np.ndarray) -> np.ndarray:
    ceiling = 10 ** (CEILING_DB / 20)
    peaks = np.abs(x).max(1)
    y = x * min(
        10 ** ((REFERENCE_LUFS - loudest(x)) / 20),
        ceiling * 10 ** (HELD_DB / 20) / (float(peaks.max()) + 1e-9),
    )
    hold = np.minimum(1.0, ceiling / np.maximum(np.abs(y).max(1), ceiling))
    # Down before the peak and back after it, 2 ms each way, never above it.
    reach = RATE // 500
    held = np.pad(hold, 2 * reach, constant_values=1.0)
    held = np.lib.stride_tricks.sliding_window_view(held, 2 * reach + 1).min(1)
    shape = np.hanning(2 * reach + 3)[1:-1]
    return y * np.convolve(held, shape / shape.sum(), "valid")[:, None]


STEP = RATE // 200  # 5 ms


def envelope(x: np.ndarray) -> np.ndarray:
    n = max(1, len(x) // STEP)
    padded = np.concatenate([x, np.zeros((max(0, n * STEP - len(x)), 2))])
    return np.sqrt((padded[: n * STEP].reshape(n, -1) ** 2).mean(1))


def event(x: np.ndarray, most: int) -> tuple[np.ndarray, int]:
    """One event of the recording: from just before it starts until it has died away, and its attack."""
    e = envelope(x)
    top = int(e.argmax())
    # Back to where it rose from, 0.6 s at most: a whoosh takes its time.
    first = top
    while first > 0 and top - first < 120 and e[first - 1] > 0.08 * e[top]:
        first -= 1
    first = max(0, first - 2)
    # On until it is gone for 0.15 s.
    last, quiet = top, 0
    while last < len(e) and quiet < 30:
        quiet = quiet + 1 if e[last] < 0.02 * e[top] else 0
        last += 1
    y = x[first * STEP : last * STEP]
    lead = (top - first) * STEP
    return y[: lead + most], lead


def closing_envelope(n: int, peak: int) -> np.ndarray:
    """A gentle swell, loudest in the breath, with smooth ends."""
    at = np.arange(n)
    if n < 3:
        return np.zeros(n)
    peak = min(peak, n - 2)
    phase = np.interp(at, [0, peak, n - 1], [0, np.pi / 2, np.pi])
    gain = np.sin(phase) ** 1.2
    gain[-1] = 0
    return gain


def cut(cuts: list[dict]) -> dict:
    lib = Library(waiting=True)
    made = {}
    for c in cuts:
        x = decode(lib.file(c["sound"]))
        start = int(c["at"] * RATE)
        most = int(c["maxMs"] * RATE / 1000)
        x = x[start : start + max(int(WINDOW_S * RATE), most)]
        if c["shape"] == "stretch":
            y, lead, rise = x[:most].copy(), 0, 0.15
        else:
            y, lead = event(x, most)
            y, rise = y.copy(), 0.002
        n = len(y)
        if "peakMs" in c:
            y *= closing_envelope(n, round(c["peakMs"] * RATE / 1000))[:, None]
        else:
            up = min(int(rise * RATE), n // 4)
            # It dies away rather than stops.
            down = min(max(int(0.03 * RATE), n // 4), n - min(n, lead), int(0.8 * RATE))
            y[:up] *= np.linspace(0, 1, up)[:, None]
            if down > 0:
                y[-down:] *= (np.cos(np.linspace(0, np.pi, down)) / 2 + 0.5)[:, None]
        out = in_job(c["file"])
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(RATE), "-ac", "2", "-i", "-"]
            + ["-c:a", "flac", "-sample_fmt", "s16", "-map_metadata", "-1", str(out)],
            input=at_reference(y).astype(np.float32).tobytes(),
            check=True,
        )
        made[c["file"]] = {
            "durationMs": round(n / RATE * 1000),
            "leadMs": round(lead / RATE * 1000),
        }
    return made


def add(ask: dict) -> dict:
    return online.add(ask, in_job, decode, [*SPEECH, *MUSIC], HEARD_FROM)


WHAT = {"find": find, "about": about, "cut": cut, "add": add, "settle": online.settle}


def main() -> None:
    match sys.argv[1:]:
        case [what, asked, answer] if what in WHAT:
            given = json.loads(in_job(asked).read_text("utf8"))
            result = WHAT[what](given)
            in_job(answer).write_text(json.dumps(result, ensure_ascii=False), "utf8")
        case _:
            sys.exit(__doc__)


if __name__ == "__main__":
    main()
