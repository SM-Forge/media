"""Where the worker's sound library is, and the model that hears it (V12-31).

The library is a folder of its own, never in Git: the licences of most of its
sounds allow them in a video, not passed on as sounds. It holds:
  sounds/<id>.<ext>   the files
  sounds.json         {id: {file, title, collection, source, licence, credit, page, seconds}}
  ears.npz            what the model heard: `e` one fingerprint per window of
                      5 s, `id` its sound, `at` its start in seconds
  titles.npy          a fingerprint per title, in the order of sounds.json
  online/<id>.*       a sound found online (V12-33, `online.py`): its file, what
                      is known of it, and its fingerprints
"""

import json
import os
import sys
from pathlib import Path

import numpy as np

# LAION's CLAP compares audio with words (Apache-2.0), at one pinned revision.
REPO = "laion/clap-htsat-unfused"
REVISION = "8fa0f1c6d0433df6e97c127f64b2a1d6c0dcda8a"
FILES = ["*.json", "merges.txt", "pytorch_model.bin"]

RATE = 48000
# The worker knows this code: the library or the model was never installed.
NOT_INSTALLED = 3


def folder() -> Path:
    return Path(os.environ.get("SOUND_LIBRARY") or Path.home() / "media-sounds")


def model_dir() -> Path:
    """The model's folder at the pinned revision: from the cache, or downloaded if allowed."""
    from huggingface_hub import snapshot_download

    return Path(snapshot_download(repo_id=REPO, revision=REVISION, allow_patterns=FILES))


class Library:
    """The sounds and what the model heard of them; of those found online, the
    ones the owner approved, or every one (`waiting`)."""

    def __init__(self, waiting: bool = False) -> None:
        root = folder()
        if not (root / "sounds.json").exists():
            print("the sound library is not installed on this worker", file=sys.stderr)
            sys.exit(NOT_INSTALLED)
        self.root = root
        self.sounds: dict[str, dict] = json.loads((root / "sounds.json").read_text("utf8"))
        ears = np.load(root / "ears.npz", allow_pickle=False)
        self.ears = ears["e"].astype(np.float32)
        self.ear_ids = ears["id"].astype(str)
        self.ear_at = ears["at"].astype(np.float32)
        self.titles = np.load(root / "titles.npy", allow_pickle=False).astype(np.float32)
        for about in sorted((root / "online").glob("*.json")):
            known = json.loads(about.read_text("utf8"))
            if waiting or known["kept"]:
                self._add(about.stem, known, about.with_suffix(".npz"))
        self.ids = list(self.sounds)

    def _add(self, sound: str, known: dict, fingerprints: Path) -> None:
        self.sounds[sound] = {k: v for k, v in known.items() if k not in ("kept", "added")}
        with np.load(fingerprints, allow_pickle=False) as heard:
            self.ears = np.concatenate([self.ears, heard["e"].astype(np.float32)])
            self.ear_ids = np.concatenate([self.ear_ids, [sound] * len(heard["at"])])
            self.ear_at = np.concatenate([self.ear_at, heard["at"].astype(np.float32)])
            self.titles = np.concatenate([self.titles, heard["title"].astype(np.float32)])

    def file(self, sound: str) -> Path:
        """A sound's file, by its id; exits on one the library does not have."""
        if sound not in self.sounds:
            sys.exit(f"{sound} is not in the sound library")
        name = Path(self.sounds[sound]["file"]).name
        online = self.root / "online" / name
        return online if online.exists() else self.root / "sounds" / name


class Words:
    """Words as the model hears them."""

    def __init__(self) -> None:
        os.environ["HF_HUB_OFFLINE"] = "1"
        import torch
        from huggingface_hub.errors import LocalEntryNotFoundError
        from transformers import ClapModel, ClapProcessor

        try:
            path = model_dir()
        except LocalEntryNotFoundError:
            print("the model that hears the sounds is not installed on this worker", file=sys.stderr)
            sys.exit(NOT_INSTALLED)
        self.torch = torch
        torch.set_num_threads(4)
        self.model = ClapModel.from_pretrained(path).eval()
        self.processor = ClapProcessor.from_pretrained(path)

    def __call__(self, texts: list[str]) -> np.ndarray:
        parts = []
        with self.torch.no_grad():
            for i in range(0, len(texts), 128):
                tokens = self.processor.tokenizer(
                    texts[i : i + 128], padding=True, truncation=True, return_tensors="pt"
                )
                out = self.model.get_text_features(**tokens)
                parts.append(getattr(out, "pooler_output", out))
            return self.torch.nn.functional.normalize(self.torch.cat(parts), dim=-1).numpy()

    def hear(self, windows: list[np.ndarray]) -> np.ndarray:
        """Recordings as the model hears them: mono, 5 s at most each."""
        parts = []
        with self.torch.no_grad():
            for i in range(0, len(windows), 16):
                given = self.processor.feature_extractor(
                    windows[i : i + 16], sampling_rate=RATE, return_tensors="pt"
                )
                out = self.model.get_audio_features(**given)
                parts.append(getattr(out, "pooler_output", out))
            return self.torch.nn.functional.normalize(self.torch.cat(parts), dim=-1).numpy()
