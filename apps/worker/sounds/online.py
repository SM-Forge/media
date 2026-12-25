"""The sounds found online (V12-33, FR-SD-5): heard before anyone may choose
them, and kept only once the owner approved them.

Each one is three files of the library's `online` folder: `<id>.flac`, a clean
copy of its first 20 s; `<id>.npz`, its fingerprints; `<id>.json`, what is known
of it, written last, so that one half made does not count.
"""

import json
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

from library import RATE, Words, folder

MOST_S, WINDOW_S = 20, 5
# The best ones for a moment, among what was downloaded for it.
PER_MOMENT = 4
# The owner may take that long to approve a video.
WAITS_S = 30 * 24 * 3600


def windows(x: np.ndarray) -> list[tuple[float, np.ndarray]]:
    """Its parts of 5 s, as the library's own sounds were heard: mono, at full scale."""
    mono = x.mean(1).astype(np.float32)
    mono /= np.abs(mono).max() + 1e-9
    size = WINDOW_S * RATE
    if len(mono) <= size:
        return [(0.0, mono)]
    all_of_it = [(i / RATE, mono[i : i + size]) for i in range(0, len(mono) - size + 1, size // 2)]
    return [(at, y) for at, y in all_of_it if np.sqrt((y**2).mean()) > 0.003] or all_of_it[:1]


def said(moment: dict) -> list[str]:
    return [f"This is a sound of {s}." for s in (moment["hear"], *moment["names"])]


def add(ask: dict, in_job, decode, others: list[str], heard_from: float) -> dict:
    """Hears what was downloaded. A file that is not a sound, is silent, or is
    speech or music rather than what was asked for, is refused."""
    refused: dict[str, str] = {}
    waiting: dict[str, tuple[dict, np.ndarray, list]] = {}
    for about in ask["sounds"]:
        try:
            x = decode(in_job(about["file"]), MOST_S)
        except subprocess.CalledProcessError:
            refused[about["sound"]] = "it cannot be read"
            continue
        if len(x) < RATE // 20 or np.abs(x).max() < 0.02:
            refused[about["sound"]] = "it is silent"
            continue
        waiting[about["sound"]] = (about, x, windows(x))
    found: dict[str, list] = {m["id"]: [] for m in ask["moments"]}
    if not waiting:
        return {"found": found, "refused": refused}

    words = Words()
    ears = {}
    every = words.hear([y for _, _, parts in waiting.values() for _, y in parts])
    for sound, (_, _, parts) in waiting.items():
        ears[sound], every = every[: len(parts)], every[len(parts) :]
    unwanted = words(others)
    fits: dict[str, float] = {}
    for moment in ask["moments"]:
        close = []
        for sound in moment["sounds"]:
            if sound not in waiting:
                continue
            like = (ears[sound] @ words(said(moment)).T).max(1)
            other = (ears[sound] @ unwanted.T).max(1)
            like = np.where(other > like, -1.0, like)
            best = int(like.argmax())
            if like[best] >= heard_from:
                close.append((float(like[best]), waiting[sound][2][best][0], sound))
        for score, at, sound in sorted(close, reverse=True)[:PER_MOMENT]:
            fits[sound] = max(score, fits.get(sound, 0.0))
            found[moment["id"]].append({"sound": sound, "by": "ear", "at": round(at, 2)})

    online = folder() / "online"
    online.mkdir(mode=0o700, exist_ok=True)
    known = {}
    for sound, (about, x, parts) in waiting.items():
        if sound not in fits:
            refused[sound] = "it does not sound like what was asked for"
            continue
        known[sound] = keep(online, about, x, ears[sound], [at for at, _ in parts], words)
    for moment in found.values():
        for c in moment:
            c.update(known[c["sound"]])
    return {"found": found, "refused": refused}


def keep(online: Path, about: dict, x: np.ndarray, ears: np.ndarray, at: list, words: Words) -> dict:
    sound = about["sound"]
    if Path(sound).name != sound:
        sys.exit(f"{sound} is not the id of a sound")
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(RATE), "-ac", "2", "-i", "-"]
        + ["-c:a", "flac", "-map_metadata", "-1", str(online / f"{sound}.flac")],
        input=x.astype(np.float32).tobytes(),
        check=True,
    )
    title = words([f"{about['title']} {about['collection']}"[:120]])
    np.savez(online / f"{sound}.npz", e=ears, at=np.array(at, np.float32), title=title)
    known = {
        **{k: about[k] for k in ("title", "collection", "source", "licence", "credit", "page")},
        "seconds": round(len(x) / RATE, 2),
    }
    file = online / f"{sound}.json"
    # Downloaded again: what the owner approved stays approved.
    kept = file.exists() and json.loads(file.read_text("utf8"))["kept"]
    file.write_text(
        json.dumps(
            {"file": f"{sound}.flac", **known, "kept": kept, "added": time.time()}, ensure_ascii=False
        ),
        "utf8",
    )
    return known


def settle(ask: dict) -> dict:
    """Keeps what the owner approved, and deletes what they banned, what no
    preview uses, and what was never approved."""
    approved, banned, unused = (set(ask[k]) for k in ("kept", "banned", "unused"))
    deleted = []
    for about in sorted((folder() / "online").glob("*.json")):
        sound, known = about.stem, json.loads(about.read_text("utf8"))
        if sound in banned or (
            not known["kept"]
            and sound not in approved
            and (sound in unused or time.time() - known["added"] > WAITS_S)
        ):
            for file in (about, about.with_suffix(".flac"), about.with_suffix(".npz")):
                file.unlink(missing_ok=True)
            deleted.append(sound)
        elif sound in approved and not known["kept"]:
            about.write_text(json.dumps({**known, "kept": True}, ensure_ascii=False), "utf8")
    return {"deleted": deleted}
